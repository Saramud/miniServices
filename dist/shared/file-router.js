/**
 * File-first escape hatch for the catalogue: read a small header, guess the
 * file kind and list tools from the real registry that accept it. Nothing is
 * uploaded or persisted; the File stays in memory until the user picks a tool.
 */

import { isHeifSignature } from './heif.js';
import { TOOL_REGISTRY, routeFor } from './tool-registry.js';
import { withSiteBase } from './site-path.js';

const PREFERRED_ORDER = Object.freeze({
  image: [
    'compress',
    'resize-image',
    'crop-image',
    'image-converter',
    'photos-to-pdf',
    'print',
    'document-scanner',
    'id-photo',
    'remove-background',
    'remove-exif',
    'image-to-text',
  ],
  heif: ['heic-to-jpg', 'photos-to-pdf', 'image-converter'],
  pdf: [
    'compress-pdf',
    'merge-pdf',
    'split-pdf',
    'organize-pdf',
    'pdf-to-image',
    'pdf-to-text',
    'sign-pdf',
    'translate-pdf',
    'summarize-pdf',
  ],
  video: [
    'video-convert',
    'compress-video',
    'gifEnd',
    'video-to-mp3',
    'video-to-srt',
    'audio-to-text',
  ],
  audio: ['video-to-mp3', 'video-to-srt', 'audio-to-text'],
  text: ['translate-subtitles', 'subtitles'],
});

const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp']);
const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'mkv', 'avi', 'm4v', 'ogv']);
const AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'opus']);
const TEXT_EXTENSIONS = new Set(['txt', 'srt', 'vtt']);

function ascii(bytes, start, length) {
  return String.fromCharCode(...bytes.slice(start, start + length));
}

function extensionOf(name) {
  const match = String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/);
  return match ? match[1] : '';
}

/**
 * Classify a file from its first bytes with MIME type and extension as a
 * fallback. Returns 'pdf', 'heif', 'gif', 'image', 'video', 'audio', 'text'
 * or '' when the type cannot be recognised.
 */
export function classifyFileHeader(bytes, { type = '', name = '' } = {}) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  const mime = String(type || '').toLowerCase();
  const ext = extensionOf(name);

  if (data.length >= 5 && ascii(data, 0, 5) === '%PDF-') return 'pdf';
  if (isHeifSignature(data)) return 'heif';
  if (
    data.length >= 8 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47 &&
    data[4] === 0x0d &&
    data[5] === 0x0a &&
    data[6] === 0x1a &&
    data[7] === 0x0a
  ) {
    return 'image';
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return 'image';
  }
  if (
    data.length >= 12 &&
    ascii(data, 0, 4) === 'RIFF' &&
    ascii(data, 8, 4) === 'WEBP'
  ) {
    return 'image';
  }
  if (
    data.length >= 6 &&
    (ascii(data, 0, 6) === 'GIF87a' || ascii(data, 0, 6) === 'GIF89a')
  ) {
    return 'gif';
  }
  if (data.length >= 12 && ascii(data, 0, 4) === 'RIFF') {
    const form = ascii(data, 8, 4);
    if (form === 'WAVE') return 'audio';
    if (form === 'AVI ') return 'video';
  }
  if (data.length >= 4 && ascii(data, 0, 4) === 'OggS') {
    return mime.startsWith('video/') || ext === 'ogv' ? 'video' : 'audio';
  }
  if (data.length >= 3 && ascii(data, 0, 3) === 'ID3') return 'audio';
  if (
    data.length >= 2 &&
    data[0] === 0xff &&
    (data[1] & 0xe0) === 0xe0 &&
    (data[1] & 0x06) !== 0x00
  ) {
    return 'audio';
  }
  if (
    data.length >= 4 &&
    data[0] === 0x1a &&
    data[1] === 0x45 &&
    data[2] === 0xdf &&
    data[3] === 0xa3
  ) {
    return 'video';
  }
  if (data.length >= 12 && ascii(data, 4, 4) === 'ftyp') {
    const brand = ascii(data, 8, 4);
    return ['M4A ', 'M4B ', 'M4P '].includes(brand) ? 'audio' : 'video';
  }

  if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (
    mime === 'image/heic' ||
    mime === 'image/heif' ||
    ext === 'heic' ||
    ext === 'heif'
  ) {
    return 'heif';
  }
  if (mime === 'image/gif' || ext === 'gif') return 'gif';
  if (mime.startsWith('image/') || IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (mime.startsWith('video/') || VIDEO_EXTENSIONS.has(ext)) return 'video';
  if (mime.startsWith('audio/') || AUDIO_EXTENSIONS.has(ext)) return 'audio';
  if (mime.startsWith('text/') || TEXT_EXTENSIONS.has(ext)) return 'text';
  return '';
}

export async function detectFileKind(file) {
  let bytes = new Uint8Array(0);
  try {
    bytes = new Uint8Array(await file.slice(0, 256).arrayBuffer());
  } catch {
    /* Fall back to MIME type and extension below. */
  }
  return classifyFileHeader(bytes, {
    type: file?.type || '',
    name: file?.name || '',
  });
}

/**
 * Tools that accept the kind, in a task-oriented order for that kind.
 * Routes include the site base so GitHub Pages subpaths keep working.
 */
export function compatibleTools(kind, { lang = 'ru', basePath = '/' } = {}) {
  if (!kind) return [];
  const english = String(lang || '').toLowerCase().startsWith('en');
  const order = PREFERRED_ORDER[kind] || [];
  const rank = (id) => {
    const index = order.indexOf(id);
    return index < 0 ? order.length : index;
  };
  return TOOL_REGISTRY
    .map((tool, registryIndex) => ({ tool, registryIndex }))
    .filter(({ tool }) => tool.accepts.includes(kind))
    .sort((left, right) =>
      rank(left.tool.id) - rank(right.tool.id) ||
      left.registryIndex - right.registryIndex)
    .map(({ tool }) => ({
      id: tool.id,
      title: english ? tool.titleEn : tool.titleRu,
      href: withSiteBase(routeFor(tool, lang), basePath),
      route: routeFor(tool, lang),
      icon: tool.icon,
    }));
}
