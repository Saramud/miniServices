import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'node_modules/libheif-js');
const out = path.join(root, 'dist/shared/vendor/heif');
const pkg = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'));
if (pkg.version !== '1.23.5' || pkg.license !== 'LGPL-3.0') throw new Error('Expected libheif-js 1.23.5 / LGPL-3.0');
fs.mkdirSync(out, { recursive: true });
const files = [];
for (const [from, to] of [
  ['libheif-wasm/libheif-bundle.mjs', 'libheif-bundle.mjs'], ['LICENSE', 'LICENSE-LGPL-3.0.txt'],
  ['libheif-wasm/LICENSE', 'LICENSE-libheif.txt'], ['README.md', 'UPSTREAM-README.md'],
]) {
  const bytes = fs.readFileSync(path.join(source, from)); fs.writeFileSync(path.join(out, to), bytes);
  files.push({ path: to, bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
}
fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify({ package: 'libheif-js', version: pkg.version, license: pkg.license, files }, null, 2) + '\n');
fs.writeFileSync(path.join(out, 'NOTICE.txt'), `libheif-js 1.23.5 (LGPL-3.0), including libheif and libde265.
Unmodified, separately replaceable ESM + embedded WASM; loaded locally in a worker only when converting HEIC.
No images or decoded content are sent over the network. No CDN is used at runtime.
Sources and build instructions for this exact release:
https://github.com/catdad-experiments/libheif-js/tree/v1.23.5
https://github.com/catdad-experiments/libheif-js/blob/v1.23.5/scripts/install.js
https://www.npmjs.com/package/libheif-js/v/1.23.5
https://github.com/strukturag/libheif
https://github.com/strukturag/libde265
You may replace this library with a modified version. Reverse engineering for debugging such modifications is permitted.
Full package and upstream license texts are included alongside this notice.
Rebuild with: npm ci && npm run vendor:heif
`);
console.log(`HEIF runtime: ${files.reduce((sum, item) => sum + item.bytes, 0)} bytes, ${pkg.version}`);
