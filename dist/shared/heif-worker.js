import { MAX_HEIF_PIXELS, isHeifBlob } from './heif.js';

self.onmessage = async ({ data: { blob, format, quality } }) => {
  let bitmap;
  try {
    if (!self.OffscreenCanvas) throw new Error('heif-browser');
    if (!await isHeifBlob(blob)) throw new Error('heif-format');
    self.postMessage({ stage: 'decode' });
    let width, height, canvas;
    try {
      bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
      width = bitmap.width; height = bitmap.height;
      if (width * height > MAX_HEIF_PIXELS) throw new Error('heif-pixels');
      canvas = new OffscreenCanvas(width, height);
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
    } catch (error) {
      if (error.message === 'heif-pixels') throw error;
      self.postMessage({ stage: 'engine' });
      let libheif;
      try {
        const { default: createLibheif } = await import('./vendor/heif/libheif-bundle.mjs');
        libheif = await createLibheif();
      } catch { throw new Error('heif-engine'); }
      self.postMessage({ stage: 'decode' });
      const decoder = new libheif.HeifDecoder();
      const images = decoder.decode(new Uint8Array(await blob.arrayBuffer()));
      if (!images?.length) throw new Error('heif-decode');
      const image = images.find((image) => image.is_primary?.()) || images[0];
      width = image.get_width(); height = image.get_height();
      if (!(width > 0 && height > 0) || width * height > MAX_HEIF_PIXELS) throw new Error('heif-pixels');
      const pixels = await new Promise((resolve, reject) => image.display({ data: new Uint8ClampedArray(width * height * 4), width, height },
        (result) => result ? resolve(result) : reject(new Error('heif-decode'))));
      canvas = new OffscreenCanvas(pixels.width, pixels.height);
      canvas.getContext('2d').putImageData(new ImageData(pixels.data, pixels.width, pixels.height), 0, 0);
      // libheif applies container orientation. Do not reapply EXIF rotation.
      for (const decoded of images) decoded.free?.();
    }
    self.postMessage({ stage: 'encode' });
    if (format === 'jpeg') {
      const flat = new OffscreenCanvas(width, height); const ctx = flat.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, width, height); ctx.drawImage(canvas, 0, 0); canvas.width = 0; canvas = flat;
    }
    const result = await canvas.convertToBlob({ type: `image/${format}`, quality });
    canvas.width = 0;
    if (result.type !== `image/${format}` || !result.size) throw new Error('heif-encode');
    self.postMessage({ blob: result, widthPx: width, heightPx: height, type: result.type });
  } catch (error) { self.postMessage({ error: error.message?.startsWith('heif-') ? error.message : 'heif-decode' }); }
  finally { bitmap?.close(); }
};
