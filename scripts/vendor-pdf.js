#!/usr/bin/env node
/**
 * Copies the pinned PDF runtime into dist/shared/vendor/pdf/.
 *
 * pdf-lib performs structural page operations. PDF.js is used only for local
 * previews and page thumbnails. Both are served from this origin; the browser
 * never downloads them from a CDN. The generated manifest records the exact
 * package versions, sizes and SHA-256 hashes.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, 'dist', 'shared', 'vendor', 'pdf');
const pdfLibDir = path.join(root, 'node_modules', 'pdf-lib');
const pdfjsDir = path.join(root, 'node_modules', 'pdfjs-dist');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

const pdfLibVersion = readJson(path.join(pdfLibDir, 'package.json')).version;
const pdfjsVersion = readJson(path.join(pdfjsDir, 'package.json')).version;

function requireFile(file) {
  if (!fs.existsSync(file)) {
    throw new Error(`Missing ${path.relative(root, file)}. Run npm ci first.`);
  }
  return file;
}

function copy(source, target) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(requireFile(source), target);
}

function copyDirectory(source, target, filter = () => true) {
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) copyDirectory(from, to, filter);
    else if (filter(entry.name)) copy(from, to);
  }
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function walk(directory) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walk(full));
    else files.push(full);
  }
  return files;
}

fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output, { recursive: true });

copy(
  path.join(pdfLibDir, 'dist', 'pdf-lib.esm.min.js'),
  path.join(output, 'pdf-lib.esm.min.js'),
);
copy(
  path.join(pdfLibDir, 'LICENSE.md'),
  path.join(output, 'LICENSE.pdf-lib.md'),
);

copy(
  path.join(pdfjsDir, 'build', 'pdf.min.mjs'),
  path.join(output, 'pdf.min.mjs'),
);
copy(
  path.join(pdfjsDir, 'build', 'pdf.worker.min.mjs'),
  path.join(output, 'pdf.worker.min.mjs'),
);
copy(path.join(pdfjsDir, 'LICENSE'), path.join(output, 'LICENSE.pdfjs.txt'));

copyDirectory(path.join(pdfjsDir, 'cmaps'), path.join(output, 'cmaps'));
copyDirectory(
  path.join(pdfjsDir, 'standard_fonts'),
  path.join(output, 'standard_fonts'),
);
copyDirectory(path.join(pdfjsDir, 'wasm'), path.join(output, 'wasm'));
copyDirectory(path.join(pdfjsDir, 'iccs'), path.join(output, 'iccs'));

const files = walk(output)
  .map((file) => ({
    path: path.relative(output, file).split(path.sep).join('/'),
    bytes: fs.statSync(file).size,
    sha256: sha256(file),
  }))
  .sort((left, right) => left.path.localeCompare(right.path));

const manifest = {
  generatedAt: new Date().toISOString(),
  sameOriginOnly: true,
  packages: {
    'pdf-lib': {
      version: pdfLibVersion,
      license: 'MIT',
      source: 'https://github.com/Hopding/pdf-lib',
      entry: 'pdf-lib.esm.min.js',
    },
    'pdfjs-dist': {
      version: pdfjsVersion,
      license: 'Apache-2.0',
      source: 'https://github.com/mozilla/pdf.js',
      entry: 'pdf.min.mjs',
      worker: 'pdf.worker.min.mjs',
    },
  },
  security: {
    ignoresEncryption: false,
    pdfJavaScript: false,
    externalResources: false,
    previewIsEvalSupported: false,
  },
  files,
};

fs.writeFileSync(
  path.join(output, 'manifest.json'),
  `${JSON.stringify(manifest, null, 2)}\n`,
  'utf8',
);

fs.writeFileSync(
  path.join(output, 'NOTICE.txt'),
  [
    'PDF runtime notices for miniServices',
    '',
    `pdf-lib ${pdfLibVersion} — MIT License`,
    'Copyright (c) 2019 Andrew Dillon',
    'Source: https://github.com/Hopding/pdf-lib',
    'Used for local PDF page copying, reordering, rotation and saving.',
    'It does not edit existing text, remove encryption or execute PDF JavaScript.',
    '',
    `PDF.js ${pdfjsVersion} — Apache License 2.0`,
    'Copyright 2012 Mozilla Foundation',
    'Source: https://github.com/mozilla/pdf.js',
    'Used only for local page previews and thumbnails. It is not a content editor.',
    '',
    'Both runtimes are served from this site origin. No file is uploaded and no',
    'external CDN is used. Full license texts are next to this notice.',
    '',
  ].join('\n'),
  'utf8',
);

fs.writeFileSync(
  path.join(output, 'README.txt'),
  [
    'Reproduce these files with:',
    '  npm ci',
    '  npm run vendor:pdf',
    '',
    'Pinned versions are in package.json and package-lock.json.',
    'The PDF tools load pdf-lib only when a PDF tool is opened, and load PDF.js',
    'only when thumbnails are needed. The worker is a local same-origin file.',
    '',
  ].join('\n'),
  'utf8',
);

console.log(`Vendored PDF runtime ${pdfLibVersion} / PDF.js ${pdfjsVersion}`);
console.log(`Files: ${files.length}. Output: ${path.relative(root, output)}`);
