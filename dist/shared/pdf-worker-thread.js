/**
 * Module worker for pdf-lib structural operations.
 * It never touches the DOM; PDF.js previews and canvas rendering stay on the
 * page thread. The worker is terminated when the page is hidden or the user
 * cancels an operation.
 */

import { mergePdfs, organizePdf, splitPdf } from './pdf-tools.js';
import { structuralCompress } from './pdf-compress.js';

function transferables(value, found = new Set()) {
  if (value instanceof Uint8Array) {
    found.add(value.buffer);
  } else if (Array.isArray(value)) {
    for (const item of value) transferables(item, found);
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) transferables(item, found);
  }
  return [...found];
}

self.onmessage = async (event) => {
  const { id, type, payload } = event.data || {};
  try {
    let result;
    if (type === 'merge') {
      result = await mergePdfs(payload.entries, {
        onProgress: (progress) => self.postMessage({ id, progress }),
      });
    } else if (type === 'split') {
      result = await splitPdf(payload.bytes, payload.options);
    } else if (type === 'organize') {
      result = await organizePdf(payload.bytes, payload.plan);
    } else if (type === 'structure') {
      result = await structuralCompress(payload.bytes);
    } else {
      throw new Error('unknown-pdf-task');
    }
    self.postMessage({ id, result }, transferables(result));
  } catch (error) {
    self.postMessage({
      id,
      error: {
        code: error?.code || '',
        name: error?.name || 'Error',
        message: error?.message || 'pdf-worker-failed',
      },
    });
  }
};
