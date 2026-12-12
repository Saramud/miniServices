import { decodeImageBlob, closeSource, canvasToBlob } from './image-tools.js';
export const BACKGROUND_MAX_SIDE = 2000;
export async function removeBackground(blob, { mode = 'u2netp', signal, onStage = () => {} } = {}) {
  if (!['u2netp', 'modnet'].includes(mode)) throw new Error('settings');
  signal?.throwIfAborted();
  const decoded = await decodeImageBlob(blob, { allowWebp: true });
  const source = document.createElement('canvas'), small = document.createElement('canvas'), mask = document.createElement('canvas');
  let worker;
  try {
    const scale = Math.min(1, BACKGROUND_MAX_SIDE / Math.max(decoded.widthPx, decoded.heightPx));
    source.width = Math.max(1, Math.round(decoded.widthPx * scale)); source.height = Math.max(1, Math.round(decoded.heightPx * scale));
    const ctx = source.getContext('2d'); ctx.drawImage(decoded.source, 0, 0, source.width, source.height);
    const side = mode === 'modnet' ? 512 : 320;
    small.width = small.height = side;
    const smallCtx = small.getContext('2d'); smallCtx.fillStyle = '#fff'; smallCtx.fillRect(0, 0, side, side); smallCtx.drawImage(source, 0, 0, side, side);
    const pixels = smallCtx.getImageData(0, 0, side, side).data;
    signal?.throwIfAborted();
    worker = new Worker(new URL('./background-worker.js', import.meta.url), { type: 'module' });
    const result = await new Promise((resolve, reject) => {
      const finish = (error, value) => { clearTimeout(timer); signal?.removeEventListener('abort', abort); error ? reject(error) : resolve(value); };
      const abort = () => { worker.terminate(); finish(signal.reason); };
      const timer = setTimeout(() => { worker.terminate(); finish(new Error('background-timeout')); }, 180000);
      signal?.addEventListener('abort', abort, { once: true });
      worker.onmessage = ({ data }) => { if (data.stage) onStage(data.stage); else finish(data.error ? new Error(data.error) : null, data.result); };
      worker.onerror = () => finish(new Error('background-engine'));
      if (signal?.aborted) { abort(); return; }
      worker.postMessage({ pixels, mode, side }, [pixels.buffer]);
    });
    signal?.throwIfAborted();
    mask.width = result.width; mask.height = result.height;
    const maskCtx = mask.getContext('2d'), maskImage = maskCtx.createImageData(mask.width, mask.height);
    for (let i = 0; i < result.alpha.length; i++) { maskImage.data[i * 4 + 3] = result.alpha[i]; }
    maskCtx.putImageData(maskImage, 0, 0);
    ctx.globalCompositeOperation = 'destination-in'; ctx.drawImage(mask, 0, 0, source.width, source.height); ctx.globalCompositeOperation = 'source-over';
    const output = await canvasToBlob(source, 'image/png'); signal?.throwIfAborted();
    return { blob: output, width: source.width, height: source.height, reduced: scale < 1 };
  } finally { worker?.terminate(); closeSource(decoded.source); source.width = small.width = mask.width = 0; }
}

export async function compositeBackground(blob, { format = 'png', color = null } = {}) {
  const decoded = await decodeImageBlob(blob, { allowWebp: true }); const canvas = document.createElement('canvas');
  try {
    canvas.width = decoded.widthPx; canvas.height = decoded.heightPx; const ctx = canvas.getContext('2d');
    if (color) { ctx.fillStyle = color; ctx.fillRect(0, 0, canvas.width, canvas.height); }
    ctx.drawImage(decoded.source, 0, 0);
    const type = format === 'webp' ? 'image/webp' : 'image/png';
    const result = await canvasToBlob(canvas, type, .95); if (result.type !== type) throw new Error('webp'); return result;
  } finally { closeSource(decoded.source); canvas.width = 0; }
}
