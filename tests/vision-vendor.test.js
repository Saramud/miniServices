import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
const root = 'dist/shared/vendor/vision/';
const manifest = JSON.parse(fs.readFileSync(root + 'manifest.json', 'utf8'));
test('local OCR and segmentation assets match their recorded hashes and sizes', () => {
  assert.equal(manifest.sameOriginOnly, true);
  for (const entry of manifest.files) {
    const bytes = fs.readFileSync(root + entry.path);
    assert.equal(bytes.length, entry.bytes, entry.path);
    assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), entry.sha256, entry.path);
  }
  assert.deepEqual(manifest.models.map(({ id, license }) => [id, license]), [['u2netp', 'Apache-2.0'], ['modnet', 'Apache-2.0']]);
  for (const model of manifest.models) assert.match(model.revision, /^[a-f0-9]{40}$/);
});
