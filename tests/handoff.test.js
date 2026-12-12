import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ARTIFACT_BUDGET,
  artifactCount,
  artifactToFile,
  clearArtifacts,
  createArtifact,
  getArtifact,
  invalidateArtifacts,
  releaseArtifact,
  retainArtifact,
} from '../dist/shared/artifacts.js';
import {
  handoffTargets,
  normalizePath,
  routeFor,
  toolById,
  toolByPath,
} from '../dist/shared/tool-registry.js';
import {
  cancelTransfer,
  pendingTransfer,
  stageTransfer,
} from '../dist/shared/handoff.js';

function blob(text = 'x', type = 'image/jpeg') {
  return new Blob([text], { type });
}

test('artifacts keep Blob references and disappear after the last release', () => {
  clearArtifacts();
  const record = createArtifact({
    kind: 'image',
    blob: blob('photo'),
    filename: 'фото.jpg',
    sourceTool: 'compress',
  });
  assert.equal(getArtifact(record.id), record);
  assert.equal(record.size, 5);
  assert.equal(artifactToFile(record).name, 'фото.jpg');

  retainArtifact(record.id);
  assert.equal(releaseArtifact(record.id), false);
  assert.equal(getArtifact(record.id)?.refs, 1);
  assert.equal(releaseArtifact(record.id), true);
  assert.equal(getArtifact(record.id), null);
  assert.equal(artifactCount(), 0);
});

test('invalidating an edited step drops only its derived records', () => {
  clearArtifacts();
  const first = createArtifact({ kind: 'image', blob: blob(), filename: 'a.jpg' });
  const second = createArtifact({ kind: 'image', blob: blob(), filename: 'b.jpg', parentIds: [first.id] });
  invalidateArtifacts((record) => record.parentIds.includes(first.id));
  assert.equal(getArtifact(first.id), first);
  assert.equal(getArtifact(second.id), null);
  clearArtifacts();
});

test('the registry stays bounded during repeated handoffs', () => {
  clearArtifacts();
  for (let index = 0; index < ARTIFACT_BUDGET + 25; index += 1) {
    createArtifact({ kind: 'image', blob: blob(String(index)), filename: `${index}.jpg` });
  }
  assert.ok(artifactCount() <= ARTIFACT_BUDGET);
  clearArtifacts();
});

test('routes and handoff targets are read from the real tool table', () => {
  assert.equal(normalizePath('/en/photos-to-pdf'), '/en/photos-to-pdf/');
  assert.equal(toolByPath('/szhat-foto/')?.id, 'compress');
  assert.equal(toolByPath('/en/batch-image-compressor/')?.id, 'compress');
  assert.equal(toolByPath('/missing/'), null);
  assert.equal(routeFor(toolById('compress'), 'en'), '/en/batch-image-compressor/');

  const targets = handoffTargets('compress', ['image']);
  assert.deepEqual(
    targets.map((tool) => tool.id).sort(),
    ['crop-image', 'document-scanner', 'id-photo', 'image-converter', 'image-to-text', 'photos-to-pdf', 'print', 'remove-background', 'remove-exif', 'resize-image'],
  );
  assert.deepEqual(
    handoffTargets('compress', ['pdf']).map((tool) => tool.id).sort(),
    ['compress-pdf', 'merge-pdf', 'organize-pdf', 'pdf-to-image', 'pdf-to-text', 'sign-pdf', 'split-pdf', 'summarize-pdf', 'translate-pdf'],
  );
  assert.deepEqual(
    handoffTargets('organize-pdf', ['pdf']).map((tool) => tool.id).sort(),
    ['compress-pdf', 'merge-pdf', 'pdf-to-image', 'pdf-to-text', 'sign-pdf', 'split-pdf', 'summarize-pdf', 'translate-pdf'],
  );
  assert.deepEqual(handoffTargets('video-to-srt', ['text']).map((tool) => tool.id), ['translate-subtitles', 'subtitles']);
});

test('a staged transfer can be consumed once and releases its records on cancel', () => {
  clearArtifacts();
  stageTransfer(new URL('https://example.test/foto-v-pdf/'), [
    { blob: blob('one'), filename: 'one.jpg', kind: 'image' },
    { blob: blob('two'), filename: 'two.jpg', kind: 'image' },
  ], { sourceTool: 'compress' });

  const pending = pendingTransfer();
  assert.equal(pending.path, '/foto-v-pdf/');
  assert.equal(pending.artifacts.length, 2);
  assert.equal(pending.artifacts[0].sourceTool, 'compress');
  assert.equal(pending.artifacts[0].kind, 'image');
  assert.equal(artifactCount(), 2);

  cancelTransfer();
  assert.equal(pendingTransfer(), null);
  assert.equal(artifactCount(), 0);
});

test('an empty result never creates a pending transfer', () => {
  clearArtifacts();
  assert.equal(stageTransfer(new URL('https://example.test/foto-v-pdf/'), []), null);
  assert.equal(pendingTransfer(), null);
  assert.equal(artifactCount(), 0);
});
