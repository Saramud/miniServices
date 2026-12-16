/**
 * SRT/VTT parsing, linear timing correction and serialisation.
 *
 * The parser keeps everything needed for a lossless VTT round trip: the WEBVTT
 * header, cue identifiers, cue settings and multiline cue text. SRT export is
 * intentionally plain and loses VTT-only positioning data.
 */

export class SubtitleError extends Error {
  constructor(code, { line = 0, detail = '' } = {}) {
    super(detail || code);
    this.name = 'SubtitleError';
    this.code = code;
    this.line = line;
    this.detail = detail;
  }
}

const TIME_PATTERN =
  /^(?:(\d{1,3}):)?(\d{1,2}):(\d{2})[.,](\d{3})$/;

const TIMING_PATTERN =
  /^\s*((?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{3})\s*-->\s*((?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{3})(?:\s+(.*?))?\s*$/;

export function detectSubtitleFormat(text, hint = '') {
  const value = String(text || '').replace(/^\uFEFF/, '').trimStart();
  if (/^WEBVTT(?:\s|$)/.test(value)) return 'vtt';
  const lower = String(hint || '').toLowerCase();
  if (lower.endsWith('.vtt') || lower === 'vtt') return 'vtt';
  if (lower.endsWith('.srt') || lower === 'srt') return 'srt';
  return 'srt';
}

export function parseTimestamp(token, line = 0) {
  const match = String(token).trim().match(TIME_PATTERN);
  if (!match) throw new SubtitleError('time', { line, detail: token });
  const hours = Number(match[1] || 0);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const millis = Number(match[4]);
  if (minutes > 59 || seconds > 59) {
    throw new SubtitleError('time', { line, detail: token });
  }
  return hours * 3_600_000 + minutes * 60_000 + seconds * 1_000 + millis;
}

export function decodeSubtitleFile(bytes) {
  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const [first, second] = input;
  if (first === 0xff && second === 0xfe) {
    return new TextDecoder('utf-16le', { fatal: true }).decode(input);
  }
  if (first === 0xfe && second === 0xff) {
    return new TextDecoder('utf-16be', { fatal: true }).decode(input);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(input);
  } catch (error) {
    const hasUtf8Bom = first === 0xef && second === 0xbb && input[2] === 0xbf;
    if (hasUtf8Bom) throw error;
    return new TextDecoder('windows-1251', { fatal: true }).decode(input);
  }
}

export function signedSubtitleShift(input, direction) {
  const value = String(input).trim().replace(',', '.');
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(value)) return Number.NaN;
  const seconds = Number(value);
  return direction === 'earlier' && seconds !== 0 ? -seconds : seconds;
}

export function formatTimecode(milliseconds, style = 'srt') {
  const value = Math.max(0, Math.round(Number(milliseconds) || 0));
  const hours = Math.floor(value / 3_600_000);
  const minutes = Math.floor((value % 3_600_000) / 60_000);
  const seconds = Math.floor((value % 60_000) / 1_000);
  const millis = value % 1_000;
  const pad = (number, length) => String(number).padStart(length, '0');
  const separator = style === 'vtt' ? '.' : ',';
  return `${pad(hours, 2)}:${pad(minutes, 2)}:${pad(seconds, 2)}${separator}${pad(
    millis,
    3,
  )}`;
}

function blocksWithLines(lines, startLine) {
  const blocks = [];
  let current = [];
  let currentStart = startLine;

  const flush = () => {
    if (!current.length) return;
    let end = current.length;
    while (end > 0 && current[end - 1].trim() === '') end -= 1;
    if (end > 0) {
      blocks.push({ lines: current.slice(0, end), line: currentStart });
    }
    current = [];
  };

  for (let index = startLine; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() === '') {
      flush();
      currentStart = index + 2;
    } else {
      if (!current.length) currentStart = index + 1;
      current.push(line);
    }
  }
  flush();
  return blocks;
}

function parseCue(block, format) {
  const lines = block.lines;
  const first = lines[0].trim();

  if (format === 'vtt' && /^(NOTE|STYLE|REGION)(?:\s|$)/.test(first)) {
    return null;
  }

  let id = '';
  let timingIndex = 0;
  if (!first.includes('-->')) {
    id = first;
    timingIndex = 1;
  }

  if (timingIndex >= lines.length) {
    throw new SubtitleError('timingMissing', { line: block.line + timingIndex });
  }

  const timingLine = lines[timingIndex];
  const timingMatch = timingLine.match(TIMING_PATTERN);
  if (!timingMatch) {
    throw new SubtitleError('timing', {
      line: block.line + timingIndex,
      detail: timingLine.trim(),
    });
  }

  const timingLineNumber = block.line + timingIndex;
  const startMs = parseTimestamp(timingMatch[1], timingLineNumber);
  const endMs = parseTimestamp(timingMatch[2], timingLineNumber);
  if (endMs <= startMs) {
    throw new SubtitleError('timingOrder', { line: timingLineNumber });
  }

  const textLines = lines.slice(timingIndex + 1);
  const nestedTiming = textLines.findIndex((line) => TIMING_PATTERN.test(line));
  if (nestedTiming !== -1) {
    throw new SubtitleError('timing', { line: timingLineNumber + 1 + nestedTiming });
  }
  while (textLines.length && textLines[textLines.length - 1].trim() === '') {
    textLines.pop();
  }

  return {
    id,
    startMs,
    endMs,
    settings: (timingMatch[3] || '').trim(),
    textLines,
    text: textLines.join('\n'),
  };
}

/**
 * Parses SRT or VTT text. CRLF and a UTF-8 BOM are accepted.
 * @returns {{format: 'srt'|'vtt', header: string, cues: object[], vttBlocks: object[]}}
 */
export function parseSubtitles(text, { format = '' } = {}) {
  const normalized = String(text || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const resolvedFormat = detectSubtitleFormat(normalized, format);

  let header = '';
  let startLine = 0;

  if (resolvedFormat === 'vtt') {
    if (!/^WEBVTT(?:\s|$)/.test((lines[0] || '').trim())) {
      throw new SubtitleError('vttHeader', { line: 1 });
    }
    const headerLines = [];
    let index = 0;
    while (index < lines.length && lines[index].trim() !== '') {
      if (TIMING_PATTERN.test(lines[index])) {
        throw new SubtitleError('timing', { line: index + 1 });
      }
      headerLines.push(lines[index]);
      index += 1;
    }
    header = headerLines.join('\n').trimEnd();
    startLine = index;
  }

  const blocks = blocksWithLines(lines, startLine);
  const cues = [];
  const vttBlocks = [];
  for (const block of blocks) {
    const cue = parseCue(block, resolvedFormat);
    if (cue) cues.push({ ...cue, format: resolvedFormat, sourceIndex: cues.length });
    else vttBlocks.push({ before: cues.length, text: block.lines.join('\n') });
  }

  return { format: resolvedFormat, header, cues, vttBlocks };
}

/**
 * Applies one linear formula to every start and end.
 *
 * @param {object[]} cues
 * @param {{mode: 'shift', shiftSeconds: number} |
 *   {mode: 'twoPoint', anchors: {index: number, targetMs: number}[]}} options
 */
export function transformSubtitles(cues, options = {}) {
  if (!Array.isArray(cues) || cues.length === 0) {
    throw new SubtitleError('noCues');
  }

  let rate = 1;
  let offsetMs = 0;

  if (options.mode === 'twoPoint') {
    const anchors = Array.isArray(options.anchors) ? options.anchors : [];
    if (anchors.length !== 2) throw new SubtitleError('anchorsCount');

    const [first, second] = anchors;
    if (
      !Number.isInteger(first.index) ||
      !Number.isInteger(second.index) ||
      first.index < 0 ||
      second.index < 0 ||
      first.index >= cues.length ||
      second.index >= cues.length
    ) {
      throw new SubtitleError('anchorRange');
    }
    if (first.index === second.index) throw new SubtitleError('anchorDifferent');
    if (first.index > second.index) throw new SubtitleError('anchorOrder');

    const sourceA = cues[first.index].startMs;
    const sourceB = cues[second.index].startMs;
    if (!(sourceB > sourceA)) throw new SubtitleError('anchorSourceOrder');

    if (
      !Number.isFinite(first.targetMs) ||
      !Number.isFinite(second.targetMs) ||
      first.targetMs < 0 ||
      second.targetMs < 0
    ) {
      throw new SubtitleError('anchorTarget');
    }
    if (!(second.targetMs > first.targetMs)) {
      throw new SubtitleError('anchorTargetOrder');
    }

    rate = (second.targetMs - first.targetMs) / (sourceB - sourceA);
    offsetMs = first.targetMs - rate * sourceA;
  } else {
    const seconds = Number(options.shiftSeconds);
    if (!Number.isFinite(seconds)) throw new SubtitleError('shiftValue');
    offsetMs = seconds * 1_000;
  }

  const transformed = [];
  let excludedCount = 0;

  for (const cue of cues) {
    const rawStart = Math.round(cue.startMs * rate + offsetMs);
    const startMs = Math.max(0, rawStart);
    const endMs = Math.max(rawStart + 1, Math.round(cue.endMs * rate + offsetMs));

    if (endMs <= 0) {
      excludedCount += 1;
      continue;
    }

    const next = { ...cue, startMs, endMs };
    // WebVTT karaoke timestamps are absolute, just like the cue boundaries.
    if (cue.format === 'vtt' && (rate !== 1 || offsetMs !== 0)) {
      let previous = startMs;
      next.text = cue.text.replace(/<((?:\d{1,3}:)?[0-5]\d:[0-5]\d\.\d{3})>/g, (_, stamp) => {
        const time = Math.round(parseTimestamp(stamp) * rate + offsetMs);
        if (time <= previous || time >= endMs) return '';
        previous = time;
        return '<' + formatTimecode(time, 'vtt') + '>';
      });
      next.textLines = next.text.split('\n');
    }
    transformed.push(next);
  }

  return {
    cues: transformed,
    excludedCount,
    processedCount: transformed.length,
    rate,
    offsetMs,
  };
}

/**
 * Serialises cues to SRT or VTT. VTT keeps the header, cue identifiers and
 * settings; SRT has numeric sequence numbers and comma-separated milliseconds.
 */
export function serializeSubtitles(
  { format = 'srt', header = '', cues = [], vttBlocks = [] },
  targetFormat = format,
  { preserveIds = false } = {},
) {
  if (targetFormat === 'vtt') {
    const output = [header || 'WEBVTT', ''];
    // Keep NOTE, STYLE and REGION in source order even after trimming cues.
    let block = 0;
    function writeBlocks(before) {
      while (block < vttBlocks.length && vttBlocks[block].before <= before) {
        output.push(vttBlocks[block++].text, '');
      }
    }
    for (const cue of cues) {
      writeBlocks(cue.sourceIndex);
      if (cue.id) output.push(cue.id);
      const settings = cue.settings ? ` ${cue.settings}` : '';
      output.push(
        `${formatTimecode(cue.startMs, 'vtt')} --> ${formatTimecode(
          cue.endMs,
          'vtt',
        )}${settings}`,
      );
      output.push(...(cue.textLines?.length ? cue.textLines : [cue.text || '']));
      output.push('');
    }
    writeBlocks(Infinity);
    return `${output.join('\n').replace(/\n+$/, '')}\n`;
  }

  const output = [];
  cues.forEach((cue, index) => {
    output.push(preserveIds && format === 'srt' && cue.id ? String(cue.id) : String(index + 1));
    output.push(
      `${formatTimecode(cue.startMs, 'srt')} --> ${formatTimecode(
        cue.endMs,
        'srt',
      )}`,
    );
    output.push(...(cue.textLines?.length ? cue.textLines : [cue.text || '']));
    output.push('');
  });
  return output.join('\n');
}

export function cuePreview(cue, limit = 72) {
  const text = String(cue?.text || '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}
