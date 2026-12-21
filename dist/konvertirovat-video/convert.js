/**
 * Pure helpers for the browser video converter.
 *
 * This module deliberately has no DOM and no FFmpeg imports so `node:test`
 * can exercise the limits, filenames and the exact command line that the
 * browser later passes to the local WebAssembly build.
 */

/** 200 MiB, checked against the selected File's byte size. */
export const MAX_INPUT_BYTES = 200 * 1024 * 1024;

export const INPUT_EXTENSIONS = Object.freeze([
  'mov',
  'webm',
  'mkv',
  'avi',
  'mp4',
]);

export const OUTPUT_FORMATS = Object.freeze(['mp4', 'mp3']);

/** Unknown or missing values keep the original MP4 behaviour. */
export function normalizeOutputFormat(value) {
  return String(value || '').toLowerCase() === 'mp3' ? 'mp3' : 'mp4';
}

/**
 * The scale filter caps the long edge at 1920 and the short edge at 1080,
 * keeps the source aspect ratio, never upscales (the box is clamped to the
 * input size) and forces even dimensions required by yuv420p.
 */
export const SCALE_FILTER =
  "scale=w='if(gte(iw,ih),min(iw,1920),min(iw,1080))':" +
  "h='if(gte(iw,ih),min(ih,1080),min(ih,1920))':" +
  'force_original_aspect_ratio=decrease:force_divisible_by=2';

export function fileExtension(name) {
  const match = /\.([a-z0-9]+)$/i.exec(String(name || '').trim());
  return match ? match[1].toLowerCase() : '';
}

export function isSupportedVideoName(name) {
  return INPUT_EXTENSIONS.includes(fileExtension(name));
}

/**
 * Returns an error code or null. Callers localize the code.
 */
export function validateVideoFile(
  { name, size } = {},
  { maxBytes = MAX_INPUT_BYTES } = {},
) {
  if (!isSupportedVideoName(name)) return 'format';
  if (!Number.isFinite(size) || size <= 0) return 'empty';
  if (size > maxBytes) return 'size';
  return null;
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const mm = minutes < 10 && hours > 0 ? `0${minutes}` : String(minutes);
  const ss = secs < 10 ? `0${secs}` : String(secs);
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${minutes}:${ss}`;
}

/**
 * One file in, one widely compatible MP4 out:
 * H.264 video (yuv420p, faststart) and AAC audio only when the input has it.
 * With format "mp3", only the first audio stream is encoded to a real MP3.
 */
export function buildVideoArgs(inputName, outputName, format = 'mp4') {
  if (normalizeOutputFormat(format) === 'mp3') {
    return [
      '-hide_banner',
      '-nostdin',
      '-y',
      '-i',
      inputName,
      '-map',
      '0:a:0',
      '-vn',
      '-sn',
      '-dn',
      '-map_metadata',
      '-1',
      '-map_chapters',
      '-1',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '192k',
      '-ac',
      '2',
      '-ar',
      '44100',
      '-f',
      'mp3',
      outputName,
    ];
  }

  return [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-i',
    inputName,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
    '-sn',
    '-dn',
    '-map_metadata',
    '-1',
    '-map_chapters',
    '-1',
    '-vf',
    SCALE_FILTER,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '23',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-ac',
    '2',
    '-ar',
    '48000',
    '-movflags',
    '+faststart',
    '-max_muxing_queue_size',
    '1024',
    outputName,
  ];
}

export function outputFileName(originalName, format = 'mp4') {
  const base = String(originalName || '')
    .replace(/\.[^.]+$/, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.\s-]+|[.\s-]+$/g, '')
    .slice(0, 70);
  if (normalizeOutputFormat(format) === 'mp3') {
    return `${base || 'audio'}.mp3`;
  }
  return `${base || 'video'}-h264.mp4`;
}

/**
 * Maps an FFmpeg log tail to a small error code so the UI can explain the
 * likely cause without exposing the whole command line.
 */
export function classifyFfmpegFailure(logLines = [], format = 'mp4') {
  const text = logLines.join('\n').toLowerCase();
  if (normalizeOutputFormat(format) === 'mp3') {
    if (
      /does not contain any stream|matches no streams|no audio stream|could not find audio|audio.*not found|stream map.*audio|invalid stream specifier/.test(
        text,
      )
    ) {
      return 'no-audio';
    }
  } else if (
    /does not contain any stream|matches no streams|no video stream|stream map.*video/.test(
      text,
    )
  ) {
    return 'no-video';
  }
  if (
    /cannot allocate memory|out of memory|memory access out of bounds|abort\(/.test(
      text,
    )
  ) {
    return 'memory';
  }
  if (
    /invalid data found|moov atom not found|could not find codec|decoder|error while decoding|corrupt/.test(
      text,
    )
  ) {
    return 'decode';
  }
  return 'ffmpeg';
}
