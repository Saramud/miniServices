/**
 * One heavy PDF operation at a time.
 *
 * Structural pdf-lib edits (merge, split, organize, structural compression) run
 * in a module Web Worker. PDF.js previews and raster scan compression use the
 * page thread because they need canvas; the same guard stops two large exports
 * from competing for memory. Worker termination is explicit on page hide and
 * on cancel. jobs.js separately tracks a single long-running user job.
 */

let active = null;
let token = 0;
let worker = null;
let sequence = 0;
const pending = new Map();

export class PdfBusyError extends Error {
  constructor() {
    super('pdf-busy');
    this.name = 'PdfBusyError';
    this.code = 'pdf-busy';
  }
}

export function pdfOperationActive() {
  return active;
}

export function currentPdfToken() {
  return token;
}

export function isCurrentPdfToken(value) {
  return value === token;
}

function ensureWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./pdf-worker-thread.js', import.meta.url), {
    type: 'module',
    name: 'miniServicesPdf',
  });
  worker.addEventListener('message', (event) => {
    const { id, result, error, progress } = event.data || {};
    const task = pending.get(id);
    if (!task) return;
    if (progress) {
      task.onProgress?.(progress);
      return;
    }
    pending.delete(id);
    if (error) {
      const failure = new Error(error.message || 'pdf-worker-failed');
      failure.name = error.name || 'Error';
      failure.code = error.code || '';
      task.reject(failure);
    } else {
      task.resolve(result);
    }
  });
  worker.addEventListener('error', () => {
    failAll(new Error('pdf-worker-crashed'));
  });
  return worker;
}

function failAll(error) {
  for (const task of pending.values()) task.reject(error);
  pending.clear();
  if (worker) {
    worker.terminate();
    worker = null;
  }
}

/**
 * @param {'merge'|'split'|'organize'|'structure'} type
 * @param {object} payload Arrays and plain options only.
 */
export function runPdfWorkerTask(type, payload, { onProgress } = {}) {
  return new Promise((resolve, reject) => {
    let instance;
    try {
      instance = ensureWorker();
    } catch (error) {
      reject(error);
      return;
    }
    const id = ++sequence;
    pending.set(id, { resolve, reject, onProgress });
    try {
      instance.postMessage({ id, type, payload });
    } catch (error) {
      pending.delete(id);
      reject(error);
    }
  });
}

export function terminatePdfWorker() {
  failAll(new Error('pdf-worker-terminated'));
}

export async function runPdfOperation(label, task) {
  if (active) throw new PdfBusyError();
  active = label;
  const runToken = ++token;
  try {
    return await task({ token: runToken, stale: () => runToken !== token });
  } finally {
    if (token === runToken) active = null;
  }
}

/** Editing an input invalidates queued output work, but never the source file. */
export function cancelPdfOperations() {
  token += 1;
  active = null;
  terminatePdfWorker();
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', terminatePdfWorker);
}
