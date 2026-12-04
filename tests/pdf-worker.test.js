import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const worker = fs.readFileSync('dist/shared/pdf-worker.js', 'utf8');
const thread = fs.readFileSync('dist/shared/pdf-worker-thread.js', 'utf8');

test('structural PDF operations run in a module worker and can be terminated', () => {
  assert.match(worker, /new Worker\(new URL\('\.\/pdf-worker-thread\.js', import\.meta\.url\)/);
  assert.match(worker, /type: 'module'/);
  assert.match(worker, /export function terminatePdfWorker/);
  assert.match(worker, /addEventListener\('pagehide', terminatePdfWorker\)/);
  assert.match(worker, /runPdfWorkerTask/);
  assert.match(worker, /pdf-worker-terminated/);
});

test('the PDF worker handles every structural operation type', () => {
  for (const type of ['merge', 'split', 'organize', 'structure']) {
    assert.ok(thread.includes(`type === '${type}'`), type);
  }
  assert.match(thread, /error:\s*\{/);
  assert.match(thread, /postMessage\(\{ id, result \}/);
});
