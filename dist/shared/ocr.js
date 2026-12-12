import { decodeImageBlob, closeSource, orientedSize, canvasToBlob } from './image-tools.js';

export const OCR_LANGUAGES = Object.freeze(['rus', 'eng', 'rus+eng']);
export const OCR_MAX_PIXELS = 4_000_000;
export const OCR_MAX_SCAN_PAGES = 20;

export async function prepareOcrImage(blob, { rotation = 0, grayscale = false } = {}) {
  const decoded = await decodeImageBlob(blob, { allowWebp: true });
  let canvas;
  try {
    const size = orientedSize(decoded.widthPx, decoded.heightPx, rotation);
    const enlargement = Math.min(2, 1400 / Math.max(size.widthPx, size.heightPx));
    const scale = Math.min(Math.max(1, enlargement), Math.sqrt(OCR_MAX_PIXELS / (size.widthPx * size.heightPx)));
    const width = Math.max(1, Math.round(size.widthPx * scale)), height = Math.max(1, Math.round(size.heightPx * scale));
    canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d', { alpha: false }); if (!ctx) throw new Error('canvas');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2); ctx.rotate(rotation * Math.PI / 180);
    ctx.drawImage(decoded.source, -(rotation % 180 ? height : width) / 2, -(rotation % 180 ? width : height) / 2,
      rotation % 180 ? height : width, rotation % 180 ? width : height);
    if (grayscale) {
      const image = ctx.getImageData(0, 0, width, height);
      for (let index = 0; index < image.data.length; index += 4) {
        const gray = Math.round(image.data[index] * .299 + image.data[index + 1] * .587 + image.data[index + 2] * .114);
        image.data[index] = image.data[index + 1] = image.data[index + 2] = gray;
      }
      ctx.putImageData(image, 0, 0);
    }
    return { blob: await canvasToBlob(canvas, 'image/png'), width, height };
  } finally { closeSource(decoded.source); if (canvas) canvas.width = 0; }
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
