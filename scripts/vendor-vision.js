import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist/shared/vendor/vision');
const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const files = [];
fs.mkdirSync(out, { recursive: true });
function save(relative, bytes, source, license) {
  const target = path.join(out, relative); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, bytes);
  files.push({ path: relative, bytes: bytes.length, sha256: hash(bytes), source, license });
}
function copy(packageName, version, relative, target, license) {
  const folder = path.join(root, 'node_modules', packageName);
  const pkg = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8'));
  if (pkg.version !== version) throw new Error(`Expected ${packageName} ${version}`);
  save(target, fs.readFileSync(path.join(folder, relative)), `${packageName}@${version}/${relative}`, license);
}
for (const name of ['tesseract.esm.min.js', 'worker.min.js', 'tesseract.min.js.LICENSE.txt', 'worker.min.js.LICENSE.txt']) copy('tesseract.js', '7.0.0', `dist/${name}`, `ocr/${name}`, 'Apache-2.0');
copy('tesseract.js', '7.0.0', 'LICENSE.md', 'ocr/LICENSE-TESSERACT.txt', 'Apache-2.0');
for (const name of fs.readdirSync(path.join(root, 'node_modules/tesseract.js-core')).filter((name) => name.endsWith('.wasm.js'))) copy('tesseract.js-core', '7.0.0', name, `ocr/core/${name}`, 'Apache-2.0');
copy('tesseract.js-core', '7.0.0', 'LICENSE', 'ocr/LICENSE-CORE.txt', 'Apache-2.0');
for (const language of ['eng', 'rus']) {
  copy(`@tesseract.js-data/${language}`, '1.0.0', '4.0.0_best_int/'+language+'.traineddata.gz', `ocr/lang/${language}.traineddata.gz`, 'Apache-2.0 (traineddata); MIT (package)');
  copy(`@tesseract.js-data/${language}`, '1.0.0', 'package.json', `ocr/DATA-${language}-package.json`, 'MIT (npm packaging metadata)');
}
copy('onnxruntime-web', '1.22.0-dev.20250409-89f8206ba4', 'dist/ort.all.min.mjs', 'background/ort.all.min.mjs', 'MIT');
save('background/LICENSE-ORT.txt', fs.readFileSync(path.join(root, 'third_party/whisper/ONNXRUNTIME-LICENSE-MIT.txt')), 'https://github.com/microsoft/onnxruntime', 'MIT');
const models = [
  { id: 'u2netp', repository: 'nfa04/u2netp-onnx', revision: '8e72726f035efc3d1918c96b020d536f2b69ba0c', path: 'u2netp.onnx',
    bytes: 4574861, sha256: '309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8', license: 'Apache-2.0' },
  { id: 'modnet', repository: 'Xenova/modnet', revision: 'fa2fa546052fba4c08921230a26cc69a333fca12', path: 'onnx/model.onnx',
    bytes: 25888640, sha256: '07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9', license: 'Apache-2.0' },
];
for (const model of models) {
  const relative = `background/${model.id}.onnx`; const target = path.join(out, relative);
  const source = `https://huggingface.co/${model.repository}/resolve/${model.revision}/${model.path}`;
  let bytes = fs.existsSync(target) ? fs.readFileSync(target) : null;
  if (!bytes || bytes.length !== model.bytes || hash(bytes) !== model.sha256) {
    const response = await fetch(source); if (!response.ok) throw new Error(`Download failed: ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  if (bytes.length !== model.bytes || hash(bytes) !== model.sha256) throw new Error(`Invalid model hash: ${model.id}`);
  save(relative, bytes, source, model.license);
  const cardUrl = `https://huggingface.co/${model.repository}/resolve/${model.revision}/README.md`;
  const card = await fetch(cardUrl); if (!card.ok) throw new Error('Model card missing');
  save(`background/MODEL-${model.id}.md`, Buffer.from(await card.arrayBuffer()), cardUrl, model.license);
}
const licenseUrl = 'https://huggingface.co/nfa04/u2netp-onnx/resolve/8e72726f035efc3d1918c96b020d536f2b69ba0c/LICENSE';
const license = await fetch(licenseUrl); if (!license.ok) throw new Error('Model license missing');
save('background/LICENSE-MODELS-APACHE-2.0.txt', Buffer.from(await license.arrayBuffer()), licenseUrl, 'Apache-2.0');
fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify({ models, files, sameOriginOnly: true, onnxRuntimeReusedFrom: 'video-v-srt/vendor/whisper/ort-wasm-simd-threaded.jsep.*' }, null, 2)+'\n');
fs.writeFileSync(path.join(out, 'NOTICE.txt'), `miniServices local OCR and background segmentation
Tesseract.js 7.0.0 and Tesseract.js-core 7.0.0: Apache-2.0, https://github.com/naptha/tesseract.js
English/Russian traineddata: Tesseract tessdata (Apache-2.0); npm distribution packages @tesseract.js-data 1.0.0 (MIT).
https://github.com/tesseract-ocr/tessdata_best
U2-Net small, Xuebin Qin et al.: Apache-2.0, https://github.com/xuebinqin/U-2-Net
MODNet portrait matting, Zhanghan Ke et al.: Apache-2.0, https://github.com/ZHKKKe/MODNet
Exact ONNX conversions and revisions are recorded in manifest.json; model cards and full license texts are included.
ONNX Runtime Web 1.22.0-dev.20250409-89f8206ba4: MIT, https://github.com/microsoft/onnxruntime
The existing same-origin ONNX WASM runtime from the speech tool is reused. No CDN or remote inference is used.
Code and weights load only after a user action. User images, PDF pages and text are never uploaded or persisted automatically.
Rebuild: npm ci && npm run vendor:vision
`);
console.log(`Vision assets: ${files.reduce((sum, file) => sum + file.bytes, 0)} bytes`);
