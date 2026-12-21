import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  MAX_INPUT_BYTES,
  SCALE_FILTER,
  buildVideoArgs,
  classifyFfmpegFailure,
  fileExtension,
  formatDuration,
  isSupportedVideoName,
  outputFileName,
  validateVideoFile,
} from '../dist/konvertirovat-video/convert.js';

const VENDOR = path.join('dist', 'konvertirovat-video', 'vendor');

test('video limits: one file, supported containers, 200 MiB', () => {
  assert.equal(MAX_INPUT_BYTES, 200 * 1024 * 1024);
  for (const name of ['clip.mp4', 'clip.MOV', 'a.webm', 'a.mkv', 'a.avi']) {
    assert.equal(isSupportedVideoName(name), true, name);
    assert.equal(validateVideoFile({ name, size: 1024 }), null, name);
  }
  assert.equal(fileExtension('CLIP.MoV'), 'mov');
  assert.equal(validateVideoFile({ name: 'clip.m4v', size: 10 }), 'format');
  assert.equal(validateVideoFile({ name: 'clip.mp4', size: 0 }), 'empty');
  assert.equal(
    validateVideoFile({ name: 'clip.mp4', size: MAX_INPUT_BYTES }),
    null,
  );
  assert.equal(
    validateVideoFile({ name: 'clip.mp4', size: MAX_INPUT_BYTES + 1 }),
    'size',
  );
  assert.equal(
    validateVideoFile(
      { name: 'clip.mp4', size: 500 * 1024 * 1024 },
      { maxBytes: 512 * 1024 * 1024 },
    ),
    null,
  );
});

test('duration formatting is short and unambiguous', () => {
  assert.equal(formatDuration(0), '0:00');
  assert.equal(formatDuration(7.4), '0:07');
  assert.equal(formatDuration(65), '1:05');
  assert.equal(formatDuration(3661), '1:01:01');
  assert.equal(formatDuration(Number.NaN), '—');
  assert.equal(formatDuration(-1), '—');
});

test('output filename is safe, localized-neutral and clearly H.264', () => {
  assert.equal(outputFileName('My clip.mov'), 'My-clip-h264.mp4');
  assert.equal(outputFileName('Мой клип.MP4'), 'Мой-клип-h264.mp4');
  assert.equal(outputFileName('a/b:c?.mkv'), 'a-b-c-h264.mp4');
  assert.equal(outputFileName('clip'), 'clip-h264.mp4');
  assert.equal(outputFileName('   '), 'video-h264.mp4');
  assert.equal(outputFileName('x'.repeat(200) + '.mp4').length <= 79, true);
});

test('conversion command always produces H.264/yuv420p MP4 and optional AAC', () => {
  const args = buildVideoArgs('input-1.mov', 'output-1.mp4');
  const valueOf = (flag) => {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : null;
  };

  assert.equal(args.at(-1), 'output-1.mp4');
  assert.equal(valueOf('-map'), '0:v:0');
  assert.ok(args.includes('0:a:0?'), 'audio must be optional');
  assert.equal(valueOf('-c:v'), 'libx264');
  assert.equal(valueOf('-pix_fmt'), 'yuv420p');
  assert.equal(valueOf('-c:a'), 'aac');
  assert.equal(valueOf('-movflags'), '+faststart');
  assert.equal(valueOf('-vf'), SCALE_FILTER);
  assert.equal(args.includes('-an'), false);
  assert.equal(args.includes('-shortest'), false);
  assert.match(SCALE_FILTER, /min\(iw,1920\)/);
  assert.match(SCALE_FILTER, /min\(ih,1080\)/);
  assert.match(SCALE_FILTER, /force_original_aspect_ratio=decrease/);
  assert.match(SCALE_FILTER, /force_divisible_by=2/);
});

test('FFmpeg log tail maps to clear error categories', () => {
  assert.equal(classifyFfmpegFailure(['Output file does not contain any stream']), 'no-video');
  assert.equal(classifyFfmpegFailure(['Invalid data found when processing input']), 'decode');
  assert.equal(classifyFfmpegFailure(['Cannot allocate memory']), 'memory');
  assert.equal(classifyFfmpegFailure(['Unknown encoder: x']), 'ffmpeg');
  assert.equal(classifyFfmpegFailure([]), 'ffmpeg');
});

test('the pinned runtime is actually vendored with matching hashes', () => {
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  const manifest = JSON.parse(
    fs.readFileSync(path.join(VENDOR, 'manifest.json'), 'utf8'),
  );

  assert.equal(pkg.devDependencies['@ffmpeg/ffmpeg'], '0.12.15');
  assert.equal(pkg.devDependencies['@ffmpeg/core'], '0.12.10');
  assert.equal(manifest.packages['@ffmpeg/ffmpeg'].version, '0.12.15');
  assert.equal(manifest.packages['@ffmpeg/core'].version, '0.12.10');
  assert.equal(manifest.packages['@ffmpeg/ffmpeg'].license, 'MIT');
  assert.equal(
    manifest.packages['@ffmpeg/core'].license,
    'GPL-2.0-or-later',
  );

  const paths = new Set();
  for (const file of manifest.files) {
    const target = path.join(VENDOR, file.path);
    assert.ok(fs.existsSync(target), file.path);
    const bytes = fs.readFileSync(target);
    assert.equal(bytes.length, file.bytes, file.path);
    assert.equal(
      crypto.createHash('sha256').update(bytes).digest('hex'),
      file.sha256,
      file.path,
    );
    paths.add(file.path);
  }

  assert.ok(paths.has('ffmpeg/index.js'));
  assert.ok(paths.has('ffmpeg/classes.js'));
  assert.ok(paths.has('ffmpeg/worker.js'));
  assert.ok(paths.has('ffmpeg/const.js'));
  assert.ok(paths.has('core/ffmpeg-core.js'));
  assert.ok(paths.has('core/ffmpeg-core.wasm'));
  assert.ok(paths.has('LICENSE-MIT.txt'));
  assert.ok(paths.has('COPYING.GPL-2.0.txt'));

  const wasm = fs.statSync(path.join(VENDOR, 'core', 'ffmpeg-core.wasm'));
  assert.ok(wasm.size > 30_000_000, 'the real WASM core must be present');
  assert.ok(
    fs.statSync(path.join(VENDOR, 'core', 'ffmpeg-core.js')).size > 100_000,
  );
});

test('notices name both dependencies, licenses and source links', () => {
  const notice = fs.readFileSync(path.join(VENDOR, 'NOTICE.txt'), 'utf8');
  const readme = fs.readFileSync(path.join(VENDOR, 'README.txt'), 'utf8');
  const mit = fs.readFileSync(path.join(VENDOR, 'LICENSE-MIT.txt'), 'utf8');
  const gpl = fs.readFileSync(
    path.join(VENDOR, 'COPYING.GPL-2.0.txt'),
    'utf8',
  );

  assert.match(notice, /@ffmpeg\/ffmpeg 0\.12\.15/);
  assert.match(notice, /@ffmpeg\/core 0\.12\.10/);
  assert.match(notice, /MIT/);
  assert.match(notice, /GPL-2\.0-or-later/);
  assert.match(notice, /github\.com\/ffmpegwasm\/ffmpeg\.wasm/);
  assert.match(notice, /ffmpeg\.org/);
  assert.match(readme, /npm run vendor:video/);
  assert.match(readme, /same origin/);
  assert.match(mit, /MIT License/);
  assert.match(gpl, /GNU GENERAL PUBLIC LICENSE/);
  assert.match(gpl, /Version 2, June 1991/);
});

test('the browser loads JS, worker, core and WASM same-origin and lazily', () => {
  const app = fs.readFileSync(
    path.join('dist', 'shared', 'ffmpeg-engine.js'),
    'utf8',
  );
  assert.match(app, /vendor\/ffmpeg\/index\.js/);
  assert.match(app, /vendor\/core\/ffmpeg-core\.js/);
  assert.match(app, /vendor\/core\/ffmpeg-core\.wasm/);
  assert.match(app, /await import\(FFMPEG_MODULE_URL\)/);
  assert.doesNotMatch(app, /unpkg\.com|cdn\.jsdelivr|cdnjs/);

  const worker = fs.readFileSync(
    path.join(VENDOR, 'ffmpeg', 'worker.js'),
    'utf8',
  );
  assert.match(worker, /import\("\.\/const\.js"\)|from "\.\/const\.js"/);
});

test('RU and EN video pages are reciprocal and reuse the shared implementation', () => {
  const ru = fs.readFileSync(
    path.join('dist', 'konvertirovat-video', 'index.html'),
    'utf8',
  );
  const en = fs.readFileSync(
    path.join('dist', 'en', 'video-converter', 'index.html'),
    'utf8',
  );

  assert.match(ru, /<html lang="ru"/);
  assert.match(en, /<html lang="en"/);
  assert.match(ru, /href="\.\.\/en\/video-converter\/"/);
  assert.match(en, /href="\.\.\/\.\.\/konvertirovat-video\/"/);
  assert.match(ru, /src="\.\/app\.js"/);
  assert.match(en, /src="\.\.\/\.\.\/konvertirovat-video\/app\.js"/);
  assert.match(ru, /vendor\/NOTICE\.txt/);
  assert.match(en, /vendor\/NOTICE\.txt/);
  assert.equal((ru.match(/<h1\b/g) || []).length, 1);
  assert.equal((en.match(/<h1\b/g) || []).length, 1);
});
