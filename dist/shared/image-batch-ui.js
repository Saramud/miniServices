/** Shared validation and queue helpers for the image converter and resize pages. */

import {
  MAX_FILE_BYTES,
  MAX_FILES,
  MAX_IMAGE_PIXELS,
  ImageToolError,
  closeSource,
  decodeImageBlob,
  formatFileSize,
  makeThumbnail,
} from './image-tools.js';
import { isHeifBlob, heifErrorMessage, MAX_HEIF_FILES } from './heif.js';

export function imageErrorMessage(error, en = false) {
  if (error?.message?.startsWith('heif-')) return heifErrorMessage(error.message, en);
  if (error instanceof ImageToolError) {
    if (error.code === 'format') {
      return en
        ? 'not a JPG, PNG or WebP. Choose a supported file'
        : 'это не JPG, PNG или WebP. Выберите поддерживаемый файл';
    }
    if (error.code === 'decode') {
      return en
        ? 'the image is damaged or did not open. Save it again and retry'
        : 'файл повреждён или не открылся. Пересохраните его и попробуйте снова';
    }
    if (error.code === 'pixels') {
      return en
        ? 'more than 40 megapixels. Reduce the image'
        : 'больше 40 мегапикселей. Уменьшите фотографию';
    }
    if (error.code === 'webp-unsupported') {
      return en
        ? 'this browser cannot save WebP. Choose JPG or PNG'
        : 'этот браузер не умеет сохранять WebP. Выберите JPG или PNG';
    }
    if (error.code === 'size') {
      return en ? 'the size is outside the allowed range' : 'размер вне допустимого диапазона';
    }
    if (error.code === 'canvas') {
      return en
        ? 'the browser could not allocate a canvas for this image'
        : 'браузер не смог выделить холст для этого изображения';
    }
  }
  return en
    ? 'the file could not be read. Choose another JPG, PNG or WebP'
    : 'не удалось прочитать файл. Выберите другой JPG, PNG или WebP';
}

export function photoDetail(item, en = false) {
  if (item.heif) return `${item.widthPx ? `${item.widthPx} × ${item.heightPx} px · ` : ''}HEIC/HEIF · ${formatFileSize(item.sizeBytes, en ? 'en' : 'ru')} · ${en ? 'Primary image only' : 'Только основное изображение'}`;
  const format = item.sourceType === 'image/webp'
    ? 'WebP'
    : item.sourceType === 'image/png'
      ? 'PNG'
      : 'JPG';
  return `${item.widthPx} × ${item.heightPx} px · ${formatFileSize(item.sizeBytes, en ? 'en' : 'ru')} · ${format}${item.animated ? (en ? ' · animated' : ' · анимация') : ''}`;
}

/**
 * Reads files sequentially and releases every decoded bitmap. The caller keeps
 * ownership of the original Blobs; nothing is uploaded or persisted.
 */
export async function readPhotoFiles(files, {
  currentCount = 0,
  reserved = 0,
  maxFiles = MAX_FILES,
  isCurrent = () => true,
  onProgress = () => {},
  en = false,
  allowHeif = false,
  heifOnly = false,
  currentHeifCount = 0,
} = {}) {
  const room = maxFiles - currentCount - reserved;
  if (room <= 0) {
    return {
      added: [],
      errors: [],
      limitReached: true,
      skipped: files.length,
      accepted: 0,
    };
  }
  const accepted = files.slice(0, room);
  const skipped = files.length - accepted.length;
  const errors = [];
  const added = [];
  let completed = 0;
  for (const file of accepted) {
    if (!isCurrent()) return { added: [], errors: [], limitReached: false, skipped, accepted: accepted.length };
    try {
      if (file.size > MAX_FILE_BYTES) {
        throw new ImageToolError('size', String(file.size));
      }
      if ((allowHeif || heifOnly) && await isHeifBlob(file)) {
        if (currentHeifCount + added.filter((item) => item.heif).length >= MAX_HEIF_FILES) throw new Error('heif-count');
        added.push({ name: file.name || 'image.heic', blob: file, heif: true, widthPx: null, heightPx: null,
          thumb: new URL('../favicon.svg', import.meta.url).href, sizeBytes: file.size, sourceType: 'image/heic', animated: false, kind: 'file' });
        completed += 1; onProgress(completed, accepted.length); continue;
      }
      if (heifOnly) throw new Error('heif-format');
      const decoded = await decodeImageBlob(file, { allowWebp: true });
      let thumb = '';
      try {
        thumb = makeThumbnail(decoded.source, decoded.widthPx, decoded.heightPx, 0);
      } finally {
        closeSource(decoded.source);
      }
      if (!isCurrent()) return { added: [], errors: [], limitReached: false, skipped, accepted: accepted.length };
      added.push({
        name: file.name || 'image',
        blob: file,
        widthPx: decoded.widthPx,
        heightPx: decoded.heightPx,
        thumb,
        sizeBytes: file.size,
        sourceType: decoded.type,
        animated: decoded.animated,
        kind: 'file',
      });
    } catch (error) {
      if (error instanceof ImageToolError && error.code === 'size') {
        errors.push(en
          ? `${file.name}: larger than the ${MAX_FILE_BYTES / 1024 ** 2} MiB limit.`
          : `${file.name}: больше предела ${MAX_FILE_BYTES / 1024 ** 2} МиБ.`);
      } else {
        errors.push(`${file.name}: ${imageErrorMessage(error, en).replace(/\.$/, '')}.`);
      }
    }
    completed += 1;
    onProgress(completed, accepted.length);
  }
  return { added, errors, limitReached: false, skipped, accepted: accepted.length };
}

export function downloadName(base, suffix, extension) {
  return `${base}${suffix}.${extension}`;
}
