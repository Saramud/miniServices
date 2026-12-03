import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const VENDOR = path.join('dist', 'shared', 'vendor', 'pdf');
const manifest = JSON.parse(fs.readFileSync(path.join(VENDOR, 'manifest.json'), 'utf8'));
const packageJson = JSON.parse(fs.readFileSync('package.json', 'utf8'));

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

test('PDF runtime versions are pinned and recorded in the manifest', () => {
  assert.equal(packageJson.devDependencies['pdf-lib'], '1.17.1');
  assert.equal(packageJson.devDependencies['pdfjs-dist'], '6.5.438');
  assert.equal(manifest.packages['pdf-lib'].version, '1.17.1');
  assert.equal(manifest.packages['pdfjs-dist'].version, '6.5.438');
  assert.equal(manifest.packages['pdf-lib'].license, 'MIT');
  assert.equal(manifest.packages['pdfjs-dist'].license, 'Apache-2.0');
  assert.equal(manifest.sameOriginOnly, true);
  assert.equal(manifest.security.ignoresEncryption, false);
  assert.equal(manifest.security.pdfJavaScript, false);
  assert.equal(manifest.security.previewIsEvalSupported, false);
});

test('every vendored PDF file matches its manifest hash and size', () => {
  for (const entry of manifest.files) {
    const file = path.join(VENDOR, entry.path);
    assert.ok(fs.existsSync(file), entry.path);
    assert.equal(fs.statSync(file).size, entry.bytes, entry.path);
    assert.equal(sha256(file), entry.sha256, entry.path);
  }
  for (const required of [
    'pdf-lib.esm.min.js',
    'pdf.min.mjs',
    'pdf.worker.min.mjs',
    'LICENSE.pdf-lib.md',
    'LICENSE.pdfjs.txt',
    'NOTICE.txt',
    'README.txt',
    'cmaps/UniJIS-UCS2-H.bcmap',
    'standard_fonts/FoxitSerif.pfb',
  ]) {
    assert.ok(fs.existsSync(path.join(VENDOR, required)), required);
  }
});

test('PDF modules use local runtime, reject encryption and disable eval in preview', () => {
  const tools = fs.readFileSync('dist/shared/pdf-tools.js', 'utf8');
  const preview = fs.readFileSync('dist/shared/pdf-preview.js', 'utf8');
  const vendorScript = fs.readFileSync('scripts/vendor-pdf.js', 'utf8');
  assert.match(tools, /from '\.\/vendor\/pdf\/pdf-lib\.esm\.min\.js'/);
  assert.match(tools, /ignoreEncryption:\s*false/);
  assert.doesNotMatch(tools, /https?:\/\//);
  assert.match(preview, /isEvalSupported:\s*false/);
  assert.match(preview, /pdf\.worker\.min\.mjs/);
  assert.doesNotMatch(preview, /https?:\/\//);
  assert.doesNotMatch(vendorScript, /unpkg|jsdelivr|cdnjs/i);
});

test('PDF pages have the expected form, scripts and language links', () => {
  const pages = [
    ['/obedinit-pdf/', '/en/merge-pdf/', 'mergeBtn', 'obedinit-pdf/app.js'],
    ['/razdelit-pdf/', '/en/split-pdf/', 'splitBtn', 'razdelit-pdf/app.js'],
    ['/stranicy-pdf/', '/en/organize-pdf/', 'exportBtn', 'stranicy-pdf/app.js'],
  ];
  for (const [ru, en, actionId, app] of pages) {
    for (const [route, other, lang] of [[ru, en, 'ru'], [en, ru, 'en']]) {
      const file = path.join('dist', route.replace(/^\/|\/$/g, ''), 'index.html');
      const html = fs.readFileSync(file, 'utf8');
      assert.match(html, new RegExp(`<html lang="${lang}"`), route);
      assert.ok(html.includes(`id="${actionId}"`), route);
      assert.match(html, /accept="application\/pdf,\.pdf"/, route);
      assert.match(html, /id="fileInput"/, route);
      assert.match(html, /id="guide"/, route);
      assert.match(html, /class="file-privacy"/, route);
      assert.ok(html.includes(`hreflang="${lang === 'ru' ? 'en' : 'ru'}"`), route);
      assert.ok(html.includes(other.replace(/^\//, '')), route);
      assert.ok(html.includes(lang === 'ru' ? 'src="./app.js"' : app), route);
      assert.match(html, /shared\/nav\.js/, route);
      assert.doesNotMatch(html, /rel="canonical"/, route);
      assert.doesNotMatch(html, /hreflang="x-default"/, route);
    }
  }
});
