import { bindQuickSettings } from './quick-settings.js';
import { initLanguage } from './lang.js';
import { isActiveView } from './nav-guard.js';
import { bindFilePicker, setToolState } from './tool-ui.js';
import { registerDestination, bindOutputAction } from './handoff.js';
import { registerResultAction } from './files-action.js';
import { acquireHeavyTask } from './heavy-task.js';
import { decodeImageBlob, closeSource, orientedSize, drawCropPreview, fitCropToAspect, clampCropRect, canvasToBlob, triggerDownload, sanitizeFileBase, formatFileSize } from './image-tools.js';
import { OCRSession, prepareOcrImage, OCR_MAX_SCAN_PAGES } from './ocr.js';
import { openPdfPreview } from './pdf-preview.js';
import { MAX_PDF_BYTES, MAX_PDF_PAGES } from './pdf-limits.js';
import { removeBackground, compositeBackground } from './background.js';
import { idPhotoSize, buildIdSheet } from './id-photo.js';

if (isActiveView(import.meta.url)) {
  bindQuickSettings(document.body);
  const body = document.body, en = document.documentElement.lang === 'en';
  const t = (ru, english) => en ? english : ru, $ = (id) => body.querySelector(`#${id}`), mode = body.dataset.visionMode;
  let file, decoded, crop, preview, output, sheet, mask, controller, lease, inputURL, outputURL, token = 0;
  let outcome, emptyOcr = false;
  const report = (message) => { $('processStatus').textContent = message; };
  const fields = [...body.querySelectorAll('[data-setting]')];
  const color = $('backgroundColor');
  if (color?.type === 'color') {
    const value = document.createElement('span');
    value.className = 'color-value';
    value.setAttribute('aria-hidden', 'true');
    color.labels[0].append(value);
    const showColor = () => { value.textContent = color.value.toUpperCase(); };
    color.addEventListener('input', showColor);
    showColor();
  } else if (color) {
    // Some browsers expose type=color as a plain text field.
    color.classList.add('color-text');
    color.required = true;
    color.pattern = '#[0-9a-fA-F]{6}';
    color.placeholder = '#FFFFFF';
    const preview = () => color.style.setProperty('--swatch', color.validity.valid ? color.value : '');
    color.addEventListener('input', preview);
    preview();
  }
  const revokeResult = () => { if (outputURL) URL.revokeObjectURL(outputURL); outputURL = null; $('resultImage')?.removeAttribute('src'); };
  function invalidate() { token++; controller?.abort(); controller = null; output = sheet = mask = null; outcome = null; emptyOcr = false; revokeResult(); $('textResult') && ($('textResult').value = ''); render(); }
  function render() {
    showSelected(Boolean(file));
    setToolState($('dropzone'), { hasFile: Boolean(file), processing: Boolean(controller), success: Boolean(output) });
    if (!controller && outcome) body.dataset.toolState = outcome;
    $('startBtn').disabled = !file || Boolean(controller || lease); $('startBtn').hidden = Boolean(controller);
    $('startBtn').classList.toggle('button--primary', !output); $('startBtn').classList.toggle('button--ghost', Boolean(output));
    $('cancelBtn').hidden = !controller; $('processProgress').hidden = !controller;
    $('resultEmpty').hidden = Boolean(output); $('resultBody').hidden = !output;
    if ($('scanLink')) $('scanLink').hidden = !emptyOcr;
    for (const field of fields) field.disabled = Boolean(controller);
  }
  function errorText(error) {
    const code = error.code || error.message;
    const messages = {
      size: t('Файл превышает лимит размера.', 'The file exceeds the size limit.'),
      pixels: t('Изображение больше 40 Мп. Уменьшите его и повторите.', 'The image exceeds 40 MP. Resize it and retry.'),
      format: mode === 'pdf'
        ? t('Не удалось распознать PDF. Проверьте файл или выберите другой PDF.', 'This file does not appear to be a PDF. Check the file or choose another PDF.')
        : t('Нужен JPEG, PNG или WebP с корректным содержимым.', 'Choose a valid JPEG, PNG or WebP.'),
      busy: t('Дождитесь другой тяжёлой операции во вкладке или отмените её.', 'Wait for the other heavy task in this tab or cancel it.'),
      settings: t('Проверьте размеры, DPI и число копий.', 'Check the dimensions, DPI and number of copies.'),
      'sheet-capacity': t('Столько копий не помещается на A4. Уменьшите число копий.', 'These copies do not fit on A4. Reduce the copy count.'),
      'preview:PasswordException': t('PDF защищён паролем. Введите правильный пароль и повторите.', 'This PDF needs a password. Enter the correct password and retry.'),
      permissions: t('В этом PDF запрещено копирование текста. Извлечение и OCR остановлены.', 'This PDF restricts copying. Text extraction and OCR were stopped.'),
      pages: t('Максимум 200 страниц PDF.', 'A PDF may contain up to 200 pages.'),
      webp: t('Браузер не умеет экспортировать WebP. Выберите PNG.', 'This browser cannot export WebP. Choose PNG.'),
      'range-invalid': t('Проверьте диапазон страниц, например 1-3, 5.', 'Check the page range, for example 1-3, 5.'),
      'range-overlap': t('Диапазоны страниц не должны пересекаться.', 'Page ranges must not overlap.'),
    };
    if (String(code).startsWith('range-')) return t('Проверьте диапазон: номера внутри PDF, без повторов и пересечений, например 1-3, 5.', 'Check the range: page numbers within the PDF, without repeats or overlaps, for example 1-3, 5.');
    return messages[code] || t('Не удалось обработать файл. Проверьте параметры, доступность локальных движков и свободную память. Попробуйте меньший файл.', 'Processing failed. Check the settings, local engine availability and free memory. Try a smaller file.');
  }
  function syncCrop(reset = false) {
    if (!decoded || mode !== 'id') return;
    const rotation = Number($('rotation').value), size = orientedSize(decoded.widthPx, decoded.heightPx, rotation);
    const aspect = Number($('widthMM').value) / Number($('heightMM').value);
    if (!Number.isFinite(aspect) || aspect <= 0) return;
    const full = fitCropToAspect({ x: 0, y: 0, width: size.widthPx, height: size.heightPx }, aspect, size.widthPx, size.heightPx);
    const width = reset ? full.width : Math.max(1, Math.min(full.width, Number($('cropWidth').value) || full.width));
    crop = clampCropRect({ x: reset ? full.x : Number($('cropX').value), y: reset ? full.y : Number($('cropY').value), width, height: width / aspect }, size.widthPx, size.heightPx);
    $('cropX').value = crop.x; $('cropY').value = crop.y; $('cropWidth').value = crop.width;
    $('cropWidth').max = full.width; $('cropX').max = size.widthPx - crop.width; $('cropY').max = size.heightPx - crop.height;
    if (preview) preview.canvas.width = 0;
    preview = drawCropPreview(decoded.source, decoded.widthPx, decoded.heightPx, rotation, 1000);
    const canvas = $('cropCanvas'); canvas.width = preview.canvas.width; canvas.height = preview.canvas.height;
    const ctx = canvas.getContext('2d'); ctx.drawImage(preview.canvas, 0, 0);
    const x = crop.x * preview.scale, y = crop.y * preview.scale, w = crop.width * preview.scale, h = crop.height * preview.scale;
    ctx.fillStyle = '#0b152d88'; ctx.fillRect(0, 0, canvas.width, y); ctx.fillRect(0, y + h, canvas.width, canvas.height - y - h);
    ctx.fillRect(0, y, x, h); ctx.fillRect(x + w, y, canvas.width - x - w, h);
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.strokeRect(x, y, w, h); ctx.setLineDash([6, 5]);
    for (const fraction of [1 / 3, 2 / 3]) { ctx.beginPath(); ctx.moveTo(x, y + h * fraction); ctx.lineTo(x + w, y + h * fraction); ctx.stroke(); }
  }
  async function selectFile(selected) {
    invalidate(); const current = token;
    closeSource(decoded?.source); decoded = null; file = null; crop = null;
    if (preview) preview.canvas.width = 0; preview = null;
    if (inputURL) URL.revokeObjectURL(inputURL); inputURL = null;
    $('sourceImage')?.removeAttribute('src'); $('fileStatus').textContent = ''; if ($('pdfPassword')) $('pdfPassword').value = ''; report(''); render();
    if (!selected) return;
    try {
      if (!selected.size) throw new Error('format');
      if (selected.size > (mode === 'pdf' ? MAX_PDF_BYTES : 25 * 1024 * 1024)) throw new Error('size');
      if (mode === 'pdf') {
        const header = new TextDecoder('latin1').decode(await selected.slice(0, 1024).arrayBuffer());
        if (!header.includes('%PDF-')) throw new Error('format');
      }
      else {
        const next = await decodeImageBlob(selected, { allowWebp: true });
        if (token !== current) { closeSource(next.source); return; } decoded = next;
      }
      if (token !== current) return;
      file = selected; $('fileStatus').textContent = `${file.name} · ${formatFileSize(file.size, en ? 'en' : 'ru')}`;
      if (decoded) {
        $('fileStatus').textContent += ` · ${decoded.widthPx} × ${decoded.heightPx} px`;
        if (decoded.animated) $('fileStatus').textContent += t(' · Только первый кадр', ' · First frame only');
        inputURL = URL.createObjectURL(file); if ($('sourceImage')) $('sourceImage').src = inputURL;
        syncCrop(true);
      }
    } catch (error) { if (current === token) { outcome = 'error'; report(errorText(error)); } }
    render();
  }
  async function extractPdf(signal, progress) {
    const { parseRanges } = await import('./pdf-tools.js');
    const pdf = await openPdfPreview(file, { password: $('pdfPassword').value || undefined, signal });
    let session; const canvas = document.createElement('canvas');
    try {
      if (!pdf.canExtractText) throw new Error('permissions');
      if (pdf.pageCount > MAX_PDF_PAGES) throw new Error('pages');
      const ranges = $('pageRange').value.trim();
      const pages = ranges ? parseRanges(ranges, pdf.pageCount).flatMap(({ start, end }) => Array.from({ length: end - start + 1 }, (_, i) => start + i)) : Array.from({ length: pdf.pageCount }, (_, i) => i + 1);
      const sections = []; let scanCount = 0, failures = 0, characters = 0;
      for (const [index, page] of pages.entries()) {
        signal.throwIfAborted();
        $('processProgress').value = index / pages.length;
        progress(t(`Страница ${page} из ${pdf.pageCount}`, `Page ${page} of ${pdf.pageCount}`));
        try {
          let text = $('forceOcr').checked ? '' : await pdf.getText(page), source = t('текстовый слой', 'text layer');
          if (!text.trim()) {
            if (scanCount >= OCR_MAX_SCAN_PAGES) { failures++; sections.push(`[${t('Страница', 'Page')} ${page}: ${t('пропущена — лимит 20 страниц OCR', 'skipped — 20 OCR page limit')}]`); continue; }
            scanCount++; await pdf.renderPage(page, canvas, { maxSide: 2400, maxPixels: 4_000_000 });
            const image = await canvasToBlob(canvas, 'image/png'); signal.throwIfAborted();
            const prepared = await prepareOcrImage(image, { deskew: true }); signal.throwIfAborted();
            session ||= new OCRSession({ language: $('ocrLanguage').value, signal });
            text = (await session.recognize(prepared.blob)).text; source = 'OCR';
          }
          if (characters + text.length > 1_000_000) {
            failures++; sections.push(`[${t('Страница', 'Page')} ${page}: ${t('остановлено — лимит 1 000 000 символов; эта и следующие страницы не извлечены', 'stopped — 1,000,000 character limit; this and following pages were not extracted')}]`); break;
          }
          characters += text.length;
          sections.push(`[${t('Страница', 'Page')} ${page} · ${source}]\n${text || t('(Текст не найден)', '(No text found)')}`);
        } catch (error) {
          signal.throwIfAborted(); failures++; sections.push(`[${t('Страница', 'Page')} ${page}: ${t('ошибка обработки', 'processing failed')}]`);
        }
      }
      return { text: sections.join('\n\n'), detail: t(`Страниц: ${pages.length}; OCR: ${scanCount}; пропущено/ошибок: ${failures}.`, `Pages: ${pages.length}; OCR: ${scanCount}; skipped/failed: ${failures}.`), partial: failures > 0 };
    } finally { session?.dispose(); canvas.width = 0; await pdf.destroy(); $('pdfPassword').value = ''; }
  }
  async function start() {
    if (!file || controller || lease) return;
    if (color && $('solidBackground').checked && !color.reportValidity()) return;
    try { lease = acquireHeavyTask(mode); } catch (error) { report(errorText(error)); return; }
    invalidate(); const current = token, abort = new AbortController(); controller = abort; const unlock = lease;
    $('processProgress').removeAttribute('value');
    const signal = abort.signal; let session; render(); report(t('Подготовка…', 'Preparing…'));
    const progress = (message) => { if (current === token) report(message); };
    try {
      const base = sanitizeFileBase(file.name); let result, detail = '';
      if (mode === 'ocr') {
        const image = await prepareOcrImage(file, { rotation: Number($('rotation').value), grayscale: $('grayscale').checked, deskew: true }); signal.throwIfAborted();
        session = new OCRSession({ language: $('ocrLanguage').value, signal, onProgress: (p) => {
          const reading = p.status === 'recognizing text';
          if (current === token && reading && Number.isFinite(p.progress)) $('processProgress').value = p.progress;
          progress(reading ? t('Распознавание текста…', 'Recognizing text…') : t('Загрузка локального OCR и выбранных языков…', 'Loading local OCR and selected languages…'));
        } });
        result = await session.recognize(image.blob); detail = `${image.width} × ${image.height} px · OCR`;
        if (image.skewAngle) detail += t(` · Наклон исправлен на ${String(image.skewAngle).replace('.', ',')}°`, ` · Deskewed by ${image.skewAngle}°`);
        emptyOcr = !result.text.trim();
      } else if (mode === 'pdf') result = await extractPdf(signal, progress);
      else if (mode === 'background') {
        const cut = await removeBackground(file, { mode: $('backgroundMode').value, signal, onStage: (stage) => progress(stage === 'model' ? t('Загрузка локальной модели…', 'Loading the local model…') : t('Отделение объекта от фона…', 'Separating the subject…')) });
        signal.throwIfAborted(); if (current !== token) return; mask = cut.blob;
        const blob = await compositeBackground(mask, { format: 'png', color: $('solidBackground').checked ? $('backgroundColor').value : null });
        result = { blob, name: `${base}-cutout.png`, kind: 'image' }; detail = `${cut.width} × ${cut.height} px` + (cut.reduced ? t(' · Размер уменьшен до 2000 px по длинной стороне.', ' · Reduced to 2000 px on the longest side.') : '');
      } else {
        const widthMM = Number($('widthMM').value), heightMM = Number($('heightMM').value), dpi = Number($('dpi').value), copies = Number($('copies').value);
        const pixels = idPhotoSize(widthMM, heightMM, dpi); syncCrop();
        const canvas = document.createElement('canvas');
        try {
          canvas.width = pixels.width; canvas.height = pixels.height; const ctx = canvas.getContext('2d', { alpha: false });
          ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.scale(pixels.width / crop.width, pixels.height / crop.height); ctx.translate(-crop.x, -crop.y);
          const rotation = Number($('rotation').value), size = orientedSize(decoded.widthPx, decoded.heightPx, rotation);
          ctx.translate(size.widthPx / 2, size.heightPx / 2); ctx.rotate(rotation * Math.PI / 180); ctx.drawImage(decoded.source, -decoded.widthPx / 2, -decoded.heightPx / 2);
          const blob = await canvasToBlob(canvas, 'image/jpeg', .95); signal.throwIfAborted();
          const pdf = buildIdSheet(new Uint8Array(await blob.arrayBuffer()), pixels, { widthMM, heightMM, copies });
          signal.throwIfAborted(); if (current !== token) return;
          sheet = { blob: pdf, name: `${base}-A4.pdf`, kind: 'pdf' }; result = { blob, name: `${base}-${widthMM}x${heightMM}.jpg`, kind: 'image' };
          detail = `${widthMM} × ${heightMM} ${t('мм', 'mm')} · ${pixels.width} × ${pixels.height} px · ${dpi} DPI · ${copies} ${t('копий на A4', 'copies on A4')}`;
          if (pixels.width > crop.width || pixels.height > crop.height) detail += t(' · Фото увеличено: деталей больше не станет.', ' · Upscaled: this does not add detail.');
        } finally { canvas.width = 0; }
      }
      signal.throwIfAborted(); if (current !== token) return;
      if (mode === 'ocr' || mode === 'pdf') {
        if (result.partial) outcome = 'partial-success';
        $('textResult').value = result.text; output = { blob: new Blob([result.text], { type: 'text/plain;charset=utf-8' }), name: `${base}-text.txt`, kind: 'plain-text' };
        detail = result.detail || detail;
        report(result.partial ? t('Готов частичный результат. Пропущенные страницы отмечены в тексте.', 'Partial result ready. Skipped pages are marked in the text.') : result.text.trim() ? t('Готово. Проверьте и при необходимости исправьте текст. Сверьте цифры, коды и имена: мелкий текст распознаётся неточно.', 'Ready. Review and edit the text as needed. Check numbers, codes and names: small text is recognized less reliably.') : t('Текст не найден. Попробуйте повернуть фото, обрезать поля или выбрать другой язык. Рукопись не поддерживается. Если лист снят под углом, откройте фото в сканере.', 'No text found. Try rotating, cropping the margins or selecting another language. Handwriting is not supported. If the page is tilted, open the photo in the document scanner.'));
      } else { output = result; outputURL = URL.createObjectURL(result.blob); $('resultImage').src = outputURL; report(t('Готово. Проверьте результат перед скачиванием.', 'Ready. Review the result before downloading.')); }
      $('resultMeta').textContent = detail;
    } catch (error) { if (current === token) { output = sheet = mask = null; outcome = error.name === 'AbortError' ? 'cancelled' : 'error'; report(error.name === 'AbortError' ? t('Отменено.', 'Cancelled.') : errorText(error)); } }
    finally { session?.dispose(); unlock(); if (lease === unlock) lease = null; if (current === token) controller = null; render(); }
  }
  const showSelected = bindFilePicker($('fileInput'), $('dropzone'), (files) => { if (files.length !== 1) { report(t('Выберите один файл.', 'Choose one file.')); return; } void selectFile(files[0]); });
  initLanguage(); $('startBtn').addEventListener('click', start);
  $('cancelBtn').addEventListener('click', () => { invalidate(); outcome = 'cancelled'; render(); report(t('Операция отменена.', 'Operation cancelled.')); });
  $('clearAll').addEventListener('click', () => { void selectFile(null); $('fileInput').focus(); });
  $('downloadBtn').addEventListener('click', () => { if (output) triggerDownload(output.blob, output.name); });
  $('downloadSheet')?.addEventListener('click', () => { if (sheet) triggerDownload(sheet.blob, sheet.name); });
  $('copyBtn')?.addEventListener('click', async () => { try { await navigator.clipboard.writeText($('textResult').value); report(t('Текст скопирован.', 'Text copied.')); } catch { $('textResult').focus(); $('textResult').select(); report(t('Нажмите Ctrl+C, чтобы скопировать выделенный текст.', 'Press Ctrl+C to copy the selected text.')); } });
  $('textResult')?.addEventListener('input', () => { if (output) output.blob = new Blob([$('textResult').value], { type: 'text/plain;charset=utf-8' }); });
  for (const field of fields) field.addEventListener('change', () => { invalidate(); report(''); syncCrop(['rotation', 'widthMM', 'heightMM', 'sizePreset'].includes(field.id)); });
  $('sizePreset')?.addEventListener('change', () => {
    const preset = $('sizePreset').value;
    $('customSize').hidden = preset !== 'custom';
    if (preset === 'custom') return;
    const [w, h] = preset.split('x');
    $('widthMM').value = w;
    $('heightMM').value = h;
    syncCrop(true);
  });
  for (const id of ['widthMM', 'heightMM']) $(id)?.addEventListener('input', () => { $('sizePreset').value = 'custom'; invalidate(); syncCrop(true); });
  $('resetCrop')?.addEventListener('click', () => { invalidate(); syncCrop(true); });
  const canvas = $('cropCanvas'); let drag;
  canvas?.addEventListener('pointerdown', (event) => { if (!crop || controller) return; event.preventDefault(); canvas.setPointerCapture(event.pointerId); drag = { x: event.clientX, y: event.clientY, crop: { ...crop }, scale: canvas.getBoundingClientRect().width / orientedSize(decoded.widthPx, decoded.heightPx, Number($('rotation').value)).widthPx }; });
  canvas?.addEventListener('pointermove', (event) => { if (!drag) return; $('cropX').value = Math.round(drag.crop.x + (event.clientX - drag.x) / drag.scale); $('cropY').value = Math.round(drag.crop.y + (event.clientY - drag.y) / drag.scale); invalidate(); syncCrop(); });
  const endDrag = () => { drag = null; }; canvas?.addEventListener('pointerup', endDrag); canvas?.addEventListener('pointercancel', endDrag);
  const currentOutput = () => output ? [{ blob: output.blob, filename: output.name, kind: output.kind, mime: output.blob.type }] : [];
  registerResultAction(currentOutput, {
    names: () => [output, sheet].filter(Boolean).map(item => item.name),
    rename([filename, sheetName]) {
      output.name = filename;
      if (sheet) sheet.name = sheetName;
    },
  });
  $('cropLink') && bindOutputAction($('cropLink'), () => file ? [{ blob: file, filename: file.name, kind: 'image', mime: file.type }] : [], report);
  $('scanLink') && bindOutputAction($('scanLink'), () => file ? [{ blob: file, filename: file.name, kind: 'image', mime: file.type }] : [], report);
  $('backgroundLink') && bindOutputAction($('backgroundLink'), () => file ? [{ blob: file, filename: file.name, kind: 'image', mime: file.type }] : [], report);
  $('continueLink') && bindOutputAction($('continueLink'), () => output ? [{ blob: output.blob, filename: output.name, kind: output.kind, mime: output.blob.type }] : [], report);
  registerDestination(body, { hasInputs: () => Boolean(file), busy: () => Boolean(controller || lease), report, acceptInputs: (files, { mode: transferMode }) => { if (files.length !== 1 || (file && transferMode === 'add')) { report(t('Нужен один файл. Выберите замену при повторной передаче.', 'One file is required. Choose replacement when transferring again.')); return; } void selectFile(files[0]); } });
  window.addEventListener('pagehide', () => { void selectFile(null); });
  body.addEventListener('miniservices:leave', () => {
    if (!controller && file) void selectFile(null);
  });
  render();
}
