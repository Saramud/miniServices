#!/usr/bin/env node
/**
 * Prepares the same-origin Whisper runtime used by /video-v-srt/.
 *
 * The site is static, so the browser must load the Transformers.js bundle,
 * ONNX Runtime WASM and the quantized Whisper base model from this repository.
 * This command copies the pinned npm runtime and downloads the pinned public
 * model files during preparation only. The running page never contacts a CDN
 * or Hugging Face.
 *
 * Usage:
 *   npm ci
 *   npm run vendor:stt
 *
 * The generated files are committed under
 * dist/video-v-srt/vendor/whisper/ so local preview, tests and a staged release
 * all contain the exact same assets.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'dist', 'video-v-srt', 'vendor', 'whisper');
const TRANSFORMERS_DIR = path.join(
  ROOT,
  'node_modules',
  '@huggingface',
  'transformers',
);
const RUNTIME_DIR = path.join(TRANSFORMERS_DIR, 'dist');
const LICENSE_SOURCE_DIR = path.join(ROOT, 'third_party', 'whisper');

export const EXPECTED_PACKAGES = Object.freeze({
  '@huggingface/transformers': '3.7.5',
  'onnxruntime-web': '1.22.0-dev.20250409-89f8206ba4',
});

export const MODEL = Object.freeze({
  id: 'onnx-community/whisper-base',
  revision: '27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c',
  license: 'MIT',
  source: 'https://huggingface.co/onnx-community/whisper-base',
});

/** SHA-256 values make the downloaded model reproducible and auditable. */
export const MODEL_FILES = Object.freeze([
  Object.freeze({
    path: 'config.json',
    bytes: 2243,
    sha256: 'f4d0608f7d918166da7edb3e188de5ef1bfe70d9802e785d271fd88111e9cf4b',
  }),
  Object.freeze({
    path: 'generation_config.json',
    bytes: 3832,
    sha256: '61070cf8de25b1e9256e8e102ded49d8d24a8369ed36ef84fdf21549e68125a0',
  }),
  Object.freeze({
    path: 'preprocessor_config.json',
    bytes: 339,
    sha256: 'a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d',
  }),
  Object.freeze({
    path: 'tokenizer.json',
    bytes: 2480466,
    sha256: '27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566',
  }),
  Object.freeze({
    path: 'tokenizer_config.json',
    bytes: 282682,
    sha256: '2e036e4dbacfdeb7242c7d4ec4149f4a16e86026048f94d1637e3a8ee9c6a573',
  }),
  Object.freeze({
    path: 'vocab.json',
    bytes: 1036584,
    sha256: '50d6a919f0a0601d56a04eb583c780d18553aa388254ba3158eb6a00f13e2c1a',
  }),
  Object.freeze({
    path: 'merges.txt',
    bytes: 493869,
    sha256: '2df2990a395e35e8dfbc7511e08c12d56018d8d04691e0133e5d63b21e154dc6',
  }),
  Object.freeze({
    path: 'onnx/encoder_model_quantized.onnx',
    bytes: 23201314,
    sha256: '5862993336bf33acd23736071aae2b32261d3b1b2f37780194460d4ef974dd46',
  }),
  Object.freeze({
    path: 'onnx/decoder_model_merged_quantized.onnx',
    bytes: 53693315,
    sha256: 'fa3ef9902734ce5ae6f9ef2bdb2ba9a6c4b5785b09f4f420ce036573dc9d090b',
  }),
]);

export const RUNTIME_FILES = Object.freeze([
  Object.freeze({
    source: 'transformers.min.js',
    path: 'transformers.min.js',
    bytes: 873307,
    sha256: '770f4cfc9857958f8db9c783b406b1c7f3beb3ce0c9b72776ca1e973dae9e145',
  }),
  Object.freeze({
    source: 'ort-wasm-simd-threaded.jsep.wasm',
    path: 'ort-wasm-simd-threaded.jsep.wasm',
    bytes: 21596019,
    sha256: 'c46655e8a94afc45338d4cb2b840475f88e5012d524509916e505079c00bfa39',
  }),
  Object.freeze({
    source: 'ort-wasm-simd-threaded.jsep.mjs',
    path: 'ort-wasm-simd-threaded.jsep.mjs',
    bytes: 44484,
    sha256: '08fb86ec433c78bfb032c5d84a68b8e8e5a8d81268fa39e24314179a5767a5b9',
  }),
]);

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function verifyPackages() {
  const verified = {};
  for (const [name, expectedVersion] of Object.entries(EXPECTED_PACKAGES)) {
    const packageFile = path.join(
      ROOT,
      'node_modules',
      ...name.split('/'),
      'package.json',
    );
    if (!fs.existsSync(packageFile)) {
      throw new Error(
        `Не найден ${name}. Сначала выполните npm install (версия ${expectedVersion}).`,
      );
    }
    const pkg = readJson(packageFile);
    if (pkg.version !== expectedVersion) {
      throw new Error(
        `${name}: ожидается ${expectedVersion}, установлено ${pkg.version}. Исправьте package.json и выполните npm install.`,
      );
    }
    verified[name] = {
      version: pkg.version,
      license: pkg.license || 'не указана',
    };
  }
  return verified;
}

function copyRuntimeFile(entry, files) {
  const source = path.join(RUNTIME_DIR, entry.source);
  if (!fs.existsSync(source)) {
    throw new Error(`В @huggingface/transformers не найден dist/${entry.source}.`);
  }
  const bytes = fs.readFileSync(source);
  if (bytes.length !== entry.bytes || sha256(bytes) !== entry.sha256) {
    throw new Error(
      `dist/${entry.source} не совпадает с закреплённым файлом. Проверьте версию пакета.`,
    );
  }
  const target = path.join(OUT_DIR, entry.path);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
  files.push({
    path: entry.path,
    kind: 'runtime',
    bytes: bytes.length,
    sha256: entry.sha256,
  });
}

function copyLicense(source, targetName, files) {
  if (!fs.existsSync(source)) {
    throw new Error(`Не найден файл лицензии: ${source}.`);
  }
  const bytes = fs.readFileSync(source);
  const target = path.join(OUT_DIR, targetName);
  fs.writeFileSync(target, bytes);
  files.push({
    path: targetName,
    kind: 'license',
    bytes: bytes.length,
    sha256: sha256(bytes),
  });
}

async function downloadModelFile(entry, files) {
  const target = path.join(OUT_DIR, 'models', MODEL.id, entry.path);
  fs.mkdirSync(path.dirname(target), { recursive: true });

  if (fs.existsSync(target)) {
    const existing = fs.readFileSync(target);
    if (
      existing.length === entry.bytes &&
      sha256(existing) === entry.sha256
    ) {
      console.log(`  = ${entry.path} (уже совпадает)`);
      files.push({
        path: path.posix.join('models', MODEL.id, entry.path),
        kind: 'model',
        bytes: existing.length,
        sha256: entry.sha256,
      });
      return;
    }
    fs.rmSync(target, { force: true });
  }

  const url =
    `${MODEL.source}/resolve/${MODEL.revision}/${entry.path}` +
    '?download=true';
  console.log(`  ↓ ${entry.path} (${entry.bytes} байт)`);
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok) {
    throw new Error(
      `Не удалось скачать ${entry.path}: HTTP ${response.status}. Проверьте сеть и повторите npm run vendor:stt.`,
    );
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length !== entry.bytes) {
    throw new Error(
      `${entry.path}: ожидается ${entry.bytes} байт, получено ${bytes.length}.`,
    );
  }
  const digest = sha256(bytes);
  if (digest !== entry.sha256) {
    throw new Error(
      `${entry.path}: SHA-256 не совпадает. Модель на HF изменилась или загрузка повреждена.`,
    );
  }
  const partial = `${target}.part`;
  fs.writeFileSync(partial, bytes);
  fs.renameSync(partial, target);
  files.push({
    path: path.posix.join('models', MODEL.id, entry.path),
    kind: 'model',
    bytes: bytes.length,
    sha256: digest,
  });
}

function noticeText(packages) {
  return `miniServices video-to-SRT — bundled local speech runtime

This folder contains the same-origin runtime used by /video-v-srt/ and
/en/video-to-srt/. app.js and worker.js load it lazily only after the user
presses “Transcribe”. Nothing here contacts a CDN or Hugging Face at runtime.

1. @huggingface/transformers ${packages['@huggingface/transformers'].version}
   License: Apache-2.0
   Source: https://github.com/huggingface/transformers.js
   Bundled file: transformers.min.js (self-contained bundle)

2. ONNX Runtime Web ${packages['onnxruntime-web'].version}
   License: MIT
   Source: https://github.com/microsoft/onnxruntime
   Bundled files: ort-wasm-simd-threaded.jsep.wasm and .mjs
   The worker sets numThreads = 1, so SharedArrayBuffer, cross-origin
   isolation and COOP/COEP response headers are not required.

3. Whisper base (multilingual) ONNX weights
   Model: ${MODEL.id}
   Revision: ${MODEL.revision}
   License: MIT (OpenAI Whisper)
   Source: ${MODEL.source}
   Files: config.json, generation_config.json, preprocessor_config.json,
   tokenizer.json, tokenizer_config.json, vocab.json, merges.txt,
   onnx/encoder_model_quantized.onnx,
   onnx/decoder_model_merged_quantized.onnx
   The files are the model repository's q8/quantized ONNX exports. They are
   downloaded once during preparation from a public Hugging Face repository;
   no credentials and no runtime download are involved.

4. FFmpeg.wasm
   The audio step reuses the already vendored, pinned runtime at
   ../konvertirovat-video/vendor/: @ffmpeg/ffmpeg 0.12.15 (MIT) and
   @ffmpeg/core 0.12.10 (GPL-2.0-or-later, single-threaded build).
   See ../konvertirovat-video/vendor/NOTICE.txt for the complete notice.

Full license texts:
  LICENSE-APACHE-2.0.txt          Apache License 2.0 for Transformers.js
  LICENSE-MIT-ONNXRUNTIME.txt     MIT for ONNX Runtime
  LICENSE-MIT-OPENAI-WHISPER.txt  MIT for OpenAI Whisper and its weights

Exact versions, sizes and SHA-256 hashes are in manifest.json.
Reproduce this folder with:

  npm ci
  npm run vendor:stt

Generated by scripts/vendor-stt.js. Do not edit these files by hand.
`;
}

function readmeText(packages, files) {
  const list = files
    .map((file) => `  ${file.path}  ${file.bytes} bytes  ${file.sha256}`)
    .join('\n');
  return `miniServices video-to-SRT — vendored Whisper runtime

Why this folder exists
  The site is static and served without a bundler. The browser must fetch the
  Transformers.js ESM bundle, ONNX Runtime WASM and the Whisper model from the
  same origin. These files are committed here so preview, tests and release
  all use exactly the same bytes. The page does not download them at build
  time either: preparation is an explicit command.

Versions
  @huggingface/transformers ${packages['@huggingface/transformers'].version} (Apache-2.0)
  onnxruntime-web ${packages['onnxruntime-web'].version} (MIT)
  ${MODEL.id} @ ${MODEL.revision} (MIT)
  FFmpeg.wasm is reused from ../konvertirovat-video/vendor/.

Runtime behaviour
  app.js dynamically imports the pinned FFmpeg runtime for mono 16 kHz WAV
  extraction. worker.js dynamically imports transformers.min.js, sets
  env.allowRemoteModels = false and env.allowLocalModels = true, points
  localModelPath at ./models/, and points onnxruntime-web wasmPaths at this
  folder. numThreads is forced to 1, so no cross-origin isolation or special
  hosting headers are needed. Whisper returns its own segment timestamps;
  the page never interpolates them.

Model download during preparation
  The model is public and needs no token. The script uses this pinned
  revision and verifies every file:
    ${MODEL.source}/resolve/${MODEL.revision}/<file>

Reproduce
  npm ci
  npm run vendor:stt

  Existing files with matching SHA-256 are kept, so an offline re-run can
  verify an already prepared folder. Any missing or mismatched file is
  downloaded again and verified.

Files
${list}

Sources
  https://github.com/huggingface/transformers.js
  https://github.com/microsoft/onnxruntime
  ${MODEL.source}
  https://github.com/ffmpegwasm/ffmpeg.wasm

Generated by scripts/vendor-stt.js. Do not edit these files by hand.
`;
}

export async function vendorStt() {
  const packages = verifyPackages();

  for (const file of ['LICENSE', 'dist/transformers.min.js']) {
    if (!fs.existsSync(path.join(TRANSFORMERS_DIR, file))) {
      throw new Error(`Не найден @huggingface/transformers/${file}.`);
    }
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  // Rebuild managed runtime and notices, but keep the downloaded model folder.
  // Matching model files can therefore be verified offline on a re-run.
  for (const entry of fs.readdirSync(OUT_DIR)) {
    if (entry === 'models') continue;
    fs.rmSync(path.join(OUT_DIR, entry), { recursive: true, force: true });
  }
  // Prune a previous model version so stale weights never ship beside the
  // pinned one (for example, whisper-tiny after moving to whisper-base).
  const modelsDir = path.join(OUT_DIR, 'models', 'onnx-community');
  if (fs.existsSync(modelsDir)) {
    for (const entry of fs.readdirSync(modelsDir)) {
      if (entry !== MODEL.id.split('/')[1]) fs.rmSync(path.join(modelsDir, entry), { recursive: true, force: true });
    }
  }

  const files = [];
  for (const entry of RUNTIME_FILES) copyRuntimeFile(entry, files);

  copyLicense(
    path.join(TRANSFORMERS_DIR, 'LICENSE'),
    'LICENSE-APACHE-2.0.txt',
    files,
  );
  copyLicense(
    path.join(LICENSE_SOURCE_DIR, 'ONNXRUNTIME-LICENSE-MIT.txt'),
    'LICENSE-MIT-ONNXRUNTIME.txt',
    files,
  );
  copyLicense(
    path.join(LICENSE_SOURCE_DIR, 'WHISPER-LICENSE-MIT.txt'),
    'LICENSE-MIT-OPENAI-WHISPER.txt',
    files,
  );

  console.log('Model files:');
  for (const entry of MODEL_FILES) {
    await downloadModelFile(entry, files);
  }

  const manifest = {
    generatedBy: 'scripts/vendor-stt.js',
    note: 'Generated file. Run npm run vendor:stt instead of editing by hand.',
    packages,
    model: MODEL,
    runtime: {
      sameOriginOnly: true,
      lazyLoad: true,
      onnxNumThreads: 1,
      crossOriginIsolationRequired: false,
    },
    licenses: {
      'LICENSE-APACHE-2.0.txt': 'Apache-2.0 for @huggingface/transformers',
      'LICENSE-MIT-ONNXRUNTIME.txt': 'MIT for ONNX Runtime',
      'LICENSE-MIT-OPENAI-WHISPER.txt': 'MIT for OpenAI Whisper and its weights',
    },
    files,
  };

  fs.writeFileSync(
    path.join(OUT_DIR, 'manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8',
  );
  fs.writeFileSync(
    path.join(OUT_DIR, 'NOTICE.txt'),
    noticeText(packages),
    'utf8',
  );
  fs.writeFileSync(
    path.join(OUT_DIR, 'README.txt'),
    readmeText(packages, files),
    'utf8',
  );

  return { directory: OUT_DIR, packages, model: MODEL, files };
}

async function main() {
  try {
    const result = await vendorStt();
    const bytes = result.files.reduce((sum, file) => sum + file.bytes, 0);
    console.log(`Vendor runtime prepared: ${result.directory}`);
    console.log(
      `Packages: @huggingface/transformers ${result.packages['@huggingface/transformers'].version}, ` +
        `onnxruntime-web ${result.packages['onnxruntime-web'].version}`,
    );
    console.log(`Model: ${result.model.id} @ ${result.model.revision}`);
    console.log(`Files: ${result.files.length}; bytes: ${bytes}`);
  } catch (error) {
    console.error(`Ошибка: ${error.message}`);
    process.exitCode = 1;
  }
}

const direct =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (direct) main();
