/**
 * One heavy PDF operation at a time.
 *
 * PDF.js already owns a parsing worker. Structural edits run in the page
 * thread; this guard stops two large exports (or an export and a preview
 * rebuild) from competing for memory. It is intentionally independent of
 * jobs.js, which tracks a single long-running user job.
 */

let active = null;
let token = 0;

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
}
