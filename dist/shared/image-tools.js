/**
 * Browser-side helpers for the image tools.
 *
 * Files are checked by their real signature before decoding. Only thumbnails
 * stay in memory between steps; the original compressed Blob is kept untouched
 * and decoded again when a result is prepared. Temporary bitmaps and canvases
 * are released after every operation.
 */

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_IMAGE_PIXELS = 40_000_000;
export const MAX_FILES = 50;

export class ImageToolError extends Error {
  constructor(code, message = '') {
    super(message || code);
    this.name = 'ImageToolError';
    this.code = code;
  }
}

export function formatFileSize(bytes, locale = 'ru') {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  const u = (ru, en) => (locale === 'en' ? en : ru);
  if (bytes < 1024) return `${Math.round(bytes)} ${u('Б', 'B')}`;
  if (bytes < 1024 * 1024) {
    return `${formatDecimal(bytes / 1024, locale, 1)} ${u('КБ', 'KB')}`;
  }
  return `${formatDecimal(bytes / (1024 * 1024), locale, 2)} ${u('МБ', 'MB')}`;
}

export function formatMegabytes(bytes, locale = 'ru') {
  if (!Number.isFinite(bytes)) return '—';
  return `${formatDecimal(bytes / 1_000_000, locale, 2)} ${locale === 'en' ? 'MB' : 'МБ'}`;
}

export function formatDecimal(value, locale = 'ru', digits = 1) {
  if (!Number.isFinite(value)) return '—';
  const factor = 10 ** digits;
  let text = (Math.round(value * factor) / factor).toFixed(digits);
  if (text.includes('.')) text = text.replace(/0+$/, '').replace(/\.$/, '');
  return locale === 'en' ? text : text.replace('.', ',');
}

export function parseDecimal(raw) {
  const normalized = String(raw)
    .trim()
    .replace(/\s+/g, '')
    .replace(',', '.');
  if (!normalized) return Number.NaN;
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(normalized)) return Number.NaN;
  return Number(normalized);
}

export function sanitizeFileBase(name, fallback = 'image') {
  const withoutExtension = String(name || '').replace(/\.[^.]+$/, '');
  const safe = withoutExtension
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.\s-]+|[.\s-]+$/g, '')
    .slice(0, 70);
  return safe || fallback;
}

export function extensionForType(type) {
  if (type === 'image/png') return 'png';
  if (type === 'image/webp') return 'webp';
  return 'jpg';
}

export function mimeForFormat(format) {
  if (format === 'png') return 'image/png';
  if (format === 'webp') return 'image/webp';
  return 'image/jpeg';
}

let webpEncodingSupport;

/**
 * Canvas silently falls back to PNG when it cannot encode WebP. Probe once and
 * let callers reject that fallback instead of mislabelling the result.
 */
export function supportsWebpEncoding() {
  if (webpEncodingSupport !== undefined) return webpEncodingSupport;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    webpEncodingSupport = /^data:image\/webp[;,]/.test(
      canvas.toDataURL('image/webp'),
    );
  } catch {
    webpEncodingSupport = false;
  }
  return webpEncodingSupport;
}

export async function blobToBytes(blob) {
  return new Uint8Array(await blob.arrayBuffer());
}

export async function assertImageSignature(blob, { allowWebp = false } = {}) {
  let bytes;
  try {
    bytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  } catch {
    throw new ImageToolError('read');
  }

  const jpeg =
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff;
  const png =
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a;
  const webp =
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50;

  if (jpeg) return 'image/jpeg';
  if (png) return 'image/png';
  if (allowWebp && webp) return 'image/webp';
  throw new ImageToolError('format');
}

function readUint32BE(bytes, offset) {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function readUint32LE(bytes, offset) {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function chunkId(bytes, offset) {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3],
  );
}

/**
 * Detects animated WebP and APNG. The first frame is what browsers decode, so
 * callers need to disclose that when the file is re-encoded.
 */
export async function detectImageMotion(blob, type) {
  if (type !== 'image/webp' && type !== 'image/png') return false;
  try {
    const head = new Uint8Array(
      await blob.slice(0, type === 'image/webp' ? 128 : 65_536).arrayBuffer(),
    );
    if (type === 'image/webp') {
      let offset = 12;
      while (offset + 8 <= head.length) {
        const id = chunkId(head, offset);
        if (id === 'ANIM' || id === 'ANMF') return true;
        if (id === 'VP8X') {
          return offset + 9 <= head.length && (head[offset + 8] & 0x02) !== 0;
        }
        if (id === 'VP8 ' || id === 'VP8L') return false;
        const size = readUint32LE(head, offset + 4);
        offset += 8 + size + (size & 1);
      }
      return false;
    }

    let offset = 8;
    while (offset + 8 <= head.length) {
      const id = chunkId(head, offset + 4);
      if (id === 'acTL') return true;
      if (id === 'IDAT' || id === 'IEND') return false;
      offset += 12 + readUint32BE(head, offset);
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Decodes a Blob and checks the file limits. The caller owns the returned
 * ImageBitmap and must call close().
 */
export async function decodeImageBlob(blob, { allowWebp = false } = {}) {
  const type = await assertImageSignature(blob, { allowWebp });
  const animated = await detectImageMotion(blob, type);
  let source;
  try {
    if (typeof createImageBitmap === 'function') {
      source = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    } else {
      source = await imageFromBlob(blob);
    }
  } catch {
    throw new ImageToolError('decode');
  }

  const widthPx = source.width || source.naturalWidth;
  const heightPx = source.height || source.naturalHeight;

  if (!(widthPx > 0) || !(heightPx > 0)) {
    closeSource(source);
    throw new ImageToolError('decode');
  }

  if (widthPx * heightPx > MAX_IMAGE_PIXELS) {
    closeSource(source);
    throw new ImageToolError('pixels', `${widthPx}x${heightPx}`);
  }

  return { source, widthPx, heightPx, type, animated };
}

function imageFromBlob(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('decode'));
    };
    image.src = url;
  });
}

export function closeSource(source) {
  if (source && typeof source.close === 'function') source.close();
}

export function orientedSize(widthPx, heightPx, rotation = 0) {
  return rotation % 180 === 0
    ? { widthPx, heightPx }
    : { widthPx: heightPx, heightPx: widthPx };
}

export function drawSourceToCanvas(
  source,
  widthPx,
  heightPx,
  { rotation = 0, background = '#fff', smoothing = true } = {},
) {
  const oriented = orientedSize(widthPx, heightPx, rotation);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(oriented.widthPx));
  canvas.height = Math.max(1, Math.round(oriented.heightPx));
  const context = canvas.getContext('2d', { alpha: background === null });
  if (!context) throw new ImageToolError('canvas');

  if (background !== null) {
    context.fillStyle = background;
    context.fillRect(0, 0, canvas.width, canvas.height);
  }

  context.imageSmoothingEnabled = smoothing;
  context.imageSmoothingQuality = 'high';
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate((rotation * Math.PI) / 180);
  context.drawImage(
    source,
    -widthPx / 2,
    -heightPx / 2,
    widthPx,
    heightPx,
  );
  return canvas;
}

export function makeThumbnail(source, widthPx, heightPx, rotation = 0, side = 180) {
  const oriented = orientedSize(widthPx, heightPx, rotation);
  const scale = Math.min(1, side / Math.max(oriented.widthPx, oriented.heightPx));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(oriented.widthPx * scale));
  canvas.height = Math.max(1, Math.round(oriented.heightPx * scale));
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new ImageToolError('canvas');

  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  const drawWidth = widthPx * scale;
  const drawHeight = heightPx * scale;
  ctx.drawImage(source, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);
  return canvas.toDataURL('image/jpeg', 0.8);
}

export function canvasToBlob(canvas, type = 'image/jpeg', quality = 0.86) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new ImageToolError('encode'));
          return;
        }
        resolve(blob);
      },
      type,
      quality,
    );
  });
}

/**
 * Draws a decoded image into a JPEG, PNG or WebP Blob with optional rotation
 * and a maximum width. JPEG always gets a white background; PNG and WebP keep
 * transparency. WebP support is opt-in and never silently falls back to PNG.
 */
export async function renderImageBlob(
  blob,
  {
    rotation = 0,
    maxWidth = null,
    maxSide = null,
    format = 'jpeg',
    quality = 0.86,
    allowWebp = false,
  } = {},
) {
  const mime = mimeForFormat(format);
  if (format === 'webp' && !supportsWebpEncoding()) {
    throw new ImageToolError('webp-unsupported');
  }
  const decoded = await decodeImageBlob(blob, {
    allowWebp: allowWebp || format === 'webp',
  });
  try {
    const oriented = orientedSize(decoded.widthPx, decoded.heightPx, rotation);
    let desiredWidth = oriented.widthPx;
    let desiredHeight = oriented.heightPx;

    if (Number.isFinite(maxWidth) && maxWidth > 0 && desiredWidth > maxWidth) {
      desiredHeight = (desiredHeight * maxWidth) / desiredWidth;
      desiredWidth = maxWidth;
    }
    if (
      Number.isFinite(maxSide) &&
      maxSide > 0 &&
      Math.max(desiredWidth, desiredHeight) > maxSide
    ) {
      const scale = maxSide / Math.max(desiredWidth, desiredHeight);
      desiredWidth *= scale;
      desiredHeight *= scale;
    }

    desiredWidth = Math.max(1, Math.round(desiredWidth));
    desiredHeight = Math.max(1, Math.round(desiredHeight));

    const canvas = document.createElement('canvas');
    canvas.width = desiredWidth;
    canvas.height = desiredHeight;
    const keepsAlpha = format === 'png' || format === 'webp';
    const context = canvas.getContext('2d', { alpha: keepsAlpha });
    if (!context) throw new ImageToolError('canvas');

    if (!keepsAlpha) {
      context.fillStyle = '#fff';
      context.fillRect(0, 0, desiredWidth, desiredHeight);
    }
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.translate(desiredWidth / 2, desiredHeight / 2);
    context.rotate((rotation * Math.PI) / 180);
    const drawWidth = rotation % 180 === 0 ? desiredWidth : desiredHeight;
    const drawHeight = rotation % 180 === 0 ? desiredHeight : desiredWidth;
    context.drawImage(
      decoded.source,
      -drawWidth / 2,
      -drawHeight / 2,
      drawWidth,
      drawHeight,
    );

    const outBlob = await canvasToBlob(canvas, mime, quality);
    const bytes = await blobToBytes(outBlob);
    const sniffedType = typeFromBytes(bytes);
    if (format === 'webp' && sniffedType !== 'image/webp') {
      throw new ImageToolError('webp-unsupported');
    }
    const actualType = sniffedType || outBlob.type || mime;
    const finalBlob =
      outBlob.type === actualType
        ? outBlob
        : new Blob([outBlob], { type: actualType });
    return {
      blob: finalBlob,
      bytes,
      widthPx: desiredWidth,
      heightPx: desiredHeight,
      type: actualType,
    };
  } finally {
    closeSource(decoded.source);
  }
}

/**
 * Pure resize planning shared by the resize page and node tests.
 * Modes: long-side, width, exact. Proportions are kept unless lockAspect=false.
 */
export function computeResizeSize(widthPx, heightPx, {
  mode = 'long-side',
  longSide = 1920,
  width = null,
  height = null,
  lockAspect = true,
  allowUpscale = false,
} = {}) {
  const sourceWidth = Math.max(1, Math.round(widthPx));
  const sourceHeight = Math.max(1, Math.round(heightPx));
  const maxSide = Math.max(sourceWidth, sourceHeight);
  const unchanged = { width: sourceWidth, height: sourceHeight, changed: false };

  if (mode === 'long-side') {
    const target = Number(longSide);
    if (!(target > 0)) throw new ImageToolError('size');
    if (!allowUpscale && target >= maxSide) return unchanged;
    const scale = target / maxSide;
    return {
      width: Math.max(1, Math.round(sourceWidth * scale)),
      height: Math.max(1, Math.round(sourceHeight * scale)),
      changed: true,
    };
  }

  if (mode === 'width') {
    const target = Number(width);
    if (!(target > 0)) throw new ImageToolError('size');
    if (!allowUpscale && target >= sourceWidth) return unchanged;
    const scale = target / sourceWidth;
    return {
      width: Math.max(1, Math.round(sourceWidth * scale)),
      height: Math.max(1, Math.round(sourceHeight * scale)),
      changed: true,
    };
  }

  if (mode === 'exact') {
    let targetWidth = Number(width);
    let targetHeight = Number(height);
    if (lockAspect) {
      if (targetWidth > 0 && targetHeight > 0) {
        const scale = Math.min(targetWidth / sourceWidth, targetHeight / sourceHeight);
        targetWidth = sourceWidth * scale;
        targetHeight = sourceHeight * scale;
      } else if (targetWidth > 0) {
        targetHeight = sourceHeight * (targetWidth / sourceWidth);
      } else if (targetHeight > 0) {
        targetWidth = sourceWidth * (targetHeight / sourceHeight);
      }
    }
    if (!(targetWidth > 0) || !(targetHeight > 0)) throw new ImageToolError('size');
    if (!allowUpscale) {
      targetWidth = Math.min(targetWidth, sourceWidth);
      targetHeight = Math.min(targetHeight, sourceHeight);
    }
    const next = {
      width: Math.max(1, Math.round(targetWidth)),
      height: Math.max(1, Math.round(targetHeight)),
    };
    return { ...next, changed: next.width !== sourceWidth || next.height !== sourceHeight };
  }

  throw new ImageToolError('mode');
}

/**
 * Draws a decoded image into an exact output size. The caller decides the
 * dimensions through computeResizeSize; this function owns the canvas and
 * releases the decoded bitmap even when encoding fails.
 */
export async function resizeImageBlob(blob, {
  width,
  height,
  format = 'jpeg',
  quality = 0.9,
  allowWebp = false,
} = {}) {
  const mime = mimeForFormat(format);
  if (format === 'webp' && !supportsWebpEncoding()) {
    throw new ImageToolError('webp-unsupported');
  }
  const targetWidth = Math.max(1, Math.round(Number(width)));
  const targetHeight = Math.max(1, Math.round(Number(height)));
  if (!Number.isFinite(targetWidth) || !Number.isFinite(targetHeight) ||
      targetWidth * targetHeight > MAX_IMAGE_PIXELS) {
    throw new ImageToolError('pixels');
  }
  const decoded = await decodeImageBlob(blob, {
    allowWebp: allowWebp || format === 'webp',
  });
  try {
    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const keepsAlpha = format === 'png' || format === 'webp';
    const context = canvas.getContext('2d', { alpha: keepsAlpha });
    if (!context) throw new ImageToolError('canvas');
    if (!keepsAlpha) {
      context.fillStyle = '#fff';
      context.fillRect(0, 0, targetWidth, targetHeight);
    }
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(decoded.source, 0, 0, targetWidth, targetHeight);
    const outBlob = await canvasToBlob(canvas, mime, quality);
    const bytes = await blobToBytes(outBlob);
    const actualType = typeFromBytes(bytes) || outBlob.type || mime;
    if (format === 'webp' && actualType !== 'image/webp') {
      throw new ImageToolError('webp-unsupported');
    }
    const finalBlob = outBlob.type === actualType
      ? outBlob
      : new Blob([outBlob], { type: actualType });
    return {
      blob: finalBlob,
      bytes,
      widthPx: targetWidth,
      heightPx: targetHeight,
      type: actualType,
    };
  } finally {
    closeSource(decoded.source);
  }
}

export function clampCropRect(rect, imageWidth, imageHeight) {
  const width = Math.min(Math.max(1, Math.round(Number(rect.width) || 1)), imageWidth);
  const height = Math.min(Math.max(1, Math.round(Number(rect.height) || 1)), imageHeight);
  return {
    x: Math.min(Math.max(0, Math.round(Number(rect.x) || 0)), imageWidth - width),
    y: Math.min(Math.max(0, Math.round(Number(rect.y) || 0)), imageHeight - height),
    width,
    height,
  };
}

export function fitCropToAspect(rect, aspect, imageWidth, imageHeight) {
  const clamped = clampCropRect(rect, imageWidth, imageHeight);
  if (!aspect || !Number.isFinite(aspect) || aspect <= 0) return clamped;
  let width = clamped.width;
  let height = clamped.height;
  if (width / height > aspect) width = height * aspect;
  else height = width / aspect;
  const scale = Math.min(1, imageWidth / width, imageHeight / height);
  width *= scale;
  height *= scale;
  const centerX = clamped.x + clamped.width / 2;
  const centerY = clamped.y + clamped.height / 2;
  return clampCropRect({
    x: centerX - width / 2,
    y: centerY - height / 2,
    width,
    height,
  }, imageWidth, imageHeight);
}

/** Rotates a crop rectangle clockwise by quarter turns. */
export function rotateCropRect(rect, quarterTurns, imageWidth, imageHeight) {
  let current = clampCropRect(rect, imageWidth, imageHeight);
  let width = imageWidth;
  let height = imageHeight;
  const turns = ((Math.round(quarterTurns) % 4) + 4) % 4;
  for (let index = 0; index < turns; index += 1) {
    current = {
      x: height - (current.y + current.height),
      y: current.x,
      width: current.height,
      height: current.width,
    };
    [width, height] = [height, width];
  }
  return clampCropRect(current, width, height);
}

/** Scaled, rotated preview. The caller owns the returned canvas. */
export function drawCropPreview(source, widthPx, heightPx, rotation = 0, maxSide = 1000) {
  const oriented = orientedSize(widthPx, heightPx, rotation);
  const scale = Math.min(1, maxSide / Math.max(oriented.widthPx, oriented.heightPx));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(oriented.widthPx * scale));
  canvas.height = Math.max(1, Math.round(oriented.heightPx * scale));
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new ImageToolError('canvas');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate((rotation * Math.PI) / 180);
  context.drawImage(
    source,
    -(widthPx * scale) / 2,
    -(heightPx * scale) / 2,
    widthPx * scale,
    heightPx * scale,
  );
  return { canvas, scale };
}

/**
 * Crops a rotated image. x/y/width/height are in the rotated image's pixel
 * space, so the numeric fields match what the user sees in the preview.
 */
export async function cropImageBlob(blob, {
  x,
  y,
  width,
  height,
  rotation = 0,
  format = 'jpeg',
  quality = 0.95,
  allowWebp = false,
} = {}) {
  const mime = mimeForFormat(format);
  if (format === 'webp' && !supportsWebpEncoding()) {
    throw new ImageToolError('webp-unsupported');
  }
  const decoded = await decodeImageBlob(blob, {
    allowWebp: allowWebp || format === 'webp',
  });
  try {
    const oriented = orientedSize(decoded.widthPx, decoded.heightPx, rotation);
    const crop = clampCropRect({ x, y, width, height }, oriented.widthPx, oriented.heightPx);
    if (!crop.width || !crop.height) throw new ImageToolError('crop');
    const canvas = document.createElement('canvas');
    canvas.width = crop.width;
    canvas.height = crop.height;
    const keepsAlpha = format === 'png' || format === 'webp';
    const context = canvas.getContext('2d', { alpha: keepsAlpha });
    if (!context) throw new ImageToolError('canvas');
    if (!keepsAlpha) {
      context.fillStyle = '#fff';
      context.fillRect(0, 0, crop.width, crop.height);
    }
    context.translate(-crop.x, -crop.y);
    context.translate(oriented.widthPx / 2, oriented.heightPx / 2);
    context.rotate((rotation * Math.PI) / 180);
    context.drawImage(
      decoded.source,
      -decoded.widthPx / 2,
      -decoded.heightPx / 2,
      decoded.widthPx,
      decoded.heightPx,
    );
    const outBlob = await canvasToBlob(canvas, mime, quality);
    const bytes = await blobToBytes(outBlob);
    const actualType = typeFromBytes(bytes) || outBlob.type || mime;
    if (actualType !== mime) throw new ImageToolError('encoder-mismatch');
    const finalBlob = outBlob.type === actualType
      ? outBlob
      : new Blob([outBlob], { type: actualType });
    return {
      blob: finalBlob,
      bytes,
      widthPx: crop.width,
      heightPx: crop.height,
      type: actualType,
    };
  } finally {
    closeSource(decoded.source);
  }
}

function typeFromBytes(bytes) {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return '';
}

export function plural(count, one, few, many) {
  const abs = Math.abs(Math.trunc(count));
  const mod10 = abs % 10;
  const mod100 = abs % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
  return many;
}

export function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function nextFrame() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => window.setTimeout(resolve, 0));
  });
}
