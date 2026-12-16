import { initLanguage } from './lang.js';
import { isActiveView } from './nav-guard.js';
import { bindFilePicker, setToolState } from './tool-ui.js';
import { registerDestination, bindOutputAction } from './handoff.js';
import { openPdfPreview } from './pdf-preview.js';
import { MAX_AI_TEXT } from './ai-adapter.js';
import { createAIBox, element, renderText, renderEditableSummary, addSummaryLength, appendTextDownload, safeBase, aiErrorMessage } from './ai-ui.js';
import { exportTextPdf } from './ai-pdf-export.js';
import { triggerDownload } from './image-tools.js';
import { createSaveButton } from './files-action.js';
import { createRenameButton } from './files-ui.js';

if (isActiveView(import.meta.url)) {
  const body = document.body;
  const en = document.documentElement.lang === 'en';
  const t = (ru, english) => en ? english : ru;
  const $ = (id) => body.querySelector(`#${id}`);
  const input = $('fileInput'), textarea = $('documentText'), status = $('fileStatus');
  const mode = body.dataset.aiMode;
  let pages = [], filename = 'document.txt', readToken = 0, reading = false, preview = null;
  let sourceFile;
  const search = element('input'); search.type = 'search'; search.placeholder = t('Найти в исходном документе', 'Find in the source document');
  const searchLabel = element('label', t('Поиск по исходнику', 'Search the source'), 'ai-source-search'); searchLabel.append(search);
  const matches = element('div', '', 'ai-source-matches'); matches.setAttribute('role', 'status');
  (textarea.closest('.ai-pdf-paste') || textarea).after(searchLabel, matches);
  search.oninput = () => {
    matches.replaceChildren(); const query = search.value.trim().toLocaleLowerCase(); if (!query) return;
    let count = 0;
    pages.forEach((text, index) => {
      const position = text.toLocaleLowerCase().indexOf(query); if (position < 0) return; count++;
      if (count <= 20) matches.append(element('p', `${t('Страница', 'Page')} ${index + 1}: …${text.slice(Math.max(0, position - 60), position + query.length + 100)}…`));
    });
    if (!count) matches.append(element('p', t('В исходном тексте не найдено.', 'Not found in the source text.')));
  };
  const ocrLink = element('a', t('Распознать скан PDF', 'Recognize a scanned PDF'), 'button button--ghost');
  ocrLink.href = new URL(en ? '../en/pdf-to-text/' : '../pdf-v-tekst/', import.meta.url).href; ocrLink.hidden = true; status.after(ocrLink);
  bindOutputAction(ocrLink, () => sourceFile ? [{ blob: sourceFile, filename: sourceFile.name, kind: 'pdf', mime: 'application/pdf' }] : [], (message) => { status.textContent = message; });
  const box = createAIBox($('aiResult'), { en, title: t('Языки и обработка', 'Languages and processing') });
  const source = box.language(t('Язык документа', 'Document language'), en ? 'en' : 'ru');
  const target = box.language(t('Язык результата', 'Result language'), en ? (mode === 'summary' ? 'en' : 'ru') : (mode === 'summary' ? 'ru' : 'en'));
  const detect = box.button(t('Определить язык', 'Detect language'));
  const summaryLength = mode === 'summary' ? addSummaryLength(box.controls, en) : null;
  const action = box.button(mode === 'summary' ? t('Создать конспект', 'Create summary') : t('Перевести текст', 'Translate text'));
  action.classList.replace('button--ghost', 'button--primary');
  box.controls.append(element('p', t('Конспект русского текста создаётся через английский. Перевод PDF сохраняет порядок страниц, но не исходную вёрстку.', 'Russian summaries use English as an intermediate language. PDF translation preserves page order, but reflows the layout.'), 'ai-note'));
  const options = () => ({ sourceLanguage: source.value, targetLanguage: target.value, summaryLength: summaryLength?.value || 'medium' });
  function refresh() {
    showSelected(pages.some((page) => page.trim()));
    const ready = !reading && pages.some((page) => page.trim()) && pages.join('\n').length <= MAX_AI_TEXT;
    box.available(action, mode === 'summary' ? 'summary' : 'translate', options(), ready && (mode === 'summary' || source.value !== target.value));
    box.available(detect, 'detect', {}, ready);
  }
  function invalidate() { box.invalidate(); refresh(); }
  box.root.addEventListener('ai-refresh', refresh);
  source.addEventListener('change', invalidate); target.addEventListener('change', invalidate);
  summaryLength?.addEventListener('change', invalidate);
  const showSelected = bindFilePicker(input, $('dropzone'), ([file]) => readFile(file));
  initLanguage();
  async function readFile(file) {
    if (!file) return;
    const token = ++readToken;
    const old = preview; preview = null; old?.destroy();
    box.invalidate(); pages = []; textarea.value = ''; reading = true;
    filename = file.name; status.textContent = t('Читаем документ…', 'Reading document…');
    sourceFile = file; ocrLink.hidden = /\.txt$/i.test(file.name); search.value = ''; matches.replaceChildren();
    setToolState($('dropzone'), { hasFile: true, processing: true });
    let active;
    try {
      if (file.size > 25 * 1024 ** 2) throw new Error('file-limit');
      if (/\.txt$/i.test(file.name)) {
        if (file.size > MAX_AI_TEXT * 4) throw new Error('text-limit');
        const text = await file.text();
        if (token !== readToken) return;
        pages = [text];
      } else {
        active = await openPdfPreview(file);
        if (token !== readToken) return;
        preview = active;
        if (active.pageCount > 200) throw new Error('page-limit');
        const extracted = [];
        let length = 0;
        for (let page = 1; page <= active.pageCount; page += 1) {
          const text = await active.getText(page);
          if (token !== readToken) return;
          length += text.length;
          if (length > MAX_AI_TEXT) throw new Error('text-limit');
          extracted.push(text);
          status.textContent = t(`Читаем страницу ${page} из ${active.pageCount}…`, `Reading page ${page} of ${active.pageCount}…`);
        }
        pages = extracted;
      }
      if (!pages.some((text) => text.trim())) throw new Error('scan');
      if (pages.join('\n').length > MAX_AI_TEXT) throw new Error('text-limit');
      // The textarea is a preview until edited. Editing intentionally makes a
      // single text document; untouched PDF data keeps its source page boundaries.
      textarea.value = pages.join('\n\n');
      const empty = pages.filter((text) => !text.trim()).length;
      status.textContent = t(`Открыт ${file.name}. Страниц: ${pages.length}. Символов: ${pages.join('\n').length}.`, `Opened ${file.name}. Pages: ${pages.length}. Characters: ${pages.join('\n').length}.`) +
        (empty ? t(` Без текста: ${empty}. Изображения не распознаются.`, ` Without text: ${empty}. Images are not OCR-processed.`) : '');
    } catch (error) {
      if (token !== readToken) return;
      pages = [];
      const messages = {
        permissions: t('В этом PDF запрещено копирование текста.', 'This PDF restricts copying text.'),
        scan: t('В документе нет текстового слоя. Для сканов сначала выполните OCR; распознавание сканов здесь не подключено.', 'This document has no text layer. Run OCR on scans first; scan recognition is not included here.'),
        'file-limit': t('Выберите файл до 25 МиБ.', 'Choose a file up to 25 MiB.'),
        'page-limit': t('Выберите PDF до 200 страниц.', 'Choose a PDF with up to 200 pages.'),
        'text-limit': aiErrorMessage({ code: 'limit' }, en),
      };
      status.textContent = messages[error.message] || t('Не удалось открыть PDF. Проверьте файл и снимите пароль, если он установлен.', 'Could not open this PDF. Check the file and remove its password if needed.');
    } finally {
      await active?.destroy();
      if (token === readToken) { preview = null; reading = false; setToolState($('dropzone'), { hasFile: pages.length > 0 }); refresh(); }
    }
  }
  textarea.addEventListener('input', () => {
    ++readToken; preview?.destroy(); preview = null; reading = false;
    pages = [textarea.value]; filename = 'document.txt';
    status.textContent = textarea.value.length > MAX_AI_TEXT ? aiErrorMessage({ code: 'limit' }, en) : t(`Символов: ${textarea.value.length}`, `Characters: ${textarea.value.length}`);
    setToolState($('dropzone'), { hasFile: Boolean(textarea.value.trim()) }); invalidate();
  });
  $('clearAll').addEventListener('click', () => {
    ++readToken; preview?.destroy(); preview = null; reading = false; pages = []; sourceFile = null; ocrLink.hidden = true; search.value = ''; matches.replaceChildren(); input.value = ''; textarea.value = ''; status.textContent = '';
    setToolState($('dropzone'), { hasFile: false }); invalidate(); input.focus();
  });
  detect.addEventListener('click', () => {
    box.run((runtime) => box.adapter.detect(pages.join('\n'), runtime), (language, output) => {
      if ([...source.options].some((option) => option.value === language)) {
        source.value = language; output.append(element('p', t(`Определён язык: ${language}.`, `Detected language: ${language}.`)));
      } else output.append(element('p', t(`Определён язык ${language}, он отсутствует в списке.`, `Detected ${language}, which is not in the language list.`)));
    });
  });
  action.addEventListener('click', () => {
    const snapshot = [...pages], config = options(), name = safeBase(filename);
    box.run((runtime) => mode === 'summary'
      ? box.adapter.summarize(snapshot.join('\n\n'), { ...config, ...runtime })
      : box.adapter.translateSegments(snapshot, { ...config, ...runtime }), (result, output) => {
      const text = Array.isArray(result) ? result.map((page, index) => `${t('Страница', 'Page')} ${index + 1}\n${page}`).join('\n\n') : result;
      if (mode === 'summary') {
        renderEditableSummary(output, text, config.targetLanguage, `${name}-summary-${config.targetLanguage}`, en);
      } else {
        renderText(output, text, config.targetLanguage);
        const textName = appendTextDownload(output, text, `${name}-${mode}-${config.targetLanguage}.txt`, en);
        const pdf = element('button', t('Скачать PDF перевода', 'Download translated PDF'), 'button button--primary'); pdf.type = 'button';
        const note = element('p', t('PDF содержит заново набранные страницы как изображения. Исходная вёрстка, ссылки и выделяемый текст не сохраняются; для текста скачайте TXT.', 'The PDF contains reflowed pages as images. Original layout, links and selectable text are not preserved; download TXT for text.'), 'ai-note');
        const generationPages = [...result];
        pdf.addEventListener('click', () => {
          box.run((runtime) => exportTextPdf(generationPages, { ...runtime, title: name }), (blob, targetOutput) => {
            const retry = element('button', t('Скачать PDF', 'Download PDF'), 'button button--primary'); retry.type = 'button';
            let pdfName = textName().slice(0, -4) + '.pdf';
            retry.onclick = () => triggerDownload(blob, pdfName);
            const save = createSaveButton(() => [{ blob, filename: pdfName, kind: 'pdf', mime: 'application/pdf' }]);
            targetOutput.append(createRenameButton(() => [pdfName], ([filename]) => {
              pdfName = filename;
              save.resetSaveState();
            }), retry, save);
            appendTextDownload(targetOutput, text, textName(), en);
            triggerDownload(blob, pdfName);
          });
        });
        output.append(pdf, note);
      }
    });
  });
  registerDestination(body, { hasInputs: () => pages.length > 0, busy: () => reading || box.busy(), report: (message) => { status.textContent = message; },
    acceptInputs: async (files, { mode }) => {
      if (files.length !== 1) {
        status.textContent = t('Этот инструмент принимает один документ. Передайте один PDF или скачайте нужный файл и выберите его здесь.', 'This tool accepts one document. Transfer one PDF, or download the file you need and select it here.');
        return;
      }
      if (mode === 'add' && pages.length) {
        status.textContent = t('Здесь уже есть документ. Повторите передачу и выберите «Заменить».', 'There is already a document here. Transfer it again and choose Replace files.');
        return;
      }
      showSelected(true); await readFile(files[0]);
    } });
  refresh();
}
