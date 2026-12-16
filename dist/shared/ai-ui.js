import { AIAdapter, MAX_AI_TEXT } from './ai-adapter.js';
import { serializeSubtitles } from './subtitles.js';
import { triggerDownload } from './image-tools.js';
import { acquireHeavyTask } from './heavy-task.js';
import { createSaveButton } from './files-action.js';
import { createRenameButton } from './files-ui.js';

export const AI_LANGUAGES = { ru: 'Русский', en: 'English', de: 'Deutsch', fr: 'Français', es: 'Español', ja: '日本語' };
export function element(tag, text = '', className = '') {
  const node = document.createElement(tag); node.textContent = text;
  if (className) node.className = className;
  return node;
}
export function aiErrorMessage(error, en) {
  const t = (ru, english) => en ? english : ru;
  const code = error?.code || error?.name;
  const messages = {
    unsupported: t('Эта функция недоступна в вашем браузере. Попробуйте браузер со встроенными локальными моделями на компьютере.', 'This feature is unavailable in your browser. Try a desktop browser with built-in local models.'),
    'same-language': t('Выберите разные языки для перевода.', 'Choose different source and target languages.'),
    empty: t('Добавьте текст или файл с текстом.', 'Add text or a file containing text.'),
    limit: t(`Слишком много текста. Оставьте не более ${MAX_AI_TEXT.toLocaleString('ru')} символов.`, `Too much text. Use no more than ${MAX_AI_TEXT.toLocaleString('en')} characters.`),
    quota: t('Текст не поместился в модель. Сократите документ и повторите.', 'The text exceeded the model context. Shorten the document and retry.'),
    language: t('Язык не определён уверенно. Выберите его вручную.', 'The language could not be detected confidently. Choose it manually.'),
    plan: t('Не удалось подобрать совместимые шаги. Уточните задачу или выберите инструмент в каталоге.', 'No compatible steps were found. Refine the request or choose a catalog tool.'),
    'empty-result': t('Модель вернула пустой результат. Попробуйте другой текст.', 'The model returned an empty result. Try different text.'),
    TimeoutError: t('Превышено время ожидания. Проверьте подключение для загрузки модели и повторите.', 'The operation timed out. Check your connection for the model download and retry.'),
    NotAllowedError: t('Браузер не разрешил загрузку модели. Вернитесь на вкладку и нажмите кнопку ещё раз.', 'The browser did not allow the model download. Return to this tab and click the button again.'),
    NotSupportedError: t('Выбранные языки или эта модель недоступны на устройстве.', 'The selected languages or model are unavailable on this device.'),
    QuotaExceededError: t('Недостаточно места в контексте модели. Сократите текст.', 'The model context is full. Shorten the text.'),
  };
  return messages[code] || t('Не удалось обработать текст. Проверьте свободное место и доступность модели в браузере, затем повторите.', 'Processing failed. Check free disk space and model availability in your browser, then retry.');
}

/** Owns its DOM and cancellation token, including while its page is detached. */
export function createAIBox(container, { en = false, title, experimental = false } = {}) {
  const t = (ru, english) => en ? english : ru;
  const root = element('section', '', 'ai-box');
  const heading = element('h3', title || t('Перевод и конспект', 'Translation and summary'));
  root.append(heading, element('p', experimental
    ? t('Экспериментальная функция. Проверьте результат перед использованием.', 'Experimental feature. Review the result before using it.')
    : t('Обработка на устройстве. Проверьте перевод и факты в конспекте.', 'Processed on your device. Review the translation and facts in the summary.'), 'ai-note'));
  root.append(element('p', t('При первом запуске браузер может скачать модели: нужны интернет, свободное место и время. Текст и изображения обрабатываются локально.', 'On first use, the browser may download models: internet, free disk space and time are needed. Text and images are processed locally.'), 'ai-note'));
  const controls = element('div', '', 'ai-controls');
  const actions = element('div', '', 'ai-actions');
  const status = element('p', '', 'ai-status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  const progress = element('progress'); progress.max = 1; progress.hidden = true;
  const cancel = element('button', t('Отменить', 'Cancel'), 'button button--ghost'); cancel.type = 'button'; cancel.hidden = true;
  const output = element('div', '', 'ai-result'); output.hidden = true;
  root.append(controls, actions, cancel, progress, status, output); container.append(root);
  const adapter = new AIAdapter();
  let generation = 0;
  let controller = null;
  let timer;
  const buttons = [];
  function invalidate() {
    generation += 1;
    delete root.dataset.toolState;
    controller?.abort(); controller = null; clearTimeout(timer);
    output.replaceChildren(); output.hidden = true;
    progress.hidden = true; cancel.hidden = true; status.textContent = '';
    buttons.forEach((button) => { button.disabled = true; });
  }
  cancel.addEventListener('click', () => {
    invalidate(); status.textContent = t('Операция отменена.', 'Operation cancelled.');
    root.dispatchEvent(new Event('ai-refresh'));
  });
  function button(label) {
    const node = element('button', label, 'button button--ghost'); node.type = 'button'; node.disabled = true;
    buttons.push(node); actions.append(node); return node;
  }
  function run(work, render) {
    let releaseHeavy;
    try { releaseHeavy = acquireHeavyTask('ai'); }
    catch { status.textContent = t('Во вкладке уже идёт тяжёлая обработка. Дождитесь её окончания или отмените её.', 'Another heavy task is running in this tab. Wait for it to finish or cancel it.'); return; }
    invalidate();
    const token = generation;
    const active = new AbortController(); controller = active;
    root.dataset.toolState = 'processing';
    timer = setTimeout(() => active.abort(new DOMException('timeout', 'TimeoutError')), 10 * 60 * 1000);
    cancel.hidden = false; progress.hidden = false; progress.removeAttribute('value');
    status.textContent = t('Подготавливаем модель…', 'Preparing the model…');
    const onProgress = ({ stage, progress: value }) => {
      if (token !== generation || active.signal.aborted) return;
      if (Number.isFinite(value)) progress.value = value;
      status.textContent = stage === 'download'
        ? t(`Загрузка модели: ${Math.round(value * 100)}%`, `Downloading model: ${Math.round(value * 100)}%`)
        : t('Обрабатываем…', 'Processing…');
    };
    // Invoke work synchronously from the click. No read/availability await here.
    let task;
    try { task = work({ signal: active.signal, onProgress }); } catch (error) { task = Promise.reject(error); }
    const aborted = new Promise((_, reject) => active.signal.addEventListener('abort', () => reject(active.signal.reason), { once: true }));
    Promise.race([task, aborted]).then((result) => {
      if (token !== generation || active.signal.aborted) return;
      render(result, output); output.hidden = false;
      root.dataset.toolState = 'success';
      status.textContent = t('Готово. Проверьте результат.', 'Ready. Review the result.');
    }).catch((error) => {
      if (token !== generation) return;
      root.dataset.toolState = 'error';
      status.textContent = aiErrorMessage(error, en);
    }).finally(() => {
      releaseHeavy();
      if (token !== generation) return;
      clearTimeout(timer); controller = null; cancel.hidden = true; progress.hidden = true;
      root.dispatchEvent(new Event('ai-refresh'));
    });
  }
  async function available(button, kind, options, enabled = true) {
    const token = generation;
    const availability = await adapter.availability(kind, options);
    if (token !== generation || controller) return;
    button.disabled = !enabled || availability === 'unavailable';
    button.title = availability === 'unavailable' ? aiErrorMessage({ code: 'unsupported' }, en) : '';
    if (availability === 'unavailable') status.textContent = t('Некоторые AI-функции недоступны в этом браузере или для выбранных языков. Обычная обработка файлов доступна.', 'Some AI features are unavailable in this browser or for the selected languages. Standard file tools remain available.');
  }
  function language(label, value) {
    const wrap = element('label', label);
    const select = element('select');
    for (const [code, name] of Object.entries(AI_LANGUAGES)) {
      const option = element('option', name); option.value = code; select.append(option);
    }
    select.value = value; wrap.append(select); controls.append(wrap); return select;
  }
  return { root, controls, actions, status, output, adapter, button, language, run, available, invalidate, busy: () => Boolean(controller) };
}

export function mountSubtitleAI(container, { en = false, getData } = {}) {
  const t = (ru, english) => en ? english : ru;
  const box = createAIBox(container, { en });
  const source = box.language(t('Язык текста', 'Text language'), en ? 'en' : 'ru');
  const target = box.language(t('Язык результата', 'Result language'), en ? 'ru' : 'en');
  box.controls.append(element('p', t('Для конспекта русского текста используется перевод через английский. Таймкоды перевода сохраняются.', 'Russian summaries use English as an intermediate language. Translation preserves timestamps.'), 'ai-note'));
  const translate = box.button(t('Перевести субтитры', 'Translate subtitles'));
  const summary = box.button(t('Создать конспект', 'Create summary'));
  const summaryLength = addSummaryLength(box.controls, en);
  let signature = '';
  const options = () => ({ sourceLanguage: source.value, targetLanguage: target.value, summaryLength: summaryLength.value });
  function refresh() {
    const data = getData(); const enabled = Boolean(data?.parsed?.cues.length);
    box.available(translate, 'translate', options(), enabled && source.value !== target.value);
    box.available(summary, 'summary', options(), enabled || Boolean(data?.text?.trim()));
  }
  function update() {
    const data = getData();
    const next = data ? `${data.name}:${data.parsed ? serializeSubtitles(data.parsed) : data.text}` : '';
    if (next !== signature) { signature = next; box.invalidate(); refresh(); }
  }
  for (const select of [source, target, summaryLength]) select.addEventListener('change', () => { box.invalidate(); refresh(); });
  box.root.addEventListener('ai-refresh', refresh);
  translate.addEventListener('click', () => {
    const data = getData(); if (!data?.parsed) return;
    const config = options();
    box.run((runtime) => box.adapter.translateSubtitles(data.parsed, { ...config, ...runtime }), (parsed, output) => {
      const text = serializeSubtitles(parsed);
      renderText(output, text, config.targetLanguage);
      const fileName = `${safeBase(data.name)}-${config.targetLanguage}.${parsed.format}`;
      appendTextDownload(output, text, fileName, en, t('Скачать перевод', 'Download translation'));
    });
  });
  summary.addEventListener('click', () => {
    const data = getData(); if (!data) return;
    const config = options();
    box.run((runtime) => box.adapter.summarize(data.text ?? data.parsed.cues.map((cue) => cue.text.replace(/<[^>]*>/g, '')).join('\n'), { ...config, ...runtime }), (text, output) => {
      renderEditableSummary(output, text, config.targetLanguage, `${safeBase(data.name)}-summary`, en);
    });
  });
  refresh(); return { update, invalidate: () => { signature = ''; box.invalidate(); refresh(); } };
}
export function safeBase(name) { return String(name || 'document').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').slice(0, 80) || 'document'; }
export function renderText(output, text, language) {
  const pre = element('pre', text, 'ai-text'); pre.lang = language; output.append(pre);
}
export function addSummaryLength(container, en) {
  const label = element('label', en ? 'Summary length' : 'Краткость конспекта');
  const select = element('select'); select.dataset.summaryLength = '';
  for (const [value, ru, english] of [['short', 'Коротко', 'Short'], ['medium', 'Средне', 'Medium'], ['long', 'Подробно', 'Detailed']]) { const option = element('option', en ? english : ru); option.value = value; select.append(option); }
  select.value = 'medium'; label.append(select); container.append(label); return select;
}
export function renderEditableSummary(output, text, language, name, en) {
  const label = element('label', en ? 'Summary — review and edit' : 'Конспект — проверьте и исправьте');
  const editor = element('textarea', text, 'ai-text ai-editor'); editor.value = text; editor.lang = language; editor.rows = 10; label.append(editor); output.append(label);
  output.append(element('p', en ? 'Generated summaries may contain errors. Check names, numbers and conclusions against the original. This is not a verified meeting record.' : 'В конспекте могут быть ошибки. Сверьте имена, числа и выводы с исходником. Это не проверенный протокол.', 'ai-note'));
  const copy = element('button', en ? 'Copy summary' : 'Копировать конспект', 'button button--ghost'); copy.type = 'button';
  copy.onclick = async () => { try { await navigator.clipboard.writeText(editor.value); copy.textContent = en ? 'Copied' : 'Скопировано'; } catch { editor.focus(); editor.select(); copy.textContent = en ? 'Press Ctrl+C' : 'Нажмите Ctrl+C'; } }; output.append(copy);
  const save = createSaveButton(() => [{ blob: new Blob([editor.value], { type: 'text/plain;charset=utf-8' }), filename: `${name}.txt`, kind: 'text', mime: 'text/plain' }]);
  output.append(createRenameButton(() => [name + '.txt'], ([filename]) => {
    name = filename.slice(0, -4);
    save.resetSaveState();
  }));
  for (const extension of ['txt', 'md']) {
    const button = element('button', en ? `Download ${extension.toUpperCase()}` : `Скачать ${extension.toUpperCase()}`, 'button button--ghost'); button.type = 'button';
    button.onclick = () => triggerDownload(new Blob([editor.value], { type: 'text/plain;charset=utf-8' }), `${name}.${extension}`); output.append(button);
  }
  editor.addEventListener('input', () => save.resetSaveState?.());
  output.append(save);
}
export function appendTextDownload(output, text, name, en, label = '') {
  const button = element('button', label || (en ? 'Download TXT' : 'Скачать TXT'), label ? 'button button--primary' : 'button button--ghost');
  button.type = 'button';
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  button.onclick = () => triggerDownload(blob, name);
  const save = createSaveButton(() => [{ blob, filename: name, kind: 'text', mime: 'text/plain' }]);
  const rename = createRenameButton(() => [name], ([filename]) => {
    name = filename;
    save.resetSaveState();
  });
  output.append(rename, button, save);
  return () => name;
}
