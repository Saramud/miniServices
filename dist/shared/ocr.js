import { decodeImageBlob, closeSource, orientedSize, canvasToBlob } from './image-tools.js';

export const OCR_LANGUAGES = Object.freeze(['rus', 'eng', 'rus+eng']);
export const OCR_MAX_PIXELS = 4_000_000;
export const OCR_MAX_SCAN_PAGES = 20;
export const OCR_DESKEW_MAX_ANGLE = 15;
export const OCR_DESKEW_MIN_ANGLE = 0.6;

function otsuThreshold(histogram, total) {
  let sum = 0;
  for (let i = 0; i < 256; i += 1) sum += i * histogram[i];
  let sumBackground = 0, background = 0, best = 0, threshold = 127;
  for (let i = 0; i < 256; i += 1) {
    background += histogram[i];
    if (!background) continue;
    const foreground = total - background;
    if (!foreground) break;
    sumBackground += i * histogram[i];
    const meanBackground = sumBackground / background;
    const meanForeground = (sum - sumBackground) / foreground;
    const between = background * foreground * (meanBackground - meanForeground) ** 2;
    if (between > best) { best = between; threshold = i; }
  }
  return threshold;
}

function toGray(pixels, width, height) {
  const count = width * height;
  if (!pixels || count < 64) return null;
  const rgba = pixels.length >= count * 4;
  if (pixels.length < count * (rgba ? 4 : 1)) return null;
  const gray = new Uint8Array(count);
  const histogram = new Uint32Array(256);
  let min = 255, max = 0;
  for (let index = 0; index < count; index += 1) {
    const offset = rgba ? index * 4 : index;
    const value = rgba
      ? Math.round(pixels[offset] * .299 + pixels[offset + 1] * .587 + pixels[offset + 2] * .114)
      : pixels[offset];
    gray[index] = value;
    histogram[value] += 1;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  if (max - min < 10) return null;
  return { gray, histogram, min, max };
}

function scoreProjection(points, width, height, degrees) {
  const radians = degrees * Math.PI / 180;
  const sin = Math.sin(radians), cos = Math.cos(radians);
  const span = Math.ceil(height * Math.abs(cos) + width * Math.abs(sin)) + 8;
  const offset = Math.floor(width * Math.abs(sin)) + 4;
  const bins = new Uint32Array(span);
  for (let index = 0; index < points.xs.length; index += 1) {
    const y = Math.round(points.ys[index] * cos - points.xs[index] * sin) + offset;
    if (y >= 0 && y < span) bins[y] += 1;
  }
  let score = 0;
  for (let index = 0; index < span; index += 1) score += bins[index] * bins[index];
  return score;
}

/**
 * Estimate the clockwise text-line skew (degrees) that should be removed.
 * Works on RGBA or grayscale pixels and uses projection-profile sharpness.
 * Returns 0 for blank, low-contrast or already straight images.
 */
export function estimateSkewAngle(pixels, width, height, { maxAngle = OCR_DESKEW_MAX_ANGLE, minAngle = OCR_DESKEW_MIN_ANGLE } = {}) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 8 || height < 8) return 0;
  const gray = toGray(pixels, width, height);
  if (!gray) return 0;
  const threshold = otsuThreshold(gray.histogram, width * height);
  let dark = 0;
  for (let index = 0; index < gray.gray.length; index += 1) if (gray.gray[index] <= threshold) dark += 1;
  if (!dark || dark > width * height * 0.85) return 0;
  const inkIsDark = dark <= width * height * 0.6;
  const inkCount = inkIsDark ? dark : width * height - dark;
  if (inkCount < 60) return 0;
  const stride = Math.max(1, Math.ceil(Math.sqrt(inkCount / 80_000)));
  const xs = [], ys = [];
  for (let y = 0; y < height; y += stride) {
    for (let x = 0; x < width; x += stride) {
      const value = gray.gray[y * width + x];
      if (inkIsDark ? value <= threshold : value > threshold) { xs.push(x); ys.push(y); }
    }
  }
  if (xs.length < 60) return 0;
  const points = { xs: Float32Array.from(xs), ys: Float32Array.from(ys) };
  const limit = Math.max(1, Math.min(30, Number(maxAngle) || OCR_DESKEW_MAX_ANGLE));
  const coarseStep = 1;
  let bestAngle = 0, bestScore = -1;
  for (let angle = -limit; angle <= limit + 1e-9; angle += coarseStep) {
    const score = scoreProjection(points, width, height, angle);
    if (score > bestScore) { bestScore = score; bestAngle = angle; }
  }
  const zeroScore = scoreProjection(points, width, height, 0);
  let refinedAngle = bestAngle, refinedScore = bestScore;
  for (let offset = -coarseStep; offset <= coarseStep + 1e-9; offset += 0.25) {
    const angle = bestAngle + offset;
    if (Math.abs(angle) > limit) continue;
    const score = scoreProjection(points, width, height, angle);
    if (score > refinedScore) { refinedScore = score; refinedAngle = angle; }
  }
  if (Math.abs(refinedAngle) < Math.max(0, Number(minAngle) || 0)) return 0;
  // Do not rotate just for a negligible gain over the original orientation.
  if (refinedScore < zeroScore * 1.02) return 0;
  return Math.round(refinedAngle * 10) / 10;
}

export async function prepareOcrImage(blob, { rotation = 0, grayscale = false, deskew = true } = {}) {
  const decoded = await decodeImageBlob(blob, { allowWebp: true });
  let base, analysis, final;
  try {
    const size = orientedSize(decoded.widthPx, decoded.heightPx, rotation);
    const enlargement = Math.min(2, 1400 / Math.max(size.widthPx, size.heightPx));
    const scale = Math.min(Math.max(1, enlargement), Math.sqrt(OCR_MAX_PIXELS / (size.widthPx * size.heightPx)));
    const width = Math.max(1, Math.round(size.widthPx * scale)), height = Math.max(1, Math.round(size.heightPx * scale));
    base = document.createElement('canvas'); base.width = width; base.height = height;
    const ctx = base.getContext('2d', { alpha: false }); if (!ctx) throw new Error('canvas');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2); ctx.rotate(rotation * Math.PI / 180);
    ctx.drawImage(decoded.source, -(rotation % 180 ? height : width) / 2, -(rotation % 180 ? width : height) / 2,
      rotation % 180 ? height : width, rotation % 180 ? width : height);

    let skewAngle = 0;
    if (deskew) {
      const factor = Math.min(1, 720 / Math.max(width, height));
      const aw = Math.max(8, Math.round(width * factor)), ah = Math.max(8, Math.round(height * factor));
      analysis = document.createElement('canvas'); analysis.width = aw; analysis.height = ah;
      const actx = analysis.getContext('2d', { willReadFrequently: true }); if (!actx) throw new Error('canvas');
      actx.fillStyle = '#fff'; actx.fillRect(0, 0, aw, ah);
      actx.drawImage(base, 0, 0, aw, ah);
      skewAngle = estimateSkewAngle(actx.getImageData(0, 0, aw, ah).data, aw, ah);
    }

    let target = base;
    if (Math.abs(skewAngle) >= OCR_DESKEW_MIN_ANGLE) {
      const radians = skewAngle * Math.PI / 180;
      const boundsWidth = Math.abs(width * Math.cos(radians)) + Math.abs(height * Math.sin(radians));
      const boundsHeight = Math.abs(width * Math.sin(radians)) + Math.abs(height * Math.cos(radians));
      const fit = Math.min(1, Math.sqrt(OCR_MAX_PIXELS / (boundsWidth * boundsHeight)));
      final = document.createElement('canvas');
      final.width = Math.max(1, Math.round(boundsWidth * fit)); final.height = Math.max(1, Math.round(boundsHeight * fit));
      const fctx = final.getContext('2d', { alpha: false }); if (!fctx) throw new Error('canvas');
      fctx.fillStyle = '#fff'; fctx.fillRect(0, 0, final.width, final.height);
      fctx.translate(final.width / 2, final.height / 2);
      fctx.rotate(-radians);
      fctx.scale(fit, fit);
      fctx.drawImage(base, -width / 2, -height / 2, width, height);
      target = final;
    }
    if (grayscale) {
      const image = target.getContext('2d').getImageData(0, 0, target.width, target.height);
      for (let index = 0; index < image.data.length; index += 4) {
        const value = Math.round(image.data[index] * .299 + image.data[index + 1] * .587 + image.data[index + 2] * .114);
        image.data[index] = image.data[index + 1] = image.data[index + 2] = value;
      }
      target.getContext('2d').putImageData(image, 0, 0);
    }
    const output = await canvasToBlob(target, 'image/png');
    return { blob: output, width: target.width, height: target.height, skewAngle };
  } finally {
    closeSource(decoded.source);
    if (base) base.width = 0;
    if (analysis) analysis.width = 0;
    if (final) final.width = 0;
  }
}

export class OCRSession {
  constructor({ language = 'rus+eng', signal, onProgress = () => {} } = {}) {
    signal?.throwIfAborted();
    if (!OCR_LANGUAGES.includes(language)) throw new Error('ocr-language');
    if (typeof Worker !== 'function') throw new Error('ocr-browser');
    this.signal = signal; this.language = language; this.onProgress = onProgress; this.pending = null;
    this.worker = new Worker(new URL('./ocr-worker.js', import.meta.url), { type: 'module' });
    this.stop = () => this.dispose(signal?.reason || new DOMException('cancelled', 'AbortError'));
    signal?.addEventListener('abort', this.stop, { once: true });
    this.worker.onmessage = ({ data }) => {
      if (data.progress) { if (!signal?.aborted) this.onProgress(data.progress); return; }
      const pending = this.pending; if (!pending) return; this.pending = null; clearTimeout(this.timer);
      if (data.error) pending.reject(new Error(data.error)); else pending.resolve(data.result);
    };
    this.worker.onerror = () => this.dispose(new Error('ocr-engine'));
  }
  recognize(blob, { includeWords = false } = {}) {
    this.signal?.throwIfAborted();
    if (!this.worker || this.pending) return Promise.reject(new Error('ocr-busy'));
    return new Promise((resolve, reject) => {
      this.pending = { resolve, reject };
      this.timer = setTimeout(() => this.dispose(new Error('ocr-timeout')), 180000);
      this.worker.postMessage({ blob, language: this.language, includeWords });
    });
  }
  dispose(error = new DOMException('cancelled', 'AbortError')) {
    this.signal?.removeEventListener('abort', this.stop); clearTimeout(this.timer);
    this.worker?.terminate(); this.worker = null;
    this.pending?.reject(error); this.pending = null;
  }
}

export function textErrorRate(reference, actual, words = false) {
  const normalize = (text) => String(text).replace(/\r/g, '').trim();
  const left = words ? normalize(reference).split(/\s+/).filter(Boolean) : [...normalize(reference)];
  const right = words ? normalize(actual).split(/\s+/).filter(Boolean) : [...normalize(actual)];
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= right.length; j += 1) row[j] = Math.min(row[j - 1] + 1, previous[j] + 1, previous[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1));
    previous = row;
  }
  return left.length ? previous[right.length] / left.length : (right.length ? 1 : 0);
}
