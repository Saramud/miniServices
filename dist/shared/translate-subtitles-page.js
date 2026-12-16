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
import { subtitleEditorExport, validCueText, cueReadingWarning, MAX_TRANSLATION_CUES, MAX_TRANSLATION_BYTES } from './translation-editor.js';

if (isActiveView(import.meta.url)) {
  const body = document.body, en = document.documentElement.lang === 'en', t = (ru, english) => en ? english : ru, $ = (id) => body.querySelector(`#${id}`);
  const adapter = new AIAdapter();
  let parsed, originalFile, filename = 'subtitles.srt', edits = new Map(), controller, lease, token = 0, available = false, reading = false, capabilityToken = 0;
  const report = (message) => { $('processStatus').textContent = message; };
  const config = () => ({ sourceLanguage: $('sourceLanguage').value, targetLanguage: $('targetLanguage').value });
  const stop = () => { token++; controller?.abort(); controller = null; };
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
    $('translateBtn').disabled = !parsed || !available || Boolean(controller || lease || reading); $('translateBtn').hidden = Boolean(controller); $('cancelBtn').hidden = !controller; $('processProgress').hidden = !controller;
    const validExport = Boolean(exportData());
    $('downloadBtn').disabled = !validExport || Boolean(controller); $('downloadOriginal').disabled = !originalFile;
    for (const id of ['sourceLanguage', 'targetLanguage', 'exportFormat']) $(id).disabled = Boolean(controller);
    const textCount = parsed?.cues.filter((cue) => cue.text.trim()).length || 0;
    $('resultMeta').textContent = parsed ? t(`Реплик: ${parsed.cues.length}. Переведено или отредактировано: ${edits.size} из ${textCount}. Таймкоды остаются исходными.`, `Cues: ${parsed.cues.length}. Translated or edited: ${edits.size} of ${textCount}. Timestamps remain unchanged.`) : '';
    $('continueSync').hidden = !validExport || Boolean(controller);
  }
  async function checkAvailability() {
    const generation = ++capabilityToken;
    const value = await adapter.availability('translate', config());
    if (generation !== capabilityToken) return;
    available = value !== 'unavailable' && $('sourceLanguage').value !== $('targetLanguage').value;
    $('availabilityStatus').textContent = available ? t('Перевод доступен. При первом запуске браузер может скачать языковые модели.', 'Translation is available. The browser may download language models on first use.') : t('Автоматический перевод недоступен в этом браузере или для выбранной пары. Можно редактировать вручную и скачать исходник.', 'Automatic translation is unavailable in this browser or for this language pair. You can edit manually and download the original.'); render();
  }
  function rows() {
    $('translationRows').replaceChildren(); if (!parsed) return;
    parsed.cues.forEach((cue, index) => {
      const row = element('div', '', 'translation-row');
      const source = element('div'); source.append(element('strong', `${index + 1} · ${formatTimecode(cue.startMs)} → ${formatTimecode(cue.endMs)}`), element('pre', cue.text, 'translation-source'));
      const label = element('label', t(`Перевод реплики ${index + 1}`, `Translation of cue ${index + 1}`));
      const input = element('textarea'); input.rows = Math.max(2, cue.textLines.length); input.value = edits.get(index) ?? cue.text; input.dataset.cue = String(index); input.spellcheck = false;
      const state = element('p', '', 'help'); state.id = `cueState${index}`; input.setAttribute('aria-describedby', state.id);
      function updateState() {
        const valid = validCueText(input.value); input.setAttribute('aria-invalid', String(!valid));
        state.textContent = !valid ? t('Уберите пустые строки внутри реплики: в SRT/VTT они разделяют реплики. Обычные переносы строк допустимы.', 'Remove blank lines inside this cue: SRT/VTT treat them as cue separators. Regular line breaks are allowed.') : edits.has(index) ? (cueReadingWarning(cue, input.value) ? t('Длинный перевод: проверьте читаемость. Время не меняется.', 'Long translation: check readability. Timing is unchanged.') : t('Готово / отредактировано', 'Translated / edited')) : cue.text.trim() ? t('Исходный текст — ещё не переведено', 'Original text — not translated yet') : t('Пустая реплика', 'Empty cue');
      }
      input.oninput = () => { stop(); edits.set(index, input.value); updateState(); render(); };
      label.append(input); const target = element('div'); target.append(label, state); row.append(source, target); $('translationRows').append(row); updateState();
      row.updateTranslation = (text) => { input.value = text; updateState(); };
    });
  }
  async function readFile(file) {
    stop(); const generation = token; reading = true; parsed = null; originalFile = null; edits.clear(); rows(); render();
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
    stop(); edits.clear(); rows(); const generation = token, active = new AbortController(); controller = active; const unlock = lease; render(); report(t('Подготовка переводчика…', 'Preparing the translator…'));
    const timer = setTimeout(() => active.abort(new DOMException('timeout', 'TimeoutError')), 600000);
    // Called before any await, preserving browser user activation.
    let task, failed = false;
    const onProgress = ({ progress }) => {
      if (generation === token && !active.signal.aborted) $('processProgress').value = progress;
    };
    try { task = adapter.translateSubtitleCues(parsed, { ...config(), signal: active.signal, onProgress, onCue: (index, cue) => {
      if (generation !== token || active.signal.aborted) return; if (parsed.cues[index].text.trim()) edits.set(index, cue.text);
      $('translationRows').children[index].updateTranslation(cue.text); render(); report(t(`Переведено ${index + 1} из ${parsed.cues.length}…`, `Translated ${index + 1} of ${parsed.cues.length}…`));
    } }); } catch (error) { task = Promise.reject(error); }
    const aborted = new Promise((_, reject) => active.signal.addEventListener('abort', () => reject(active.signal.reason), { once: true }));
    Promise.race([task, aborted]).then(() => { if (generation === token) report(t('Перевод готов. Проверьте текст и читаемость.', 'Translation ready. Review the text and readability.')); })
      .catch((error) => { failed = true; if (generation === token) report(aiErrorMessage(error, en) + t(' Готовые реплики сохранены; непереведённые отмечены в частичном экспорте.', ' Completed cues are retained; unfinished cues are marked in partial exports.')); })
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
  function clear() { stop(); reading = false; parsed = null; originalFile = null; edits.clear(); rows(); $('fileStatus').textContent = ''; report(''); render(); }
  $('clearAll').onclick = clear;
  for (const id of ['sourceLanguage', 'targetLanguage']) $(id).onchange = () => { stop(); edits.clear(); rows(); render(); void checkAvailability(); };
  $('exportFormat').onchange = () => { render(); $('formatNote').textContent = $('exportFormat').value === 'srt' && parsed?.format === 'vtt' ? t('SRT не сохраняет позиционирование VTT.', 'SRT does not retain VTT positioning settings.') : ''; };
  $('downloadBtn').onclick = () => { const data = exportData(); if (data) triggerDownload(new Blob([data.text], { type: 'text/plain;charset=utf-8' }), resultName()); };
  $('downloadOriginal').onclick = () => { if (originalFile) triggerDownload(originalFile, originalFile.name); };
  const currentOutput = () => { const data = exportData(); return data ? [{ blob: new Blob([data.text], { type: 'text/plain;charset=utf-8' }), filename: resultName(), kind: 'text', mime: 'text/plain' }] : []; };
  registerResultAction(currentOutput, {
    rename([name]) { customBase = name.slice(0, name.lastIndexOf('.')); },
  });
  bindOutputAction($('continueSync'), currentOutput, report);
  registerDestination(body, { hasInputs: () => Boolean(parsed), busy: () => Boolean(controller || lease || reading), report, acceptInputs: (files, { mode }) => { if (files.length !== 1 || (parsed && mode === 'add')) { report(t('Нужен один файл; при повторной передаче выберите замену.', 'One file is required; choose replacement when transferring again.')); return; } return readFile(files[0]); } });
  window.addEventListener('pagehide', clear);
  initLanguage(); render(); void checkAvailability();
}
