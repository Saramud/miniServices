import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { parseMediaProbe, validateMediaOptions, compressionBudget, canKeepOriginal, buildAudioArgs, buildCompressionArgs, buildGifArgs, mediaFilename, MEDIA_LIMITS, estimateGifSize } from '../dist/shared/media-operations.js';
import { isHeifSignature } from '../dist/shared/heif.js';
import { acquireHeavyTask } from '../dist/shared/heavy-task.js';
import { saveInput, loadInput, saveQueue, loadQueue } from '../dist/shared/jobs.js';
import { artifactKindForMime, handoffTargets } from '../dist/shared/tool-registry.js';

const probe = parseMediaProbe([
  'Input #0, mov,mp4,m4a,3gp,3g2,mj2, from source:',
  'Duration: 00:01:02.500, start: 0.000000, bitrate: 1920 kb/s',
  'Stream #0:0: Video: h264 (High), yuv420p(progressive), 1920x1080 [SAR 1:1 DAR 16:9], 30 fps',
  'Stream #0:1: Audio: aac (LC), 48000 Hz, stereo',
  'Stream #0:2: Audio: aac (LC), 48000 Hz, stereo',
]);
test('probe reads actual streams, duration, display dimensions and rotations', () => {
  assert.equal(probe.duration, 62.5); assert.equal(probe.audioTracks, 2);
  assert.equal(probe.width, 1920); assert.equal(probe.height, 1080);
  assert.equal(probe.h264 && probe.aac && probe.yuv420p && probe.mp4, true);
  assert.equal(parseMediaProbe(['Stream #0:0: Video: h264, yuv420p, 1080x1920, 30 fps', 'displaymatrix: rotation of -90.00 degrees']).width, 1920);
  assert.equal(parseMediaProbe(['Invalid data found']).hasVideo, false);
  assert.equal(parseMediaProbe([]).duration, null);
});
test('target budget uses decimal MB, subtracts audio and container reserve and decreases on retries', () => {
  const first = compressionBudget(10_000_000, 60, true);
  assert.ok((first.video + first.audio) * 60 / 8 < 10_000_000);
  const retry = compressionBudget(10_000_000, 60, true, 1, { ...first, bytes: 11_000_000 });
  assert.ok(retry.video < first.video);
  assert.throws(() => compressionBudget(10, 600, true), { code: 'target' });
  assert.throws(() => compressionBudget(10_000_000, 60, false, MEDIA_LIMITS.attempts), { code: 'target' });
});
test('original is retained only when actual codecs, dimensions and requested conditions match', () => {
  const file = { name: 'clip.mp4', size: 1_000_000 };
  const settings = { method: 'limit', targetMB: 1, resolution: '1080' };
  assert.equal(canKeepOriginal(file, probe, settings), true);
  for (const changed of [{ h264: false }, { aac: false }, { width: 3840 }, { yuv420p: false }, { width: 1919 }]) assert.equal(canKeepOriginal(file, { ...probe, ...changed }, settings), false);
  assert.equal(canKeepOriginal(file, probe, { ...settings, targetMB: .99 }), false);
  assert.equal(canKeepOriginal(file, probe, { ...settings, method: 'quality' }), false);
});
test('new commands select real MP3/WAV, bounded bitrate H.264 and palette GIF with looping', () => {
  const mp3 = buildAudioArgs('in.mov', 'out.mp3', { bitrate: 256, format: 'mp3' });
  assert.equal(mp3[mp3.indexOf('-map') + 1], '0:a:0'); assert.ok(mp3.includes('-vn')); assert.ok(mp3.includes('libmp3lame')); assert.ok(mp3.includes('256k'));
  const wav = buildAudioArgs('in.mov', 'out.wav', { format: 'wav' });
  assert.ok(wav.includes('pcm_s16le')); assert.equal(wav.includes('-b:a'), false); assert.ok(wav.includes('wav'));
  const compressed = buildCompressionArgs('in.mov', 'out.mp4', { budget: { video: 500000, audio: 96000 }, resolution: 720 });
  assert.equal(compressed.includes('-crf'), false); assert.ok(compressed.includes('500000')); assert.ok(compressed.includes('libx264')); assert.ok(compressed.includes('yuv420p')); assert.ok(compressed.includes('+faststart'));
  for (const crf of [29, 23, 18]) {
    const args = buildCompressionArgs('in.mp4', 'out.mp4', { budget: { audio: 128000 }, resolution: 1080, quality: true, crf });
    assert.equal(args[args.indexOf('-crf') + 1], String(crf));
    assert.equal(args.includes('-b:v'), false);
  }
  const gif = buildGifArgs('in.mp4', 'out.gif', { start: 1, end: 3, side: 320, fps: 12 });
  assert.ok(gif.includes('-an')); assert.ok(gif.includes('0')); assert.match(gif[gif.indexOf('-filter_complex') + 1], /palettegen.*paletteuse/);
});
test('range and size validators reject invalid or unbounded processing before execution', () => {
  validateMediaOptions('gif', { start: 1, end: 4, side: 480, fps: 12 }, 4);
  for (const range of [{ start: -1, end: 3 }, { start: 1, end: 12 }, { start: 2, end: 1 }, { start: 0, end: 20 }]) assert.throws(() => validateMediaOptions('gif', { side: 480, fps: 12, ...range }, 15));
  assert.throws(() => validateMediaOptions('compress', { targetMB: NaN, resolution: 'auto', method: 'limit' }, 60));
  validateMediaOptions('compress', { targetMB: NaN, resolution: 'auto', method: 'quality' }, 60);
  assert.throws(() => validateMediaOptions('audio', { format: 'mp3', bitrate: 192 }, 601), { code: 'too-long' });
  assert.throws(() => validateMediaOptions('audio', { format: 'mp3', bitrate: 192 }, Infinity), { code: 'duration' });
  assert.equal(mediaFilename('../my:clip.mov', 'audio', 'mp3'), 'my-clip-audio.mp3');
});
test('HEIF signature uses actual HEVC brands and excludes generic AVIF', () => {
  const bytes = fs.readFileSync('tests/fixtures/media/landscape.heic');
  assert.equal(isHeifSignature(bytes.subarray(0, 256)), true);
  assert.equal(isHeifSignature(Buffer.from('not a HEIC image')), false);
  const avif = Buffer.alloc(24); avif.writeUInt32BE(24); avif.write('ftyp', 4); avif.write('avif', 8); avif.write('mif1', 16);
  assert.equal(isHeifSignature(avif), false);
});
test('GIF estimate counts requested frames without upscaling and remains unavailable without dimensions', () => {
  const input = { width: 160, height: 90, start: 0, end: 2, side: 320, fps: 12 };
  const estimate = estimateGifSize(input);
  assert.equal(estimate.frames, 24);
  assert.ok(estimate.low >= 0 && estimate.high > estimate.low);
  assert.deepEqual(estimateGifSize({ ...input, side: 640 }), estimate);
  assert.equal(estimateGifSize({ ...input, width: 0 }), null);
});
test('HEIF dependency is pinned, separately vendored, licensed, and hash checked', () => {
  const manifest = JSON.parse(fs.readFileSync('dist/shared/vendor/heif/manifest.json'));
  assert.equal(manifest.version, '1.23.5'); assert.equal(manifest.license, 'LGPL-3.0');
  for (const entry of manifest.files) {
    const bytes = fs.readFileSync(`dist/shared/vendor/heif/${entry.path}`);
    assert.equal(bytes.length, entry.bytes); assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), entry.sha256);
  }
});
test('heavy-task lease prevents concurrent workers and releases only its own task', () => {
  const release = acquireHeavyTask('first'); assert.throws(() => acquireHeavyTask('second'), { code: 'busy' }); release();
  const other = acquireHeavyTask('second'); release(); assert.throws(() => acquireHeavyTask('third')); other();
});
test('file persistence is opt-in and handoff does not confuse unsupported GIF or HEIC with ordinary images', async () => {
  assert.equal(await saveInput(new Blob(['private']), 'test'), false);
  assert.equal(await saveQueue([{ blob: new Blob(['private']) }], 'test'), false);
  assert.equal(await loadInput('test'), null); assert.equal(await loadQueue('test'), null);
  assert.equal(artifactKindForMime('image/gif'), 'gif'); assert.equal(artifactKindForMime('image/heic'), 'heif');
  assert.deepEqual(handoffTargets('video-to-gif', ['gif']), []);
  assert.deepEqual(handoffTargets('heic-to-jpg', ['heif']).map((tool) => tool.id).sort(), ['image-converter', 'photos-to-pdf']);
});
