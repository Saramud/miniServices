import { rectifyPixels } from './scanner-geometry.js';
self.onmessage = ({ data }) => {
  try { const result = rectifyPixels(data.pixels, data.width, data.height, data.corners, data.options); self.postMessage({ result }, [result.pixels.buffer]); }
  catch (error) { self.postMessage({ error: error.message === 'corners' ? 'corners' : 'scan' }); }
};
