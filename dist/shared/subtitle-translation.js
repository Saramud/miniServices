/**
 * Protect subtitle markup while a whole cue is sent to the browser translator.
 *
 * Translating line by line or between inline tags splits sentences and drops
 * context. This module replaces tags, entities and line breaks with stable
 * numeric markers, lets the caller translate the complete cue once, and then
 * restores the exact formatting around the translated text.
 */

const TOKEN_PATTERN = /(<[^>]*>|\{\\[^}]*\}|&(?:#\d+|#x[\da-f]+|[a-z]+);|\r\n|\r|\n)/gi;
const MARKER_PATTERN = /⟦\s*(\d+)\s*⟧/g;
const EMPHASIS_TAG = /^<\/?(?:b|i|u|s|em|strong|small|big|font|span|ruby|rt|rp|v|c|lang)(?:\s[^>]*)?>$/i;

function marker(index) {
  return `⟦${index}⟧`;
}

function isLineBreak(value) {
  return value === '\n' || value === '\r' || value === '\r\n';
}

function tokenKind(value) {
  if (isLineBreak(value)) return 'break';
  if (value.startsWith('&')) return 'entity';
  if (value.startsWith('{\\')) return 'ass';
  return 'tag';
}

function visibleLength(value) {
  return [...String(value || '').replace(/\s+/g, '')].length;
}

/**
 * @param {string} text Cue text (may contain tags, ASS overrides, entities and line breaks).
 * @returns {{masked:string, tokens:Array<{kind:string,value:string,offset:number}>, lineCount:number, sourceLineLengths:number[]}}
 */
export function prepareCueTranslation(text) {
  const source = String(text ?? '').replace(/\r\n?/g, '\n');
  const tokens = [];
  let masked = '';
  let cursor = 0;
  const canEmphasize = !source.includes('*');

  for (const match of source.matchAll(TOKEN_PATTERN)) {
    const value = match[0];
    masked += source.slice(cursor, match.index);
    const token = {
      kind: tokenKind(value), value, offset: match.index,
      spaceBefore: /\s/.test(source[match.index - 1] || ''),
      spaceAfter: /\s/.test(source[match.index + value.length] || ''),
      // Emphasis delimiters keep inline words inside the sentence context:
      // the browser translator then translates "off" or "not" together with
      // the surrounding phrase instead of as an isolated word between tags.
      emphasis: canEmphasize && tokenKind(value) === 'tag' && EMPHASIS_TAG.test(value),
    };
    const index = tokens.length;
    tokens.push(token);
    masked += token.emphasis
      ? '*'
      : token.kind === 'break' ? ` ${marker(index)} ` : marker(index);
    cursor = match.index + value.length;
  }
  masked += source.slice(cursor);

  const lines = source.split('\n');
  const lineCount = lines.length;
  const sourceLineLengths = lines.map((line, index) => {
    // Keep the line proportions comparable even when one line is only markup.
    const visible = line.replace(TOKEN_PATTERN, '').replace(/\s+/g, '');
    return Math.max(1, visibleLength(visible) || (index === 0 ? 1 : 1));
  });

  return {
    masked: masked.replace(/[ \t]+/g, ' ').trim(),
    tokens,
    lineCount,
    sourceLineLengths,
  };
}

function tokenInsertionRatio(token, sourceLength) {
  if (!sourceLength) return 1;
  return Math.max(0, Math.min(1, token.offset / sourceLength));
}

/** Insert a marker between words near a visible-character ratio. */
function insertMarkerAtRatio(text, value, ratio) {
  if (ratio <= 0) return value + text;
  if (ratio >= 1) return text + value;
  const total = visibleLength(text.replace(MARKER_PATTERN, ''));
  if (!total) return text + value;
  const target = Math.max(1, Math.min(total - 1, Math.round(total * ratio)));

  // Split on whitespace only: markers attached to a word stay with that word.
  const parts = text.split(/(\s+)/);
  const boundaries = [];
  let offset = 0;
  let visible = 0;
  for (const part of parts) {
    const start = offset;
    offset += part.length;
    if (!part || /^\s+$/.test(part)) continue;
    const size = visibleLength(part);
    if (!size) continue;
    boundaries.push({ before: visible, atStart: start, atEnd: offset });
    visible += size;
  }
  if (!boundaries.length) return text + value;
  let place = boundaries[boundaries.length - 1].atEnd;
  let best = Number.POSITIVE_INFINITY;
  for (const boundary of boundaries) {
    for (const [candidate, at] of [[boundary.before, boundary.atStart], [boundary.after, boundary.atEnd]]) {
      const distance = Math.abs(candidate - target);
      if (distance < best) { best = distance; place = at; }
    }
  }
  return text.slice(0, place) + value + text.slice(place);
}

function splitProportional(text, sourceLineLengths) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  const count = sourceLineLengths.length;
  if (count <= 1) return clean;
  if (!clean) return Array(count).fill('').join('\n');

  const words = clean.split(' ').filter(Boolean);
  if (words.length >= count) {
    const totalWeight = sourceLineLengths.reduce((sum, value) => sum + value, 0) || count;
    const lengths = words.map((word) => [...word].length);
    const totalLength = lengths.reduce((sum, value) => sum + value, 0);
    const lines = [];
    let start = 0;
    let consumed = 0;
    for (let line = 0; line < count - 1; line += 1) {
      const remainingLines = count - line;
      const remainingWords = words.length - start;
      if (remainingWords <= remainingLines) {
        lines.push(words.slice(start, start + 1).join(' '));
        consumed += lengths[start];
        start += 1;
        continue;
      }
      const target = totalLength * (sourceLineLengths.slice(0, line + 1).reduce((sum, value) => sum + value, 0) / totalWeight);
      let end = start;
      let lineLength = 0;
      const maxEnd = words.length - (remainingLines - 1);
      while (end < maxEnd && (end === start || consumed + lineLength + 1 + lengths[end] <= target + lengths[end] / 2)) {
        lineLength += (end > start ? 1 : 0) + lengths[end];
        end += 1;
      }
      if (end === start) { end = start + 1; lineLength = lengths[start]; }
      lines.push(words.slice(start, end).join(' '));
      consumed += lineLength;
      start = end;
    }
    lines.push(words.slice(start).join(' '));
    return lines.join('\n');
  }

  const chars = [...clean];
  const totalWeight = sourceLineLengths.reduce((sum, value) => sum + value, 0) || count;
  const lines = [];
  let cursor = 0;
  for (let line = 0; line < count; line += 1) {
    if (line === count - 1) { lines.push(chars.slice(cursor).join('').trim()); break; }
    const remaining = count - line - 1;
    const take = Math.max(1, Math.min(chars.length - cursor - remaining, Math.round(chars.length * sourceLineLengths[line] / totalWeight)));
    lines.push(chars.slice(cursor, cursor + take).join('').trim());
    cursor += take;
  }
  return lines.join('\n');
}

/**
 * Restore original tags, entities, ASS overrides and line breaks in a
 * translated cue. Missing markers fall back to deterministic restoration so
 * the result is always safe subtitle text with the original line count.
 *
 * @param {ReturnType<typeof prepareCueTranslation>} prepared
 * @param {string} translated
 * @returns {string}
 */
export function restoreCueTranslation(prepared, translated) {
  const tokens = prepared.tokens || [];
  const sourceLength = tokens.reduce((max, token) => Math.max(max, token.offset + token.value.length), 0) || 1;
  let text = String(translated ?? '').replace(/\r\n?/g, '\n').trim();
  if (!text) return '';

  // Emphasis tags were sent as asterisks. Map each asterisk back to the next
  // such token; extras introduced by a model are dropped, missing ones are
  // restored by the normal missing-marker fallback below.
  const emphasisTokens = tokens.map((token, index) => ({ ...token, index })).filter((token) => token.emphasis);
  if (emphasisTokens.length) {
    let star = 0;
    text = text.replace(/\*/g, () => {
      if (star >= emphasisTokens.length) return '';
      const index = emphasisTokens[star].index;
      star += 1;
      return marker(index);
    });
  }

  const occurrences = [];
  for (const match of text.matchAll(MARKER_PATTERN)) {
    const index = Number(match[1]);
    if (!Number.isInteger(index) || index < 0 || index >= tokens.length) continue;
    occurrences.push({ index, start: match.index, end: match.index + match[0].length });
  }
  const seen = new Set();
  let validOrder = true;
  let previous = -1;
  for (const occurrence of occurrences) {
    if (seen.has(occurrence.index) || occurrence.index <= previous) { validOrder = false; break; }
    seen.add(occurrence.index);
    previous = occurrence.index;
  }

  const breakTokens = tokens.map((token, index) => ({ ...token, index })).filter((token) => token.kind === 'break');
  const inlineTokens = tokens.map((token, index) => ({ ...token, index })).filter((token) => token.kind !== 'break');
  const allBreaksPresent = validOrder && breakTokens.every((token) => seen.has(token.index));
  const useLineMarkers = breakTokens.length > 0 && allBreaksPresent;

  if (!validOrder) {
    text = text.replace(MARKER_PATTERN, '');
  } else {
    // Drop markers for line breaks if the set is incomplete; the translated
    // text will be split by the original line proportions instead.
    if (!useLineMarkers) {
      for (const token of breakTokens) {
        const pattern = new RegExp(`[ \\t]*⟦\\s*${token.index}\\s*⟧[ \\t]*`, 'g');
        text = text.replace(pattern, ' ');
      }
      text = text.replace(/[ \t]+/g, ' ');
    }
    const missingInline = inlineTokens.filter((token) => !seen.has(token.index));
    for (const token of missingInline) {
      if (token.value.startsWith('</') || token.value.startsWith('{\\')) {
        // Closing tags and ASS overrides naturally close at the end of the cue.
        text += marker(token.index);
      } else if (token.value.startsWith('<') && !token.value.startsWith('</')) {
        const ratio = tokenInsertionRatio(token, sourceLength);
        if (ratio <= 0) text = marker(token.index) + text;
        else text = insertMarkerAtRatio(text, marker(token.index), ratio);
      } else {
        text = insertMarkerAtRatio(text, marker(token.index), tokenInsertionRatio(token, sourceLength));
      }
    }
  }

  if (!validOrder) {
    // Reinsert the complete original markup proportionally.
    const lineMarkers = tokens.filter((token) => token.kind === 'break');
    for (let index = tokens.length - 1; index >= 0; index -= 1) {
      const token = tokens[index];
      if (token.kind === 'break') continue;
      if (token.value.startsWith('<') && !token.value.startsWith('</')) {
        const ratio = tokenInsertionRatio(token, sourceLength);
        text = ratio <= 0 ? marker(index) + text : insertMarkerAtRatio(text, marker(index), ratio);
      } else if (token.value.startsWith('</') || token.value.startsWith('{\\')) {
        text += marker(index);
      } else {
        text = insertMarkerAtRatio(text, marker(index), tokenInsertionRatio(token, sourceLength));
      }
    }
    // Line markers are handled by splitProportional below.
    void lineMarkers;
  }

  // Replace surviving markers with their exact original tokens, respecting
  // whether the source had whitespace around the markup.
  let restored = '';
  let last = 0;
  let pendingSpace = false;
  for (const match of text.matchAll(MARKER_PATTERN)) {
    let chunk = text.slice(last, match.index);
    if (pendingSpace) {
      if (chunk && !/^\s/.test(chunk) && !/^[.,!?;:…»)”"']/.test(chunk) && !/\s$/.test(restored)) restored += ' ';
      pendingSpace = false;
    }
    const index = Number(match[1]);
    const token = Number.isInteger(index) ? tokens[index] : null;
    if (token && token.kind === 'break') {
      restored = (restored + chunk).replace(/[ \t]+$/, '') + '\n';
      last = match.index + match[0].length;
      while (last < text.length && /[ \t]/.test(text[last])) last += 1;
      continue;
    }
    if (token) {
      if (!token.spaceBefore) chunk = chunk.replace(/[ \t]+$/, '');
      else if (!chunk && restored && !/\s$/.test(restored)) restored += ' ';
      restored += chunk + token.value;
      last = match.index + match[0].length;
      if (!token.spaceAfter) {
        while (last < text.length && /[ \t]/.test(text[last])) last += 1;
      } else if (last >= text.length || !/\s/.test(text[last])) {
        pendingSpace = true;
      }
    } else {
      restored += chunk;
      last = match.index + match[0].length;
    }
  }
  let tail = text.slice(last);
  if (pendingSpace && tail && !/^\s/.test(tail) && !/^[.,!?;:…»)”"']/.test(tail)) restored += ' ';
  restored += tail;
  text = restored.replace(/⟦\s*\d+\s*⟧/g, '');

  if (useLineMarkers) {
    // Line-break markers are real newlines again. Clean spaces around them and
    // collapse accidental blank lines while preserving the requested count.
    const lines = text.split('\n').map((line) => line.replace(/[ \t]+/g, ' ').trim());
    const nonEmpty = lines.filter(Boolean);
    if (nonEmpty.length === prepared.lineCount && nonEmpty.every((line) => /[\p{L}\p{N}]/u.test(line))) return nonEmpty.join('\n');
    return splitProportional(nonEmpty.join(' '), prepared.sourceLineLengths);
  }

  text = text.replace(/[ \t]+/g, ' ').trim();
  if (prepared.lineCount > 1) return splitProportional(text, prepared.sourceLineLengths);
  return text;
}
