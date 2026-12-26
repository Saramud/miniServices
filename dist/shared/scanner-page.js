import { isActiveView } from './nav-guard.js';
import { initLanguage } from './lang.js';
import { bindFilePicker, setToolState } from './tool-ui.js';
import { registerDestination, bindOutputAction } from './handoff.js';
import { registerResultAction } from './files-action.js';
import { acquireHeavyTask } from './heavy-task.js';
import { decodeImageBlob, closeSource, drawCropPreview, canvasToBlob, triggerDownload, nextFrame, formatFileSize } from './image-tools.js';
import { buildPhotoPdf } from './photo-pdf.js';
import { OCRSession } from './ocr.js';
import { fullPageCorners, validateCorners, rotateCorners, rectifyPixels, SCAN_MAX_PIXELS, SCAN_MAX_PAGES, SCAN_QUEUE_BYTES } from './scanner-geometry.js';

if (isActiveView(import.meta.url)) {
  const body = document.body, en = document.documentElement.lang === 'en', t = (ru, english) => en ? english : ru;
  const $ = (id) => body.querySelector(`#${id}`), canvas = $('scanCanvas'), ctx = canvas.getContext('2d');
  const iconBase = body.querySelector('use')?.getAttribute('href')?.split('#')[0] || '../catalog-icons.svg';
  let pages = [], selected = 0, serial = 0, controller, lease, result, resultURL, preview, pointer, importing = false, drawToken = 0;
  let rectSource = null, rectPage = null, rectFrame = 0;
  let resultName;
  const report = (message) => { $('processStatus').textContent = message; };
  function showFileErrors(messages) {
    const list = $('fileErrors');
    list.replaceChildren(...messages.map((message) => {
      const item = document.createElement('li');
      item.textContent = message;
      return item;
    }));
    list.hidden = !messages.length;
  }
  function clearResult() { result = null; if (resultURL) URL.revokeObjectURL(resultURL); resultURL = null; $('resultImage').removeAttribute('src'); $('resultBody').hidden = true; }
  // A page row only needs a 96x120 preview. Drawing it now avoids decoding ten
  // full-size photos again just to paint tiny thumbnails.
  function makeThumbnail(source, width, height) {
    const thumb = document.createElement('canvas');
    const targetWidth = 96, targetHeight = 120;
    const scale = Math.max(targetWidth / width, targetHeight / height);
    const sourceWidth = targetWidth / scale, sourceHeight = targetHeight / scale;
    thumb.width = targetWidth; thumb.height = targetHeight;
    thumb.getContext('2d').drawImage(
      source,
      (width - sourceWidth) / 2, (height - sourceHeight) / 2, sourceWidth, sourceHeight,
      0, 0, targetWidth, targetHeight,
    );
    return thumb.toDataURL('image/jpeg', 0.78);
  }
  const previewHint = () => t('Проверьте углы, чтобы увидеть результат.', 'Adjust the corners to see the result.');
  function clearLivePreview() {
    cancelAnimationFrame(rectFrame); rectFrame = 0;
    rectSource = null; rectPage = null;
    const target = $('scanPreview'), note = $('previewEmpty');
    target.width = 0; target.height = 0; target.hidden = true;
    note.hidden = false; note.textContent = previewHint();
  }
  // A 420 px copy is enough for an honest live preview and keeps the
  // perspective pass cheap enough to follow a dragging corner.
  function buildLivePreviewSource(entry) {
    rectSource = null; rectPage = entry;
    if (!preview) return;
    const source = preview.canvas;
    const scale = Math.min(1, 420 / Math.max(source.width, source.height));
    const small = document.createElement('canvas');
    small.width = Math.max(1, Math.round(source.width * scale));
    small.height = Math.max(1, Math.round(source.height * scale));
    const context = small.getContext('2d', { willReadFrequently: true });
    context.fillStyle = '#fff'; context.fillRect(0, 0, small.width, small.height);
    context.drawImage(source, 0, 0, small.width, small.height);
    rectSource = { pixels: context.getImageData(0, 0, small.width, small.height).data, width: small.width, height: small.height };
  }
  function scheduleLivePreview() {
    cancelAnimationFrame(rectFrame);
    rectFrame = requestAnimationFrame(() => {
      rectFrame = 0;
      const page = pages[selected], target = $('scanPreview'), note = $('previewEmpty');
      if (!page || page !== rectPage || !rectSource) return;
      try {
        const output = rectifyPixels(rectSource.pixels, rectSource.width, rectSource.height, page.corners, { mode: page.mode, threshold: page.threshold });
        target.width = output.width; target.height = output.height;
        target.getContext('2d').putImageData(new ImageData(output.pixels, output.width, output.height), 0, 0);
        target.hidden = false; note.hidden = true;
      } catch {
        target.hidden = true; note.hidden = false;
        note.textContent = t('Углы пока не образуют лист. Проверьте порядок точек.', 'The corners do not form a page yet. Check their order.');
      }
    });
  }
  function invalidate() { serial++; controller?.abort(); controller = null; clearResult(); render(); }
  function render(failed = false) {
    showSelected(pages.length > 0);
    const busy = Boolean(controller || lease || importing);
    setToolState($('dropzone'), { hasFile: pages.length > 0, processing: Boolean(controller || importing), success: Boolean(result), error: failed || (!pages.length && !$('fileErrors').hidden) });
    $('startBtn').disabled = !pages.length || busy; $('startBtn').hidden = Boolean(controller); $('cancelBtn').hidden = !controller;
    $('processProgress').hidden = !controller; $('resultEmpty').hidden = Boolean(result); $('resultBody').hidden = !result;
    $('startBtn').classList.toggle('button--primary', !result); $('startBtn').classList.toggle('button--ghost', Boolean(result));
    $('fileStatus').textContent = pages.length ? t(`${pages.length} из ${SCAN_MAX_PAGES} страниц · ${formatFileSize(pages.reduce((s, p) => s + p.file.size, 0), 'ru')}`, `${pages.length} of ${SCAN_MAX_PAGES} pages · ${formatFileSize(pages.reduce((s, p) => s + p.file.size, 0), 'en')}`) : '';
    const mode = pages[selected]?.mode || 'color';
    $('scanThresholdField').hidden = mode !== 'bw';
    const modeLabels = { color: t('Цветной', 'Color'), gray: t('Серый', 'Grayscale'), bw: t('Ч/Б', 'B&W') };
    $('scannerActionSummary').textContent = pages.length ? t(`${pages.length} стр. · ${modeLabels[mode]}`, `${pages.length} ${pages.length === 1 ? 'page' : 'pages'} · ${modeLabels[mode]}`) : '';
    $('stagePageLabel').textContent = pages[selected] ? t(`Страница ${selected + 1} из ${pages.length} · ${pages[selected].file.name}`, `Page ${selected + 1} of ${pages.length} · ${pages[selected].file.name}`) : '';
    $('prevPage').disabled = busy || selected <= 0;
    $('nextPage').disabled = busy || selected >= pages.length - 1;
    for (const control of body.querySelectorAll('[data-scan-setting]')) control.disabled = busy;
    $('fileInput').disabled = busy; $('cameraInput').disabled = busy;
    $('scanPages').replaceChildren();
    pages.forEach((entry, index) => {
      const row = document.createElement('li');
      row.className = 'scan-page-row';
      row.classList.toggle('is-selected', index === selected);
      const choose = document.createElement('button');
      choose.type = 'button';
      choose.className = 'scan-page-select';
      choose.disabled = busy;
      choose.setAttribute('aria-pressed', String(index === selected));
      const thumb = document.createElement('img');
      thumb.className = 'scan-page-thumb';
      thumb.src = entry.thumb;
      thumb.alt = '';
      const name = document.createElement('span');
      name.className = 'scan-page-name';
      name.textContent = `${index + 1}. ${entry.file.name}`;
      choose.append(thumb, name);
      choose.onclick = () => { selected = index; syncFields(); render(); void draw(); };
      row.append(choose);
      const actions = document.createElement('div');
      actions.className = 'scan-page-actions';
      for (const [action, delta, icon, label] of [
        ['up', -1, 'icon-arrow-up', t('Выше', 'Up')],
        ['down', 1, 'icon-arrow-down', t('Ниже', 'Down')],
        ['remove', 0, 'icon-trash', t('Удалить', 'Remove')],
      ]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'scan-page-action';
        button.dataset.action = action;
        button.dataset.tip = label;
        button.setAttribute('aria-label', `${label}: ${entry.file.name}`);
        button.disabled = busy || (delta && (index + delta < 0 || index + delta >= pages.length));
        button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><use href="${iconBase}#${icon}"></use></svg>`;
        button.onclick = () => {
          invalidate();
          if (delta) {
            const other = index + delta;
            [pages[index], pages[other]] = [pages[other], pages[index]];
            selected = other;
          } else {
            pages.splice(index, 1);
            selected = Math.min(selected, pages.length - 1);
          }
          syncFields(); render(); void draw();
        };
        actions.append(button);
      }
      row.append(actions);
      $('scanPages').append(row);
    });
  }
  function syncFields() {
    const page = pages[selected]; if (!page) return;
    page.corners.forEach((p, index) => { $(`corner${index}X`).value = (p.x * 100).toFixed(2); $(`corner${index}Y`).value = (p.y * 100).toFixed(2); });
    $('scanMode').value = page.mode; $('scanThreshold').value = page.threshold;
  }
  function drawOverlay() {
    if (!preview || !pages[selected]) return;
    canvas.width = preview.canvas.width; canvas.height = preview.canvas.height; ctx.drawImage(preview.canvas, 0, 0);
    const points = pages[selected].corners; ctx.strokeStyle = '#2451cc'; ctx.fillStyle = '#2451cc'; ctx.lineWidth = 3;
    ctx.beginPath(); points.forEach((p, i) => { if (!i) ctx.moveTo(p.x * canvas.width, p.y * canvas.height); else ctx.lineTo(p.x * canvas.width, p.y * canvas.height); }); ctx.closePath(); ctx.stroke();
    points.forEach((p, index) => { const x = Math.max(13, Math.min(canvas.width - 13, p.x * canvas.width)), y = Math.max(13, Math.min(canvas.height - 13, p.y * canvas.height)); ctx.beginPath(); ctx.arc(x, y, 13, 0, 2 * Math.PI); ctx.fill(); ctx.fillStyle = '#fff'; ctx.font = 'bold 15px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(index + 1), x, y); ctx.fillStyle = '#2451cc'; });
  }
  async function draw() {
    const generation = ++drawToken, entry = pages[selected];
    if (preview) preview.canvas.width = 0; preview = null; canvas.width = 0;
    if (!entry) { clearLivePreview(); return; }
    if (rectPage && rectPage !== entry) clearLivePreview();
    let decoded;
    try { decoded = await decodeImageBlob(entry.file, { allowWebp: true }); if (generation !== drawToken) return; preview = drawCropPreview(decoded.source, decoded.widthPx, decoded.heightPx, entry.rotation, 1000); drawOverlay(); buildLivePreviewSource(entry); scheduleLivePreview(); }
    catch { if (generation === drawToken) { clearLivePreview(); report(t('Не удалось открыть фото.', 'Could not open the image.')); } }
    finally { closeSource(decoded?.source); }
  }
  async function addFiles(files, replace = false) {
    if (controller || lease || importing) return;
    invalidate(); const token = serial; importing = true; showFileErrors([]); render(); const errors = [];
    if (replace) { pages = []; selected = 0; }
    const firstNew = pages.length;
    try {
      for (const file of files) {
        if (token !== serial) return;
        if (pages.length >= SCAN_MAX_PAGES || pages.reduce((s, p) => s + p.file.size, 0) + file.size > SCAN_QUEUE_BYTES) { errors.push(t('Лимит: 10 страниц и 100 МиБ суммарно.', 'Limit: 10 pages and 100 MiB total.')); break; }
        let decoded;
        try {
          if (!file.size || file.size > 25 * 1024 ** 2) throw new Error('size');
          decoded = await decodeImageBlob(file, { allowWebp: true }); if (token !== serial) return;
          const thumb = makeThumbnail(decoded.source, decoded.widthPx, decoded.heightPx);
          pages.push({ file, corners: fullPageCorners(), rotation: 0, mode: 'color', threshold: 160, thumb });
        } catch { errors.push(`${file.name}: ${t('нужен JPEG/PNG/WebP до 25 МиБ и 40 Мп', 'choose JPEG/PNG/WebP up to 25 MiB and 40 MP')}`); }
        finally { closeSource(decoded?.source); }
      }
      // Show the first page from this batch right away, so the sheet a visitor
      // just picked is already open for corner editing.
      if (pages.length > firstNew) selected = firstNew;
      if (token !== serial) return;
      showFileErrors(errors);
      report(pages.length ? t('Укажите четыре угла листа. Порядок: по часовой стрелке, начиная с верхнего левого.', 'Set the four page corners clockwise, starting with the top-left corner.') : '');
      syncFields(); await draw();
    } finally { importing = false; render(); }
  }
  async function processPage(page, signal) {
    let decoded, source, outputCanvas, worker;
    try {
      validateCorners(page.corners); decoded = await decodeImageBlob(page.file, { allowWebp: true }); signal.throwIfAborted();
      const maxSide = Math.sqrt(SCAN_MAX_PIXELS * Math.max(decoded.widthPx, decoded.heightPx) / Math.min(decoded.widthPx, decoded.heightPx));
      source = drawCropPreview(decoded.source, decoded.widthPx, decoded.heightPx, page.rotation, maxSide).canvas;
      const pixels = source.getContext('2d').getImageData(0, 0, source.width, source.height).data;
      worker = new Worker(new URL('./scanner-worker.js', import.meta.url), { type: 'module' });
      const processed = await new Promise((resolve, reject) => {
        const done = (error, value) => { clearTimeout(timer); signal.removeEventListener('abort', stop); error ? reject(error) : resolve(value); };
        const stop = () => { worker.terminate(); done(signal.reason); };
        const timer = setTimeout(() => { worker.terminate(); done(new Error('timeout')); }, 90000);
        signal.addEventListener('abort', stop, { once: true });
        worker.onmessage = ({ data }) => done(data.error ? new Error(data.error) : null, data.result); worker.onerror = () => done(new Error('scan'));
        if (signal.aborted) { stop(); return; }
        worker.postMessage({ pixels, width: source.width, height: source.height, corners: page.corners, options: { mode: page.mode, threshold: page.threshold } }, [pixels.buffer]);
      });
      signal.throwIfAborted(); outputCanvas = document.createElement('canvas'); outputCanvas.width = processed.width; outputCanvas.height = processed.height;
      outputCanvas.getContext('2d').putImageData(new ImageData(processed.pixels, processed.width, processed.height), 0, 0);
      const blob = await canvasToBlob(outputCanvas, 'image/jpeg', .92); signal.throwIfAborted();
      return { blob, jpeg: { bytes: new Uint8Array(await blob.arrayBuffer()), widthPx: processed.width, heightPx: processed.height } };
    } finally { worker?.terminate(); closeSource(decoded?.source); if (source) source.width = 0; if (outputCanvas) outputCanvas.width = 0; }
  }
  async function start() {
    if (!pages.length || controller || lease || importing) return;
    try { pages.forEach((p) => validateCorners(p.corners)); lease = acquireHeavyTask('scanner'); }
    catch (error) { report(error.message === 'corners' ? t('Углы должны образовывать выпуклый лист без пересечений, внутри фото и по часовой стрелке.', 'Corners must form a convex page, clockwise, inside the photo and without crossings.') : t('Во вкладке уже идёт тяжёлая обработка.', 'Another heavy task is running in this tab.')); return; }
    $('processProgress').removeAttribute('value');
    invalidate(); const token = serial, active = new AbortController(); controller = active; const unlock = lease; render();
    let ocr;
    const searchable = $('searchablePdf').checked;
    try {
      const photos = []; let first;
      for (let i = 0; i < pages.length; i++) {
        active.signal.throwIfAborted(); report(t(`Выравниваем страницу ${i + 1} из ${pages.length}…`, `Straightening page ${i + 1} of ${pages.length}…`)); const item = await processPage(pages[i], active.signal);
        if (searchable) {
          report(t(`Распознаём текст страницы ${i + 1} из ${pages.length}…`, `Recognizing text on page ${i + 1} of ${pages.length}…`));
          ocr ||= new OCRSession({ language: $('scanLanguage').value, signal: active.signal });
          const recognized = await ocr.recognize(item.blob, { includeWords: true }); active.signal.throwIfAborted();
          if (recognized.text.trim() && !recognized.words?.length) throw new Error('ocr-boxes');
          item.words = recognized.words || [];
        }
        active.signal.throwIfAborted();
        photos.push(item); first ||= item.blob;
        $('processProgress').value = photos.length / pages.length;
        await nextFrame();
      }
      active.signal.throwIfAborted();
      let output;
      if (searchable) { report(t('Встраиваем Unicode-шрифт и поисковый слой…', 'Embedding the Unicode font and searchable text layer…')); const { buildSearchablePhotoPdf } = await import('./searchable-pdf.js'); output = await buildSearchablePhotoPdf(photos, { signal: active.signal }); }
      else output = new Blob([buildPhotoPdf({ photos, title: 'miniServices scanned document' })], { type: 'application/pdf' });
      if (token !== serial) return; result = output; resultName = 'scanned-document.pdf'; resultURL = URL.createObjectURL(first); $('resultImage').src = resultURL;
      const empty = searchable ? photos.filter((photo) => !photo.words.length).length : 0;
      $('resultMeta').textContent = t(`PDF A4 · ${photos.length} страниц · ${formatFileSize(result.size, 'ru')}. Ниже — первая страница. `, `A4 PDF · ${photos.length} pages · ${formatFileSize(result.size, 'en')}. First page preview below. `) + (searchable ? t(`Добавлен поисковый OCR-слой RU/EN. Страниц без распознанных слов: ${empty}. Проверьте найденный текст: возможны ошибки OCR.`, `A searchable RU/EN OCR layer was added. Pages without recognized words: ${empty}. Review the recognized text for OCR errors.`) : t('Текстовый слой не добавляется.', 'No searchable text layer is added.')); report(t('Готово. Проверьте PDF перед печатью или отправкой.', 'Ready. Review the PDF before printing or sharing.'));
    } catch (error) { if (token === serial) report(error.name === 'AbortError' ? t('Отменено.', 'Cancelled.') : t('Не удалось собрать PDF. Проверьте углы, локальные OCR/шрифт и попробуйте меньшие фотографии. Неполный поисковый слой не выдаётся за успех.', 'Could not create the PDF. Check the corners, local OCR/font assets and try smaller images. An incomplete searchable layer is not reported as success.')); }
    finally { ocr?.dispose(); unlock(); if (lease === unlock) lease = null; if (token === serial) controller = null; render(token === serial && !result); }
  }
  const showSelected = bindFilePicker($('fileInput'), $('dropzone'), (files) => { void addFiles(files); });
  $('cameraInput').onchange = () => { const files = [...$('cameraInput').files]; $('cameraInput').value = ''; void addFiles(files); };
  $('startBtn').onclick = start; $('cancelBtn').onclick = () => { invalidate(); report(t('Отменено.', 'Cancelled.')); };
  function clear() { invalidate(); pages = []; selected = 0; drawToken++; clearLivePreview(); if (preview) preview.canvas.width = 0; preview = null; canvas.width = 0; showFileErrors([]); render(); report(''); }
  $('clearAll').onclick = clear;
  const goToPage = (index) => { if (index < 0 || index >= pages.length || index === selected) return; selected = index; syncFields(); render(); void draw(); };
  $('prevPage').onclick = () => goToPage(selected - 1);
  $('nextPage').onclick = () => goToPage(selected + 1);
  $('rotatePage').onclick = () => { if (!pages[selected]) return; invalidate(); const page = pages[selected]; page.rotation = (page.rotation + 90) % 360; page.corners = rotateCorners(page.corners); syncFields(); void draw(); };
  $('resetCorners').onclick = () => { if (!pages[selected]) return; invalidate(); pages[selected].corners = fullPageCorners(); syncFields(); drawOverlay(); scheduleLivePreview(); };
  for (let i = 0; i < 4; i++) for (const axis of ['X', 'Y']) $(`corner${i}${axis}`).oninput = () => { if (!pages[selected]) return; invalidate(); pages[selected].corners[i][axis.toLowerCase()] = Number($(`corner${i}${axis}`).value) / 100; drawOverlay(); scheduleLivePreview(); };
  for (const id of ['scanMode', 'scanThreshold']) $(id).onchange = () => { if (!pages[selected]) return; pages[selected].mode = $('scanMode').value; pages[selected].threshold = Number($('scanThreshold').value); invalidate(); scheduleLivePreview(); };
  for (const id of ['searchablePdf', 'scanLanguage']) $(id).onchange = () => { invalidate(); $('scanOcrOptions').hidden = !$('searchablePdf').checked; };
  function cornerIndexAt(event) {
    if (!preview || lease || !pages[selected]) return -1;
    const rect = canvas.getBoundingClientRect();
    const x = (event.clientX - rect.x) / rect.width, y = (event.clientY - rect.y) / rect.height;
    const distances = pages[selected].corners.map((p) => Math.hypot((p.x - x) * rect.width, (p.y - y) * rect.height));
    const index = distances.indexOf(Math.min(...distances));
    return distances[index] > 45 ? -1 : index;
  }
  function markCanvasCursor(event) {
    canvas.classList.toggle('is-over-corner', cornerIndexAt(event) >= 0);
  }
  canvas.onpointerdown = (event) => { const index = cornerIndexAt(event); if (index < 0) return; pointer = index; canvas.classList.add('is-dragging'); canvas.classList.remove('is-over-corner'); canvas.setPointerCapture(event.pointerId); event.preventDefault(); };
  canvas.onpointermove = (event) => {
    if (pointer === undefined) { markCanvasCursor(event); return; }
    const rect = canvas.getBoundingClientRect(); invalidate(); pages[selected].corners[pointer] = { x: Math.max(0, Math.min(1, (event.clientX - rect.x) / rect.width)), y: Math.max(0, Math.min(1, (event.clientY - rect.y) / rect.height)) }; syncFields(); drawOverlay(); scheduleLivePreview();
  };
  canvas.onpointerup = canvas.onpointercancel = (event) => { pointer = undefined; canvas.classList.remove('is-dragging'); if (event) markCanvasCursor(event); };
  canvas.onpointerleave = () => { if (pointer === undefined) canvas.classList.remove('is-over-corner'); };
  $('downloadBtn').onclick = () => { if (result) triggerDownload(result, resultName); };
  const currentOutput = () => result ? [{ blob: result, filename: resultName, kind: 'pdf', mime: 'application/pdf' }] : [];
  registerResultAction(currentOutput, { rename([filename]) { resultName = filename; } });
  for (const id of ['continueCompress', 'continueOcr']) bindOutputAction($(id), currentOutput, report);
  registerDestination(body, { hasInputs: () => pages.length > 0, busy: () => Boolean(controller || lease || importing), report, acceptInputs: (files, { mode }) => addFiles(files, mode === 'replace') });
  window.addEventListener('pagehide', clear);
  body.addEventListener('miniservices:leave', () => {
    if (!controller && !importing && pages.length) clear();
  });
  initLanguage(); render();
}
