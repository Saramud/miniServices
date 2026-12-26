/**
 * Protect subtitle markup while a whole cue is sent to the browser translator.
 *
 * Translating line by line or between inline tags splits sentences and drops
 * context. This module replaces tags, entities and line breaks with stable
 * numeric markers, lets the caller translate the complete cue once, and then
 * restores the exact formatting around the translated text.
 */

const TOKEN_PATTERN = /(<[^>]*>|\{\\[^}]*\}|&(?:#\d+|#x[\da-f]+|[a-z]+);|⟦[ \t]*\d+[ \t]*⟧|\r\n|\r|\n)/gi;
const MARKER_PATTERN = /⟦\s*(\d+)\s*⟧/g;
const EMPHASIS_TAG = /^<\/?(?:b|i|u|s|em|strong|small|big|font|span|ruby|rt|rp|v|c|lang)(?:\s[^>]*)?>$/i;

function marker(index) {
  return `⟦${index}⟧`;
}

function isLineBreak(value) {
  return value === '\n' || value === '\r' || value === '\r\n';
}

function tokenKind(value) {
  if (value.startsWith('⟦')) return 'literal';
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
 * @returns {{masked:string, tokens:object[], sourceLength:number, lineCount:number, sourceLineLengths:number[]}}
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
    const previous = tokens[index - 1];
    // Nested tags around the same words need only one emphasis delimiter.
    // Sending **two** instead of *two* can change the translated numeral.
    token.nested = token.emphasis && previous?.emphasis && cursor === match.index
      && previous.value.startsWith('</') === value.startsWith('</');
    tokens.push(token);
    masked += token.emphasis
      ? (token.nested ? '' : '*')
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
    source,
    sourceLength: source.length,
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
    boundaries.push({ before: visible, after: visible + size, atStart: start, atEnd: offset });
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

  // Spaces inside voice labels and tag attributes are not line boundaries.
  const words = clean.match(/(?:<[^>]*>|\{\\[^}]*\}|\S)+/g) || [];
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

  // A shorter translation cannot fill every line without splitting words.
  return words.join('\n');
}

const MAX_WRAP_LINE = 42;
const WRAP_MARKUP = /<[^>]*>|\{\\[^}]*\}|&(?:#\d+|#x[\da-f]+|[a-z]+);/gi;

function visibleWrapWidth(value) {
  return [...String(value || '').replace(WRAP_MARKUP, (match) => match.startsWith('&') ? 'X' : '')].length;
}

/** Balance one long translated line into lines of at most maxLength visible characters. */
function wrapCueLine(line, maxLength = MAX_WRAP_LINE) {
  if (!line || visibleWrapWidth(line) <= maxLength) return line;
  const words = line.match(/(?:<[^>]*>|\{\\[^}]*\}|\S)+/g);
  if (!words || words.length < 2) return line;
  const widths = words.map(visibleWrapWidth);
  let lineCount = 1;
  let current = 0;
  for (const width of widths) {
    if (!current) current = width;
    else if (current + 1 + width <= maxLength) current += 1 + width;
    else { lineCount += 1; current = width; }
  }
  const count = words.length;
  const prefix = [0];
  for (const width of widths) prefix.push(prefix[prefix.length - 1] + width);
  const lineWidth = (from, to) => prefix[to] - prefix[from] + Math.max(0, to - from - 1);
  const lineCost = (from, to) => {
    const width = lineWidth(from, to);
    if (width > maxLength && to - from > 1) return Number.POSITIVE_INFINITY;
    const slack = maxLength - width;
    return slack * slack + (width > maxLength ? 1_000_000 : 0);
  };
  const dp = Array.from({ length: lineCount + 1 }, () => Array(count + 1).fill(Number.POSITIVE_INFINITY));
  const previous = Array.from({ length: lineCount + 1 }, () => Array(count + 1).fill(-1));
  dp[0][0] = 0;
  for (let line = 1; line <= lineCount; line += 1) {
    for (let end = 1; end <= count; end += 1) {
      for (let start = line - 1; start < end; start += 1) {
        if (!Number.isFinite(dp[line - 1][start])) continue;
        const cost = dp[line - 1][start] + lineCost(start, end);
        if (cost < dp[line][end]) { dp[line][end] = cost; previous[line][end] = start; }
      }
    }
  }
  if (!Number.isFinite(dp[lineCount][count])) return line;
  const lines = [];
  let end = count;
  for (let line = lineCount; line >= 1; line -= 1) {
    const start = previous[line][end];
    lines.unshift(words.slice(start, end).join(' '));
    end = start;
  }
  return lines.join('\n');
}

export function wrapCueLines(text, maxLength = MAX_WRAP_LINE) {
  return String(text ?? '').split('\n').map((line) => wrapCueLine(line, maxLength)).join('\n');
}

function firstVisibleLetter(text) {
  const value = String(text ?? '');
  let index = 0;
  while (index < value.length) {
    if (value[index] === '<') {
      const end = value.indexOf('>', index);
      if (end !== -1) { index = end + 1; continue; }
    }
    if (value[index] === '{' && value[index + 1] === '\\') {
      const end = value.indexOf('}', index);
      if (end !== -1) { index = end + 1; continue; }
    }
    if (value[index] === '&') {
      const entity = value.slice(index).match(/^&(?:#\d+|#x[\da-f]+|[a-z]+);/i);
      if (entity) { index += entity[0].length; continue; }
    }
    const codePoint = value.codePointAt(index);
    const char = String.fromCodePoint(codePoint);
    if (/\p{L}/u.test(char)) return { index, char };
    index += char.length;
  }
  return null;
}

/** Keep sentence capitalization after the translator lowercases a word after inline markup. */
export function matchCueLeadingCase(source, translated) {
  const original = firstVisibleLetter(source);
  if (!original) return translated;
  const upper = original.char.toLocaleUpperCase();
  const lower = original.char.toLocaleLowerCase();
  if (original.char !== upper || upper === lower) return translated;
  const target = firstVisibleLetter(translated);
  if (!target) return translated;
  if (target.char === target.char.toLocaleLowerCase() && target.char !== target.char.toLocaleUpperCase()) {
    return translated.slice(0, target.index) + target.char.toLocaleUpperCase()
      + translated.slice(target.index + target.char.length);
  }
  return translated;
}

/**
 * Restore original tags, entities, ASS overrides and line breaks in a
 * translated cue. Missing markers fall back to deterministic restoration so
 * the result keeps the original line count where word boundaries allow it.
 *
 * @param {ReturnType<typeof prepareCueTranslation>} prepared
 * @param {string} translated
 * @returns {string}
 */
export function restoreCueTranslation(prepared, translated) {
  const tokens = prepared.tokens || [];
  const sourceLength = prepared.sourceLength;
  let text = String(translated ?? '').replace(/\r\n?/g, '\n').trim();
  if (!text) return '';

  // Emphasis tags were sent as asterisks. Map each asterisk back to the next
  // such token; extras introduced by a model are dropped, missing ones are
  // restored by the normal missing-marker fallback below.
  const emphasisGroups = [];
  tokens.forEach((token, index) => {
    if (!token.emphasis) return;
    if (token.nested) emphasisGroups[emphasisGroups.length - 1] += marker(index);
    else emphasisGroups.push(marker(index));
  });
  if (emphasisGroups.length) {
    let star = 0;
    text = text.replace(/\*/g, () => emphasisGroups[star++] || '');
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
      if (token.value.startsWith('</')) {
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
      } else if (token.value.startsWith('</')) {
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
      else if ((chunk || restored) && !/\s$/.test(chunk || restored)) chunk += ' ';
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
  text = restored;

  let result;
  if (useLineMarkers) {
    // Line-break markers are real newlines again. Clean spaces around them and
    // collapse accidental blank lines while preserving the requested count.
    const lines = text.split('\n').map((line) => line.replace(/[ \t]+/g, ' ').trim());
    const nonEmpty = lines.filter(Boolean);
    if (nonEmpty.length === prepared.lineCount && nonEmpty.every((line) => /[\p{L}\p{N}]/u.test(line))) result = nonEmpty.join('\n');
    else result = splitProportional(nonEmpty.join(' '), prepared.sourceLineLengths);
  } else {
    text = text.replace(/[ \t]+/g, ' ').trim();
    result = prepared.lineCount > 1 ? splitProportional(text, prepared.sourceLineLengths) : text;
  }
  return wrapCueLines(matchCueLeadingCase(prepared.source, result));
}
