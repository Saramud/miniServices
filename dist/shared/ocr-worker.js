let session;
self.onmessage = async ({ data: { blob, language } }) => {
  try {
    if (!session) {
      const { default: { createWorker } } = await import('./vendor/vision/ocr/tesseract.esm.min.js');
      session = await createWorker(language, 1, {
        workerPath: new URL('./vendor/vision/ocr/worker.min.js', import.meta.url).href,
        corePath: new URL('./vendor/vision/ocr/core/', import.meta.url).href,
        langPath: new URL('./vendor/vision/ocr/lang/', import.meta.url).href,
        workerBlobURL: false, gzip: true, cacheMethod: 'none',
        logger: (progress) => self.postMessage({ progress: { status: progress.status, progress: progress.progress } }),
        errorHandler: () => {},
      });
      await session.setParameters({ tessedit_pageseg_mode: '3', preserve_interword_spaces: '1' });
    }
    const { data } = await session.recognize(blob, {}, { text: true });
    self.postMessage({ result: { text: data.text || '' } });
  } catch { self.postMessage({ error: 'ocr-engine' }); }
};
