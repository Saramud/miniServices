import { initLanguage } from '../shared/lang.js';
import { plural, triggerDownload } from '../shared/image-tools.js';
import {
  SubtitleError,
  cuePreview,
  formatTimecode,
  parseSubtitles,
  parseTimestamp,
  serializeSubtitles,
  transformSubtitles,
} from '../shared/subtitles.js';
import { isActiveView } from '../shared/nav-guard.js';

if (isActiveView(import.meta.url)) {

const IS_EN = String(document.documentElement.lang || 'ru')
  .toLowerCase()
  .startsWith('en');
const t = (ru, en) => (IS_EN ? en : ru);

const $ = (id) => document.getElementById(id);

const el = {
  fileInput: $('fileInput'),
  dropzone: $('dropzone'),
  exampleBtn: $('exampleBtn'),
  fileStatus: $('fileStatus'),
  fileError: $('fileError'),
  modeShift: $('modeShift'),
  modeTwoPoint: $('modeTwoPoint'),
  shiftWrap: $('shiftWrap'),
  shiftSeconds: $('shiftSeconds'),
  shiftError: $('shiftError'),
  twoPointWrap: $('twoPointWrap'),
  anchorA: $('anchorA'),
  targetA: $('targetA'),
  anchorB: $('anchorB'),
  targetB: $('targetB'),
  anchorError: $('anchorError'),
  exportFormat: document.querySelectorAll('input[name="exportFormat"]'),
  formatNote: $('formatNote'),
  subtitleStatus: $('subtitleStatus'),
  processedOut: $('processedOut'),
  processedSub: $('processedSub'),
  excludedOut: $('excludedOut'),
  excludedSub: $('excludedSub'),
  tableWrap: $('tableWrap'),
  tableBody: $('tableBody'),
  tableNote: $('tableNote'),
  tableEmpty: $('tableEmpty'),
  downloadBtn: $('downloadBtn'),
  downloadLabel: $('downloadLabel'),
  downloadStatus: $('downloadStatus'),
  downloadError: $('downloadError'),
};

// The page body can be detached while recomputing finishes. Bind the file
// state to the body this module owns, not the currently displayed document.
const pageBody = el.dropzone.closest('body');

const state = {
  sourceName: '',
  sourceFormat: '',
  parsed: null,
  transformed: null,
  output: '',
  outputFormat: '',
  fileName: '',
  readToken: 0,
};

init();

function init() {
  initLanguage();
  el.fileInput.addEventListener('change', (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) readFile(file);
  });
  el.exampleBtn.addEventListener('click', loadExample);
  $('clearAll')?.addEventListener('click', clearAll);
  el.downloadBtn.addEventListener('click', download);

  document.querySelectorAll('input[name="mode"]').forEach((input) => {
    input.addEventListener('change', updateMode);
  });
  el.shiftSeconds.addEventListener('input', recompute);
  document.querySelectorAll('input[name="exportFormat"]').forEach((input) => {
    input.addEventListener('change', recompute);
  });
  el.anchorA.addEventListener('change', recompute);
  el.anchorB.addEventListener('change', recompute);
  el.targetA.addEventListener('input', recompute);
  el.targetB.addEventListener('input', recompute);

  el.dropzone.addEventListener('dragenter', onDragEnter);
  el.dropzone.addEventListener('dragover', onDragEnter);
  el.dropzone.addEventListener('dragleave', onDragLeave);
  el.dropzone.addEventListener('dragend', onDragLeave);
  el.dropzone.addEventListener('drop', onDrop);

  updateMode();
  renderAll();
}

function onDragEnter(event) {
  event.preventDefault();
  event.stopPropagation();
  el.dropzone.classList.add('is-dragging');
}

function onDragLeave(event) {
  event.preventDefault();
  event.stopPropagation();
  if (event.relatedTarget && el.dropzone.contains(event.relatedTarget)) return;
  el.dropzone.classList.remove('is-dragging');
}

function onDrop(event) {
  event.preventDefault();
  event.stopPropagation();
  el.dropzone.classList.remove('is-dragging');
  const file = event.dataTransfer?.files?.[0];
  if (file) readFile(file);
}

async function readFile(file) {
  const token = ++state.readToken;
  clearFileError();
  clearDownloadError();
  setFileStatus(t('Читаем файл…', 'Reading the file…'));
  setDownloadStatus('');

  try {
    const text = await file.text();
    if (token !== state.readToken) return;
    loadText(text, file.name);
  } catch {
    if (token !== state.readToken) return;
    failParse(
      t(
        'Не удалось прочитать файл. Убедитесь, что это SRT или VTT в UTF-8, и выберите его снова.',
        'The file could not be read. Make sure it is a UTF-8 SRT or VTT file and choose it again.',
      ),
    );
  }
}

function loadText(text, name) {
  clearFileError();
  clearDownloadError();
  try {
    const parsed = parseSubtitles(text, { format: name });
    if (!parsed.cues.length) {
      failParse(
        t(
          'В файле не найдено ни одной реплики. Проверьте, что у каждой есть строка времени вида 00:00:01,000 --> 00:00:02,000, и выберите файл снова.',
          'No cues were found. Check that every cue has a timing line such as 00:00:01.000 --> 00:00:02.000 and choose the file again.',
        ),
      );
      return;
    }

    state.sourceName = name || '';
    state.sourceFormat = parsed.format;
    state.parsed = parsed;
    state.transformed = null;
    state.output = '';
    state.outputFormat = '';

    for (const input of el.exportFormat) {
      if (input.value === parsed.format) {
        input.checked = true;
        break;
      }
    }

    populateAnchors(parsed.cues);
    recompute();
    if (state.transformed) {
      setFileStatus(
        t(
          `Файл открыт: ${parsed.format.toUpperCase()}, реплик — ${parsed.cues.length}.`,
          `File opened: ${parsed.format.toUpperCase()}, ${parsed.cues.length} ${plural(
            parsed.cues.length,
            'cue',
            'cues',
            'cues',
          )}.`,
        ),
        'is-success',
      );
    }
  } catch (error) {
    failParse(parseErrorMessage(error));
  }
}

function populateAnchors(cues) {
  const options = cues.map((cue, index) => {
    const option = document.createElement('option');
    option.value = String(index);
    option.textContent = t(
      `${index + 1}. ${formatTimecode(cue.startMs, 'vtt')} · ${cuePreview(cue, 34)}`,
      `${index + 1}. ${formatTimecode(cue.startMs, 'vtt')} · ${cuePreview(cue, 34)}`,
    );
    return option;
  });

  el.anchorA.replaceChildren(...options.map((option) => option.cloneNode(true)));
  el.anchorB.replaceChildren(...options);

  el.anchorA.value = '0';
  if (cues.length > 1) {
    el.anchorB.value = String(cues.length - 1);
  } else {
    el.anchorB.value = '0';
  }
  el.targetA.value = formatTimecode(cues[0].startMs, 'vtt');
  el.targetB.value = formatTimecode(cues[cues.length - 1].startMs, 'vtt');
}

function updateMode() {
  const twoPoint = el.modeTwoPoint.checked;
  el.shiftWrap.hidden = twoPoint;
  el.twoPointWrap.hidden = !twoPoint;
  recompute();
}

function recompute() {
  clearAnchorError();
  clearShiftError();
  state.transformed = null;
  state.output = '';
  state.outputFormat = '';
  clearDownloadError();
  setDownloadStatus('');

  if (!state.parsed) {
    renderAll();
    return;
  }

  const targetFormat = checkedExportFormat();
  updateFormatNote(targetFormat);

  let transformed;
  try {
    if (el.modeTwoPoint.checked) {
      const anchors = [
        {
          index: Number(el.anchorA.value),
          targetMs: parseTarget(el.targetA.value, el.targetA),
        },
        {
          index: Number(el.anchorB.value),
          targetMs: parseTarget(el.targetB.value, el.targetB),
        },
      ];
      transformed = transformSubtitles(state.parsed.cues, {
        mode: 'twoPoint',
        anchors,
      });
    } else {
      const seconds = parseNumber(el.shiftSeconds.value);
      if (!Number.isFinite(seconds)) {
        showShiftError(
          t(
            'Введите число секунд, например −1,5 или 2. Допустимы оба разделителя.',
            'Enter a number of seconds, for example -1.5 or 2. Both decimal separators are accepted.',
          ),
        );
        el.shiftSeconds.setAttribute('aria-invalid', 'true');
        renderAll();
        return;
      }
      transformed = transformSubtitles(state.parsed.cues, {
        mode: 'shift',
        shiftSeconds: seconds,
      });
    }
  } catch (error) {
    const message = transformErrorMessage(error);
    if (el.modeTwoPoint.checked) {
      showAnchorError(message);
      el.anchorA.setAttribute('aria-invalid', 'true');
      el.anchorB.setAttribute('aria-invalid', 'true');
    } else {
      showShiftError(message);
      el.shiftSeconds.setAttribute('aria-invalid', 'true');
    }
    setFileStatus('');
    renderAll();
    return;
  }

  state.transformed = transformed;
  state.outputFormat = targetFormat;
  state.output = serializeSubtitles(
    { format: state.sourceFormat, header: state.parsed.header, cues: transformed.cues },
    targetFormat,
  );
  state.fileName = buildFileName(targetFormat);

  setFileStatus('');
  renderAll();
}

function parseTarget(value, input) {
  const raw = String(value || '').trim();
  if (!raw) {
    throw new SubtitleError('targetEmpty');
  }
  try {
    return parseTimestamp(raw);
  } catch {
    throw new SubtitleError('targetFormat', { line: 0, detail: raw });
  } finally {
    input.removeAttribute('aria-invalid');
  }
}

function parseNumber(value) {
  const normalized = String(value).trim().replace(',', '.');
  if (!normalized) return Number.NaN;
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(normalized)) return Number.NaN;
  return Number(normalized);
}

function parseErrorMessage(error) {
  if (!(error instanceof SubtitleError)) {
    return t(
      'Не удалось разобрать файл. Проверьте формат SRT или VTT и выберите его снова.',
      'The file could not be parsed. Check the SRT or VTT format and choose it again.',
    );
  }
  if (error.code === 'vttHeader') {
    return t(
      'Файл VTT должен начинаться со строки WEBVTT. Добавьте её в начало или пересохраните файл.',
      'A VTT file must start with a WEBVTT line. Add it at the top or save the file again.',
    );
  }
  if (error.code === 'timingMissing') {
    return t(
      `Строка ${error.line}: после номера реплики нет строки времени. Добавьте строку вида 00:00:01,000 --> 00:00:02,000.`,
      `Line ${error.line}: the timing line is missing after the cue number. Add a line such as 00:00:01.000 --> 00:00:02.000.`,
    );
  }
  if (error.code === 'timing' || error.code === 'time') {
    return t(
      `Строка ${error.line}: неверный таймкод. Используйте 00:00:01,000 --> 00:00:02,000 для SRT или 00:00:01.000 --> 00:00:02.000 для VTT.`,
      `Line ${error.line}: invalid timecode. Use 00:00:01,000 --> 00:00:02,000 for SRT or 00:00:01.000 --> 00:00:02.000 for VTT.`,
    );
  }
  if (error.code === 'timingOrder') {
    return t(
      `Строка ${error.line}: конец реплики должен быть позже начала.`,
      `Line ${error.line}: the cue end must be later than its start.`,
    );
  }
  return t(
    'Не удалось разобрать файл. Проверьте таймкоды и выберите его снова.',
    'The file could not be parsed. Check the timecodes and choose it again.',
  );
}

function transformErrorMessage(error) {
  if (!(error instanceof SubtitleError)) {
    return t(
      'Не удалось применить настройки. Проверьте значения и попробуйте снова.',
      'The settings could not be applied. Check the values and try again.',
    );
  }
  const map = {
    noCues: t(
      'В файле нет реплик.',
      'The file has no cues.',
    ),
    anchorDifferent: t(
      'Выберите две разные реплики.',
      'Choose two different cues.',
    ),
    anchorOrder: t(
      'Вторая реплика должна идти позже первой.',
      'The second cue must come after the first one.',
    ),
    anchorSourceOrder: t(
      'В файле вторая реплика начинается раньше первой. Выберите реплики в хронологическом порядке.',
      'In the file the second cue starts before the first one. Choose cues in chronological order.',
    ),
    anchorTarget: t(
      'Введите правильное время начала для обеих реплик.',
      'Enter the correct start time for both cues.',
    ),
    anchorTargetOrder: t(
      'Вторая целевая отметка должна быть строго позже первой.',
      'The second target time must be strictly later than the first one.',
    ),
    targetEmpty: t(
      'Введите время начала для выбранной реплики, например 00:00:05.000.',
      'Enter the start time for the selected cue, for example 00:00:05.000.',
    ),
    targetFormat: t(
      'Время должно быть в формате ЧЧ:ММ:СС.ммм, например 00:00:05.000.',
      'The time must use HH:MM:SS.mmm, for example 00:00:05.000.',
    ),
    shiftValue: t(
      'Введите число секунд сдвига.',
      'Enter a shift in seconds.',
    ),
    anchorRange: t(
      'Выберите реплики из файла.',
      'Choose cues from the file.',
    ),
  };
  return map[error.code] || t(
    'Проверьте выбранные реплики и время начала.',
    'Check the selected cues and their start times.',
  );
}

function renderAll() {
  const transformed = state.transformed;
  const parsed = state.parsed;
  pageBody.dataset.hasFile = parsed ? 'true' : 'false';

  if (!parsed) {
    el.processedOut.textContent = '—';
    el.processedSub.textContent = t('реплик обработано', 'cues processed');
    el.excludedOut.textContent = '—';
    el.excludedSub.textContent = t('реплик исключено', 'cues excluded');
    el.subtitleStatus.textContent = '';
    el.tableWrap.hidden = true;
    el.tableEmpty.hidden = false;
    el.tableNote.hidden = true;
    el.tableEmpty.querySelector('strong').textContent = t(
      'Здесь появится предпросмотр',
      'The preview will appear here',
    );
    el.tableEmpty.querySelector('p').textContent = t(
      'Выберите SRT или VTT либо откройте пример, чтобы увидеть время «до» и «после».',
      'Choose an SRT or VTT file or open the example to see the time before and after.',
    );
    el.downloadBtn.disabled = true;
    el.downloadLabel.textContent = t('Скачать субтитры', 'Download subtitles');
    el.downloadBtn.dataset.tip = el.downloadLabel.textContent;
    return;
  }

  el.tableEmpty.hidden = true;
  if (!transformed) {
    el.tableWrap.hidden = true;
    el.tableEmpty.hidden = false;
    el.tableNote.hidden = true;
    el.tableEmpty.querySelector('strong').textContent = t(
      'Исправьте параметры',
      'Fix the settings',
    );
    el.tableEmpty.querySelector('p').textContent = t(
      'Проверьте режим, сдвиг или две целевые отметки — предпросмотр и скачивание появятся после исправления.',
      'Check the mode, shift or the two target times: the preview and download will appear after the fix.',
    );
    el.processedOut.textContent = '—';
    el.processedSub.textContent = t('реплик обработано', 'cues processed');
    el.excludedOut.textContent = '—';
    el.excludedSub.textContent = t('реплик исключено', 'cues excluded');
    el.subtitleStatus.textContent = t(
      'Исправьте параметры, чтобы увидеть предпросмотр.',
      'Fix the settings to see the preview.',
    );
    el.downloadBtn.disabled = true;
    el.downloadLabel.textContent = t('Скачать субтитры', 'Download subtitles');
    el.downloadBtn.dataset.tip = el.downloadLabel.textContent;
    return;
  }

  el.processedOut.textContent = String(transformed.processedCount);
  el.processedSub.textContent = t(
    `${plural(transformed.processedCount, 'реплика', 'реплики', 'реплик')} обработано`,
    `${plural(transformed.processedCount, 'cue', 'cues', 'cues')} processed`,
  );
  el.excludedOut.textContent = String(transformed.excludedCount);
  el.excludedSub.textContent = t(
    `${plural(transformed.excludedCount, 'реплика', 'реплики', 'реплик')} исключено`,
    `${plural(transformed.excludedCount, 'cue', 'cues', 'cues')} excluded`,
  );
  el.subtitleStatus.textContent = '';

  renderTable(parsed.cues, transformed.cues);
  el.tableWrap.hidden = false;
  el.downloadBtn.disabled = false;
  el.downloadLabel.textContent = t(
    `Скачать ${state.outputFormat.toUpperCase()}`,
    `Download ${state.outputFormat.toUpperCase()}`,
  );
  el.downloadBtn.dataset.tip = el.downloadLabel.textContent;
  setDownloadStatus(
    t(
      `Готово: ${state.outputFormat.toUpperCase()}, ${transformed.processedCount} реплик.`,
      `Ready: ${state.outputFormat.toUpperCase()}, ${transformed.processedCount} ${plural(
        transformed.processedCount,
        'cue',
        'cues',
        'cues',
      )}.`,
    ),
    'is-success',
  );
}

function renderTable(sourceCues, targetCues) {
  const limit = Math.min(sourceCues.length, 8);
  const targetById = new Map();

  // Transformed cues keep their source order, so the first 8 are enough.
  for (const cue of targetCues) {
    if (cue.sourceIndex >= limit) break;
    targetById.set(cue.sourceIndex, cue);
  }

  const fragment = document.createDocumentFragment();

  for (let index = 0; index < limit; index += 1) {
    const source = sourceCues[index];
    const target = targetById.get(index);
    const row = document.createElement('tr');
    row.setAttribute('role', 'row');

    const number = document.createElement('td');
    number.className = 'time-cell row-index';
    number.setAttribute('role', 'cell');
    number.textContent = `#${index + 1}`;

    const before = document.createElement('td');
    before.className = 'time-cell';
    before.dataset.label = t('До', 'Before');
    before.setAttribute('role', 'cell');
    before.textContent =
      `${formatTimecode(source.startMs, 'vtt')}\n` +
      `${formatTimecode(source.endMs, 'vtt')}`;

    const after = document.createElement('td');
    after.className = 'time-cell new-time';
    after.dataset.label = t('После', 'After');
    after.setAttribute('role', 'cell');
    after.textContent = target
      ? `${formatTimecode(target.startMs, 'vtt')}\n${formatTimecode(target.endMs, 'vtt')}`
      : t('исключена', 'excluded');

    const text = document.createElement('td');
    text.className = 'text-cell';
    text.dataset.label = t('Текст реплики', 'Cue text');
    text.setAttribute('role', 'cell');
    const span = document.createElement('span');
    span.className = 'cue-text';
    span.textContent = source.text;
    text.append(span);

    row.append(number, before, after, text);
    fragment.append(row);
  }

  el.tableBody.replaceChildren(fragment);

  if (sourceCues.length > limit) {
    el.tableNote.hidden = false;
    el.tableNote.textContent = t(
      `Показаны первые ${limit} из ${sourceCues.length} реплик. В скачанный файл попадут все.`,
      `Showing the first ${limit} of ${sourceCues.length} cues. All of them are included in the download.`,
    );
  } else {
    el.tableNote.hidden = true;
    el.tableNote.textContent = '';
  }
}

function checkedExportFormat() {
  for (const input of el.exportFormat) {
    if (input.checked) return input.value;
  }
  return state.sourceFormat;
}

function updateFormatNote(targetFormat) {
  if (state.sourceFormat === 'vtt' && targetFormat === 'srt') {
    el.formatNote.textContent = t(
      'При экспорте в SRT идентификаторы реплик и настройки позиции VTT будут потеряны — останутся только время и текст.',
      'Exporting to SRT loses VTT cue identifiers and position settings; only the time and text remain.',
    );
    el.formatNote.hidden = false;
    return;
  }
  if (targetFormat === 'vtt') {
    el.formatNote.textContent = t(
      'Экспорт VTT сохранит заголовок, идентификаторы реплик и настройки позиции.',
      'VTT export keeps the header, cue identifiers and position settings.',
    );
    el.formatNote.hidden = false;
    return;
  }
  el.formatNote.textContent = t(
    'SRT содержит последовательные номера, время и текст реплик без VTT-настроек.',
    'SRT contains sequential numbers, timing and cue text without VTT settings.',
  );
  el.formatNote.hidden = false;
}

function buildFileName(format) {
  const source = state.sourceName || t('subtitle', 'subtitles');
  const base = source
    .replace(/\.[^.]+$/, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.\s-]+|[.\s-]+$/g, '')
    .slice(0, 60) || 'subtitles';
  return `${base}-${t('sinhronizovannye', 'synced')}.${format}`;
}

function download() {
  if (!state.output || !state.transformed) return;
  const type =
    state.outputFormat === 'vtt'
      ? 'text/vtt;charset=utf-8'
      : 'text/plain;charset=utf-8';
  triggerDownload(
    new Blob([state.output], { type }),
    state.fileName,
  );
  setDownloadStatus(
    t(
      `Файл ${state.fileName} скачан.`,
      `${state.fileName} has been downloaded.`,
    ),
    'is-success',
  );
}

async function loadExample() {
  const text = IS_EN
    ? '\uFEFF1\r\n00:00:00,500 --> 00:00:03,000\r\nWelcome to the demo.\r\n\r\n2\r\n00:00:03,200 --> 00:00:06,400\r\nThis subtitle is intentionally late.\r\n\r\n3\r\n00:00:06,600 --> 00:00:09,200\r\nCheck the before and after times.\r\n\r\n4\r\n00:00:09,500 --> 00:00:12,000\r\nA two-point correction fixes drift.\r\n\r\n5\r\n00:00:12,300 --> 00:00:15,100\r\nMultiline text stays intact.\r\nSecond line here.\r\n\r\n6\r\n00:00:15,400 --> 00:00:18,000\r\nThe last cue.\r\n'
    : '\uFEFF1\r\n00:00:00,500 --> 00:00:03,000\r\nДобро пожаловать в пример.\r\n\r\n2\r\n00:00:03,200 --> 00:00:06,400\r\nЭта реплика специально опаздывает.\r\n\r\n3\r\n00:00:06,600 --> 00:00:09,200\r\nСравните время до и после.\r\n\r\n4\r\n00:00:09,500 --> 00:00:12,000\r\nПоправка по двум точкам убирает расхождение.\r\n\r\n5\r\n00:00:12,300 --> 00:00:15,100\r\nМногострочный текст сохраняется.\r\nВторая строка.\r\n\r\n6\r\n00:00:15,400 --> 00:00:18,000\r\nПоследняя реплика.\r\n';

  state.readToken += 1;
  setFileStatus(t('Готовим встроенный пример…', 'Preparing the built-in example…'));
  await Promise.resolve();
  loadText(text, t('primer.srt', 'example.srt'));
  if (state.parsed) {
    setFileStatus(
      t(
        'Открыт демонстрационный SRT: кириллица, CRLF и BOM. Можно сразу менять время.',
        'The demo SRT is open: Cyrillic, CRLF and a BOM. You can change the timing right away.',
      ),
      'is-success',
    );
  }
}

function failParse(message) {
  state.parsed = null;
  state.transformed = null;
  state.output = '';
  state.outputFormat = '';
  state.sourceName = '';
  state.sourceFormat = '';
  el.fileError.textContent = message;
  el.fileError.hidden = false;
  setFileStatus('');
  setDownloadStatus('');
  clearDownloadError();
  renderAll();
}

function showShiftError(message) {
  el.shiftError.textContent = message;
  el.shiftError.hidden = false;
}

function clearShiftError() {
  el.shiftError.textContent = '';
  el.shiftError.hidden = true;
  el.shiftSeconds.removeAttribute('aria-invalid');
}

function showAnchorError(message) {
  el.anchorError.textContent = message;
  el.anchorError.hidden = false;
}

function clearAnchorError() {
  el.anchorError.textContent = '';
  el.anchorError.hidden = true;
  el.anchorA.removeAttribute('aria-invalid');
  el.anchorB.removeAttribute('aria-invalid');
  el.targetA.removeAttribute('aria-invalid');
  el.targetB.removeAttribute('aria-invalid');
}

function setFileStatus(message, kind = '') {
  el.fileStatus.textContent = message;
  el.fileStatus.classList.toggle('is-success', kind === 'is-success');
  el.fileStatus.classList.toggle('is-error', kind === 'is-error');
}

function setDownloadStatus(message, kind = '') {
  el.downloadStatus.textContent = message;
  el.downloadStatus.classList.toggle('is-success', kind === 'is-success');
}

function showDownloadError(message) {
  el.downloadError.textContent = message;
  el.downloadError.hidden = false;
}

function clearDownloadError() {
  el.downloadError.textContent = '';
  el.downloadError.hidden = true;
}

function clearFileError() {
  el.fileError.textContent = '';
  el.fileError.hidden = true;
}

function clearAll() {
  state.readToken += 1;
  state.parsed = null;
  state.transformed = null;
  state.output = '';
  state.outputFormat = '';
  state.sourceName = '';
  state.sourceFormat = '';
  el.fileInput.value = '';
  clearFileError();
  clearDownloadError();
  clearShiftError();
  clearAnchorError();
  setFileStatus('');
  setDownloadStatus('');
  renderAll();
}

}
