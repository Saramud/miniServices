import { isActiveView } from './nav-guard.js';
import { initLanguage } from './lang.js';
import { bindFilePicker, setToolState } from './tool-ui.js';
import { registerDestination, bindOutputAction } from './handoff.js';
import { registerResultAction } from './files-action.js';
import { AIAdapter, MAX_AI_TEXT } from './ai-adapter.js';
import { aiErrorMessage, element } from './ai-ui.js';
import { parseSubtitles, formatTimecode, decodeSubtitleFile } from './subtitles.js';
import { triggerDownload, sanitizeFileBase } from './image-tools.js';
import { acquireHeavyTask } from './heavy-task.js';
import {
  subtitleEditorExport, validCueText, cueTranslationIssues, splitCueTextInHalf, splitSubtitleCue,
  MAX_TRANSLATION_CUES, MAX_TRANSLATION_BYTES,
} from './translation-editor.js';

if (isActiveView(import.meta.url)) {
  const body = document.body, en = document.documentElement.lang === 'en', t = (ru, english) => en ? english : ru, $ = (id) => body.querySelector(`#${id}`);
  const ROW_BATCH = 100;
  const adapter = new AIAdapter();
  let parsed, originalFile, filename = 'subtitles.srt', edits = new Map(), controller, lease, token = 0, available = false, reading = false, capabilityToken = 0;
  let onlyIssues = false, shownRows = 0, activeCueIndex = -1, previewUrl = '';
  const rowElements = new Map();
  const report = (message) => { $('processStatus').textContent = message; };
  const config = () => ({ sourceLanguage: $('sourceLanguage').value, targetLanguage: $('targetLanguage').value });
  const stop = () => { token++; controller?.abort(); controller = null; };
  const busy = () => Boolean(controller || lease || reading);

  function readingMessage(cue, text) {
    return cueTranslationIssues(cue, text, config()).map((issue) => {
      if (issue.code === 'cps') return t(`Слишком быстро для чтения: ${issue.cps} зн/с (рекомендуется до 20).`, `Too fast to read: ${issue.cps} chars/sec (recommended up to 20).`);
      if (issue.code === 'lines') return t(`Строк: ${issue.count}, рекомендуется не больше двух.`, `Lines: ${issue.count}; two or fewer recommended.`);
      if (issue.code === 'lineLength') return t('Строка длиннее 42 знаков — разделите её на строки.', 'A line is longer than 42 characters — wrap it.');
      if (issue.code === 'numbers') return t(`Проверьте числа: в переводе нет ${issue.values.join(', ')}.`, `Check numbers: missing ${issue.values.join(', ')} in the translation.`);
      if (issue.code === 'untranslated') return t('Текст не изменился — возможно, перевод не выполнен.', 'Text is unchanged — translation may have failed.');
      if (issue.code === 'script') return t('Похоже, текст не на целевом языке — проверьте перевод.', 'Text does not look like the target language — check the translation.');
      return t('Длинный перевод: проверьте читаемость. Время не меняется.', 'Long translation: check readability. Timing is unchanged.');
    }).join(' ');
  }
  function rowHasIssues(index) {
    if (!parsed) return false;
    const cue = parsed.cues[index];
    if (!cue || !cue.text.trim() || !edits.has(index)) return false;
    const text = edits.get(index);
    return validCueText(text) && cueTranslationIssues(cue, text, config()).length > 0;
  }
  function problemIndexes() {
    if (!parsed) return [];
    const result = [];
    parsed.cues.forEach((_, index) => { if (rowHasIssues(index)) result.push(index); });
    return result;
  }
  function reviewCount() {
    return problemIndexes().length;
  }

  function exportData() {
    if (!parsed) return null;
    try { return subtitleEditorExport(parsed, edits, $('exportFormat').value, { untranslated: t('[НЕ ПЕРЕВЕДЕНО]', '[NOT TRANSLATED]') }); }
    catch { return null; }
  }
  let customBase;
  function resultName() {
    if (customBase) return customBase + '.' + $('exportFormat').value;
    const result = exportData();
    return `${sanitizeFileBase(filename)}-${!edits.size ? 'original' : result?.partial ? 'partial' : $('targetLanguage').value}.${$('exportFormat').value}`;
  }
  function render() {
    showSelected(Boolean(parsed)); setToolState($('dropzone'), { hasFile: Boolean(parsed), processing: Boolean(controller), success: Boolean(edits.size) });
    $('translateBtn').disabled = !parsed || !available || busy(); $('translateBtn').hidden = Boolean(controller); $('cancelBtn').hidden = !controller; $('processProgress').hidden = !controller;
    const validExport = Boolean(exportData());
    $('downloadBtn').disabled = !validExport || Boolean(controller); $('downloadOriginal').disabled = !originalFile;
    for (const id of ['sourceLanguage', 'targetLanguage', 'exportFormat']) $(id).disabled = Boolean(controller);
    const textCount = parsed?.cues.filter((cue) => cue.text.trim()).length || 0;
    const reviews = reviewCount();
    $('resultMeta').textContent = parsed ? t(`Реплик: ${parsed.cues.length}. Переведено или отредактировано: ${edits.size} из ${textCount}.${reviews ? ` Требуют проверки: ${reviews}.` : ''} Таймкоды остаются исходными.`, `Cues: ${parsed.cues.length}. Translated or edited: ${edits.size} of ${textCount}.${reviews ? ` Needs review: ${reviews}.` : ''} Timestamps remain unchanged.`) : '';
    $('continueSync').hidden = !validExport || Boolean(controller);
    $('onlyIssues').disabled = !parsed || busy();
    $('nextIssueBtn').disabled = !parsed || busy() || reviews === 0;
    $('nextIssueBtn').textContent = t(`Следующая с замечаниями${reviews ? ` (${reviews})` : ''}`, `Next flagged cue${reviews ? ` (${reviews})` : ''}`);
    $('previewPanel').hidden = !parsed;
    $('translationRows').querySelectorAll('.translation-split').forEach((button) => { button.disabled = busy(); });
    const remaining = parsed ? Math.max(0, parsed.cues.length - shownRows) : 0;
    $('loadMoreWrap').hidden = onlyIssues || remaining === 0;
    $('loadMoreBtn').textContent = remaining ? t(`Показать ещё ${Math.min(ROW_BATCH, remaining)} из ${remaining}`, `Show ${Math.min(ROW_BATCH, remaining)} more of ${remaining}`) : '';
    updatePreviewCaption();
  }
  async function checkAvailability() {
    const generation = ++capabilityToken;
    const value = await adapter.availability('translate', config());
    if (generation !== capabilityToken) return;
    available = value !== 'unavailable' && $('sourceLanguage').value !== $('targetLanguage').value;
    $('availabilityStatus').textContent = available ? t('Перевод доступен. При первом запуске браузер может скачать языковые модели.', 'Translation is available. The browser may download language models on first use.') : t('Автоматический перевод недоступен в этом браузере или для выбранной пары. Можно редактировать вручную и скачать исходник.', 'Automatic translation is unavailable in this browser or for this language pair. You can edit manually and download the original.');
    render();
  }

  function plainPreviewText(text) {
    return String(text ?? '')
      .replace(/<[^>]*>/g, '')
      .replace(/\{\\[^}]*\}/g, '')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
      .trim();
  }
  function updatePreviewCaption() {
    const caption = $('previewCaption');
    const video = $('previewVideo');
    if (!caption || !video) return;
    if (!parsed || !previewUrl || video.hidden || !Number.isFinite(video.currentTime)) { caption.hidden = true; return; }
    const ms = video.currentTime * 1000;
    const index = parsed.cues.findIndex((cue) => ms >= cue.startMs && ms < cue.endMs);
    if (index === -1) { caption.hidden = true; return; }
    const cue = parsed.cues[index];
    const text = plainPreviewText(edits.has(index) ? edits.get(index) : cue.text);
    if (!text) { caption.hidden = true; return; }
    $('previewCaptionText').textContent = text;
    caption.hidden = false;
  }
  function resetPreview() {
    if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = ''; }
    const video = $('previewVideo');
    if (video) { video.pause(); video.removeAttribute('src'); video.load(); video.hidden = true; }
    if ($('previewStage')) $('previewStage').hidden = true;
    if ($('previewCaption')) $('previewCaption').hidden = true;
    if ($('previewCaptionText')) $('previewCaptionText').textContent = '';
    if ($('previewVideoName')) $('previewVideoName').textContent = '';
    if ($('previewVideoInput')) $('previewVideoInput').value = '';
    if ($('previewStatus')) $('previewStatus').textContent = '';
  }
  function loadPreviewVideo(file) {
    const video = $('previewVideo');
    if (!file) { resetPreview(); return; }
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = URL.createObjectURL(file);
    $('previewVideoName').textContent = file.name;
    video.hidden = false;
    $('previewStage').hidden = false;
    $('previewStatus').textContent = t('Видео открывается локально, файл никуда не отправляется.', 'The video opens locally and is never uploaded.');
    video.src = previewUrl;
    video.load();
  }

  function createRow(cue, index) {
    const row = element('div', '', 'translation-row');
    row.dataset.index = String(index);
    const source = element('div'); source.append(element('strong', `${index + 1} · ${formatTimecode(cue.startMs)} → ${formatTimecode(cue.endMs)}`), element('pre', cue.text, 'translation-source'));
    const label = element('label', t(`Перевод реплики ${index + 1}`, `Translation of cue ${index + 1}`));
    const input = element('textarea'); input.rows = Math.max(2, cue.textLines.length); input.value = edits.get(index) ?? cue.text; input.dataset.cue = String(index); input.spellcheck = false;
    const state = element('p', '', 'help'); state.id = `cueState${index}`; input.setAttribute('aria-describedby', state.id);
    const split = element('button', t('Разбить реплику', 'Split cue'), 'button button--ghost translation-split');
    split.type = 'button';
    split.title = t('Разделить текст и время примерно пополам', 'Split the text and timing roughly in half');
    split.onclick = () => splitCue(index);
    function updateState() {
      const valid = validCueText(input.value); input.setAttribute('aria-invalid', String(!valid));
      const warning = readingMessage(cue, input.value);
      state.textContent = !valid ? t('Уберите пустые строки внутри реплики: в SRT/VTT они разделяют реплики. Обычные переносы строк допустимы.', 'Remove blank lines inside this cue: SRT/VTT treat them as cue separators. Regular line breaks are allowed.') : edits.has(index) ? (warning || t('Готово / отредактировано', 'Translated / edited')) : cue.text.trim() ? t('Исходный текст — ещё не переведено', 'Original text — not translated yet') : t('Пустая реплика', 'Empty cue');
      split.disabled = busy() || !splitCueTextInHalf(input.value) || cue.endMs - cue.startMs < 400;
    }
    input.oninput = () => { stop(); edits.set(index, input.value); activeCueIndex = index; updateState(); render(); };
    input.onfocus = () => { activeCueIndex = index; };
    label.append(input); const target = element('div'); target.append(label, state, split); row.append(source, target); updateState();
    row.updateTranslation = (text) => { input.value = text; updateState(); };
    row.updateState = updateState;
    return row;
  }
  function appendRow(cue, index) {
    const row = createRow(cue, index); rowElements.set(index, row); $('translationRows').append(row);
  }
  function appendChunk() {
    if (!parsed || onlyIssues) return;
    const end = Math.min(parsed.cues.length, shownRows + ROW_BATCH);
    for (let index = shownRows; index < end; index += 1) appendRow(parsed.cues[index], index);
    shownRows = end;
  }
  function rows() {
    $('translationRows').replaceChildren(); rowElements.clear(); shownRows = 0;
    if (!parsed) return;
    if (onlyIssues) {
      parsed.cues.forEach((cue, index) => { if (rowHasIssues(index)) appendRow(cue, index); });
      return;
    }
    appendChunk();
  }
  function splitCue(index) {
    if (!parsed || busy()) return;
    if (parsed.cues.length >= MAX_TRANSLATION_CUES) { report(t('Достигнут лимит 1000 реплик: сначала сократите файл.', 'The 1000-cue limit is reached: shorten the file first.')); return; }
    const cue = parsed.cues[index];
    const text = edits.has(index) ? edits.get(index) : cue.text;
    const result = splitSubtitleCue(cue, text);
    if (!result) { report(t('Нельзя разбить: нужно минимум два слова и не меньше 0,4 с времени.', 'Cannot split: it needs at least two words and 0.4 seconds of time.')); return; }
    const nextEdits = new Map();
    parsed.cues.forEach((_, oldIndex) => {
      if (oldIndex === index) { nextEdits.set(index, result.first.text); nextEdits.set(index + 1, result.second.text); }
      else if (edits.has(oldIndex)) nextEdits.set(oldIndex < index ? oldIndex : oldIndex + 1, edits.get(oldIndex));
    });
    parsed = { ...parsed, cues: [...parsed.cues.slice(0, index), result.first, result.second, ...parsed.cues.slice(index + 1)] };
    edits = nextEdits; activeCueIndex = index + 1;
    rows(); render();
    report(t('Реплика разделена на две. Проверьте таймкоды и читаемость.', 'The cue was split in two. Review timing and readability.'));
  }
  function goToNextIssue() {
    const problems = problemIndexes();
    if (!problems.length || !parsed) return;
    const next = problems.find((index) => index > activeCueIndex) ?? problems[0];
    if (!rowElements.has(next)) {
      if (onlyIssues) rows();
      else while (shownRows <= next && shownRows < parsed.cues.length) appendChunk();
    }
    const row = rowElements.get(next);
    if (!row) return;
    row.scrollIntoView({ block: 'center' });
    const input = row.querySelector('textarea');
    input?.focus({ preventScroll: true });
    activeCueIndex = next;
    render();
  }
  async function readFile(file) {
    stop(); const generation = token; reading = true; parsed = null; originalFile = null; edits.clear(); onlyIssues = false; activeCueIndex = -1; $('onlyIssues').checked = false; rows(); render();
    try {
      if (!file || !file.size || file.size > MAX_TRANSLATION_BYTES || !/\.(srt|vtt)$/i.test(file.name)) throw new Error('file');
      const bytes = new Uint8Array(await file.arrayBuffer()); if (generation !== token) return;
      const next = parseSubtitles(decodeSubtitleFile(bytes), { format: file.name.toLowerCase().endsWith('.vtt') ? 'vtt' : 'srt' });
      if (!next.cues.length || next.cues.length > MAX_TRANSLATION_CUES || next.cues.reduce((sum, cue) => sum + cue.text.length, 0) > MAX_AI_TEXT) throw new Error('file');
      customBase = ''; parsed = next; originalFile = file; filename = file.name; $('exportFormat').value = next.format; $('fileStatus').textContent = file.name; rows(); report(t('Можно перевести автоматически или редактировать текст вручную.', 'Translate automatically or edit the text manually.'));
    } catch { if (generation === token) report(t('Нужен корректный SRT/VTT до 2 МиБ, 1000 реплик и 120 000 символов.', 'Choose a valid SRT/VTT up to 2 MiB, 1000 cues and 120,000 characters.')); }
    finally { if (generation === token) reading = false; render(); }
  }
  function translate() {
    if (!parsed || controller || lease || !available) return;
    try { lease = acquireHeavyTask('subtitle-translation'); } catch { report(t('Во вкладке уже идёт тяжёлая обработка.', 'Another heavy task is running in this tab.')); return; }
    $('processProgress').removeAttribute('value');
    stop(); edits.clear(); onlyIssues = false; activeCueIndex = -1; $('onlyIssues').checked = false; rows(); const generation = token, active = new AbortController(); controller = active; const unlock = lease; render(); report(t('Подготовка переводчика…', 'Preparing the translator…'));
    const timer = setTimeout(() => active.abort(new DOMException('timeout', 'TimeoutError')), 600000);
    // Called before any await, preserving browser user activation.
    let task, failed = false;
    const onProgress = ({ progress }) => {
      if (generation === token && !active.signal.aborted) $('processProgress').value = progress;
    };
    const onCue = (index, cue) => {
      if (generation !== token || active.signal.aborted) return;
      if (parsed.cues[index].text.trim()) edits.set(index, cue.text);
      rowElements.get(index)?.updateTranslation(cue.text);
      render(); report(t(`Переведено ${index + 1} из ${parsed.cues.length}…`, `Translated ${index + 1} of ${parsed.cues.length}…`));
    };
    try { task = adapter.translateSubtitleCues(parsed, { ...config(), signal: active.signal, onProgress, onCue }); } catch (error) { task = Promise.reject(error); }
    const aborted = new Promise((_, reject) => active.signal.addEventListener('abort', () => reject(active.signal.reason), { once: true }));
    Promise.race([task, aborted]).then(() => {
      if (generation === token) {
        const total = parsed.cues.filter((cue) => cue.text.trim()).length; const reviews = reviewCount();
        report(t(`Перевод готов: ${edits.size} из ${total} реплик.${reviews ? ` Требуют проверки: ${reviews}.` : ' Замечаний нет.'} Проверьте смысл, имена и термины.`, `Translation ready: ${edits.size} of ${total} cues.${reviews ? ` Needs review: ${reviews}.` : ' No warnings.'} Review meaning, names and terms.`));
      }
    }).catch((error) => { failed = true; if (generation === token) report(aiErrorMessage(error, en) + t(' Готовые реплики сохранены; непереведённые отмечены в частичном экспорте.', ' Completed cues are retained; unfinished cues are marked in partial exports.')); })
      .finally(() => {
        clearTimeout(timer); unlock(); if (lease === unlock) lease = null;
        if (generation === token) controller = null;
        render();
        if (generation === token && failed) body.dataset.toolState = edits.size ? 'partial-success' : 'error';
      });
  }
  const showSelected = bindFilePicker($('fileInput'), $('dropzone'), (files) => { if (files.length === 1) void readFile(files[0]); else report(t('Выберите один SRT/VTT.', 'Choose one SRT/VTT file.')); });
  $('translateBtn').onclick = translate;
  $('cancelBtn').onclick = () => { stop(); render(); report(t('Перевод отменён. Готовые реплики сохранены. Частичный экспорт явно отмечает непереведённые.', 'Translation cancelled. Completed cues are retained. Partial exports clearly mark unfinished cues.')); };
  function clear() { stop(); reading = false; parsed = null; originalFile = null; edits.clear(); onlyIssues = false; activeCueIndex = -1; $('onlyIssues').checked = false; rows(); resetPreview(); $('fileStatus').textContent = ''; report(''); render(); }
  $('clearAll').onclick = clear;
  for (const id of ['sourceLanguage', 'targetLanguage']) $(id).onchange = () => { stop(); edits.clear(); onlyIssues = false; activeCueIndex = -1; $('onlyIssues').checked = false; rows(); render(); void checkAvailability(); };
  $('exportFormat').onchange = () => { render(); $('formatNote').textContent = $('exportFormat').value === 'srt' && parsed?.format === 'vtt' ? t('SRT не сохраняет позиционирование VTT.', 'SRT does not retain VTT positioning settings.') : ''; };
  $('downloadBtn').onclick = () => { const data = exportData(); if (data) triggerDownload(new Blob([data.text], { type: 'text/plain;charset=utf-8' }), resultName()); };
  $('downloadOriginal').onclick = () => { if (originalFile) triggerDownload(originalFile, originalFile.name); };
  $('onlyIssues').onchange = () => { onlyIssues = $('onlyIssues').checked; rows(); render(); };
  $('loadMoreBtn').onclick = () => { appendChunk(); render(); };
  $('nextIssueBtn').onclick = goToNextIssue;
  $('previewVideoInput').onchange = () => { const file = $('previewVideoInput').files?.[0]; if (file) loadPreviewVideo(file); else resetPreview(); };
  const previewVideo = $('previewVideo');
  previewVideo.addEventListener('loadedmetadata', () => { $('previewStatus').textContent = t('Субтитры показываются по таймкодам. Нажмите Play, чтобы проверить темп и читаемость.', 'Subtitles follow the cue timestamps. Press Play to check pacing and readability.'); updatePreviewCaption(); });
  previewVideo.addEventListener('error', () => { if (previewUrl) $('previewStatus').textContent = t('Не удалось открыть видео. Попробуйте MP4 (H.264) или WebM.', 'Could not open this video. Try MP4 (H.264) or WebM.'); $('previewCaption').hidden = true; });
  for (const event of ['timeupdate', 'seeked', 'play', 'pause']) previewVideo.addEventListener(event, updatePreviewCaption);
  const currentOutput = () => { const data = exportData(); return data ? [{ blob: new Blob([data.text], { type: 'text/plain;charset=utf-8' }), filename: resultName(), kind: 'text', mime: 'text/plain' }] : []; };
  registerResultAction(currentOutput, {
    rename([name]) { customBase = name.slice(0, name.lastIndexOf('.')); },
  });
  bindOutputAction($('continueSync'), currentOutput, report);
  registerDestination(body, { hasInputs: () => Boolean(parsed), busy: () => busy(), report, acceptInputs: (files, { mode }) => { if (files.length !== 1 || (parsed && mode === 'add')) { report(t('Нужен один файл; при повторной передаче выберите замену.', 'One file is required; choose replacement when transferring again.')); return; } return readFile(files[0]); } });
  window.addEventListener('pagehide', clear);
  initLanguage(); render(); void checkAvailability();
}
