import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, 'dist/shared/vendor/searchable-pdf');
fs.mkdirSync(output, { recursive: true });
const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const files = [];
function save(relative, bytes, source, license) {
  fs.writeFileSync(path.join(output, relative), bytes); files.push({ path: relative, bytes: bytes.length, sha256: hash(bytes), source, license });
}
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'node_modules/@pdf-lib/fontkit/package.json'), 'utf8'));
if (pkg.version !== '1.1.1') throw new Error('Expected fontkit 1.1.1');
// The package's ES build has a bare pako import. Wrap its self-contained UMD
// build in a private scope, keeping pako bundled and avoiding window globals.
const bundle = fs.readFileSync(path.join(root, 'node_modules/@pdf-lib/fontkit/dist/fontkit.umd.min.js'), 'utf8');
save('fontkit.es.min.js', Buffer.from(`const scope = {};\n(function () {\n${bundle}\n}).call(scope);\nexport default scope.fontkit;\n`), '@pdf-lib/fontkit@1.1.1/dist/fontkit.umd.min.js (private-scope ESM wrapper)', 'MIT');
save('FONTKIT-package.json', fs.readFileSync(path.join(root, 'node_modules/@pdf-lib/fontkit/package.json')), '@pdf-lib/fontkit@1.1.1/package.json', 'MIT');
const pakoRoot = path.join(root, 'node_modules/pako');
if (JSON.parse(fs.readFileSync(path.join(pakoRoot, 'package.json'), 'utf8')).version !== '1.0.11') throw new Error('Expected bundled pako 1.0.11 license metadata');
save('LICENSE-pako-MIT.txt', fs.readFileSync(path.join(pakoRoot, 'LICENSE')), 'pako@1.0.11/LICENSE', 'MIT');
const zlibNotice = fs.readFileSync(path.join(pakoRoot, 'lib/zlib/inflate.js'), 'utf8').match(/\/\/ \(C\)[\s\S]*?notice may not be removed[^\n]*/)?.[0];
if (!zlibNotice) throw new Error('Pako zlib notice missing');
save('LICENSE-pako-Zlib.txt', Buffer.from(zlibNotice+'\n'), 'pako@1.0.11/lib/zlib/inflate.js (original copyright/license header)', 'Zlib');
const fontkitLicenseUrl = 'https://raw.githubusercontent.com/foliojs/fontkit/1536ead73b6f6504ea7bdc359aff5f4cceb0f86e/LICENSE';
const fontkitLicense = await fetch(fontkitLicenseUrl); if (!fontkitLicense.ok) throw new Error('Fontkit upstream license missing');
const fontkitLicenseBytes = Buffer.from(await fontkitLicense.arrayBuffer());
if (hash(fontkitLicenseBytes) !== 'cf22b8198f0886a8d4626121579114f23141070e1fceab02ab3c1c361e163440') throw new Error('Fontkit license hash');
save('LICENSE-fontkit-upstream.txt', fontkitLicenseBytes, fontkitLicenseUrl, 'MIT');
const revision = 'ffebf8c1ee449e544955a7e813c54f9b73848eac';
for (const [source, target, bytes, sha256] of [
  ['hinted/ttf/NotoSans/NotoSans-Regular.ttf', 'NotoSans-Regular.ttf', 569208, 'b85c38ecea8a7cfb39c24e395a4007474fa5a4fc864f6ee33309eb4948d232d5'],
  ['LICENSE', 'LICENSE-NotoSans-OFL.txt', 4377, '0dab92d0544f7b233403f14b84a663bdbfa746982eda629e7f4f9ffe1b036feb'],
]) {
  const url = `https://raw.githubusercontent.com/notofonts/noto-fonts/${revision}/${source}`;
  const local = path.join(output, target); let data = fs.existsSync(local) ? fs.readFileSync(local) : null;
  if (!data || data.length !== bytes || hash(data) !== sha256) { const response = await fetch(url); if (!response.ok) throw new Error(`Font download: ${response.status}`); data = Buffer.from(await response.arrayBuffer()); }
  if (data.length !== bytes || hash(data) !== sha256) throw new Error('Invalid font hash');
  save(target, data, url, 'OFL-1.1');
}
fs.writeFileSync(path.join(output, 'manifest.json'), JSON.stringify({ sameOriginOnly: true, fontkitVersion: '1.1.1', fontRevision: revision, files }, null, 2)+'\n');
fs.writeFileSync(path.join(output, 'NOTICE.txt'), 'Searchable PDF font embedding\n@pdf-lib/fontkit 1.1.1: MIT, https://github.com/Hopding/fontkit\nFontkit upstream: Copyright Devon Govett, MIT. The npm fork declares MIT in FONTKIT-package.json.\nBundled pako/zlib 1.0.11: MIT AND Zlib, https://github.com/nodeca/pako; copyright/license notices included.\nThe self-contained fontkit UMD bundle is adapted only by a private-scope ESM wrapper.\nNoto Sans: Copyright The Noto Project Authors, SIL Open Font License 1.1.\nPinned source and SHA-256 are in manifest.json; full license texts are included.\nOCR and PDF processing stay on this origin. No user content is uploaded.\nRebuild: npm run vendor:searchable-pdf\n');
console.log(`Searchable PDF assets: ${files.reduce((sum, item) => sum + item.bytes, 0)} bytes`);
