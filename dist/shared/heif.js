export const MAX_HEIF_FILES = 20;
export const MAX_HEIF_BYTES = 25 * 1024 ** 2;
export const MAX_HEIF_PIXELS = 40_000_000;
export function isHeifSignature(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 16) return false;
  const ascii = (start) => String.fromCharCode(...bytes.slice(start, start + 4));
  if (ascii(4) !== 'ftyp') return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const boxSize = view.getUint32(0);
  if (boxSize < 16) return false;
  const brands = [ascii(8)];
  for (let offset = 16; offset + 4 <= Math.min(bytes.length, boxSize); offset += 4) brands.push(ascii(offset));
  // Generic mif1 alone also describes AVIF; require an HEVC brand.
  return brands.some((brand) => ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs'].includes(brand));
}
export async function isHeifBlob(blob) { return isHeifSignature(new Uint8Array(await blob.slice(0, 256).arrayBuffer())); }

export function convertHeif(blob, { format = 'jpeg', quality = 0.9, signal, onStage = () => {} } = {}) {
  signal?.throwIfAborted();
  if (typeof Worker !== 'function') throw new Error('heif-browser');
  if (blob.size > MAX_HEIF_BYTES) throw new Error('heif-size');
  if (!['jpeg', 'png', 'webp'].includes(format)) throw new Error('heif-format');
  return new Promise((resolve, reject) => {
    let worker, settled = false;
    const timer = setTimeout(() => finish(new Error('heif-timeout')), 120000);
    const abort = () => finish(signal.reason || new DOMException('cancelled', 'AbortError'));
    function finish(error, result) {
      if (settled) return; settled = true;
      clearTimeout(timer); signal?.removeEventListener('abort', abort); worker?.terminate();
      if (error) reject(error); else resolve(result);
    }
    signal?.addEventListener('abort', abort, { once: true });
    try { worker = new Worker(new URL('./heif-worker.js', import.meta.url), { type: 'module' }); }
    catch (error) { finish(error); return; }
    worker.onmessage = ({ data }) => {
      if (settled) return;
      if (data.stage) onStage(data.stage);
      else if (data.error) finish(new Error(data.error));
      else finish(null, data);
    };
    worker.onerror = () => finish(new Error('heif-decode'));
    worker.postMessage({ blob, format, quality });
  });
}
export function heifErrorMessage(code, en = false) {
  const text = {
    'heif-format': ['Не удалось распознать HEIC/HEIF. Проверьте файл или выберите другое фото в этом формате.', 'This file does not appear to be HEIC/HEIF. Check the file or choose another HEIC/HEIF photo.'],
    'heif-browser': ['Для этого декодера нужны Web Worker и OffscreenCanvas. Попробуйте современный браузер на компьютере.', 'This decoder needs Web Workers and OffscreenCanvas. Try a current desktop browser.'],
    'heif-pixels': ['Изображение превышает 40 Мп или имеет некорректные размеры.', 'The image exceeds 40 MP or has invalid dimensions.'],
    'heif-timeout': ['Декодирование заняло слишком много времени. Выберите меньший файл.', 'Decoding timed out. Choose a smaller file.'],
    'heif-decode': ['Этот вариант HEIF не поддерживается или файл повреждён.', 'This HEIF variant is unsupported, or the file is damaged.'],
    'heif-engine': ['Не удалось загрузить локальный декодер. Проверьте интернет для первой загрузки и повторите.', 'Could not load the local decoder. Check your connection for the first download and retry.'],
    'heif-count': ['Можно добавить не более 20 HEIC/HEIF за один раз.', 'Add no more than 20 HEIC/HEIF files at a time.'],
  };
  return (text[code] || text['heif-decode'])[en ? 1 : 0];
}
