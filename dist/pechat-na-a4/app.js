import {
  CALIBRATION_HINT,
  PDF_LABEL,
  computeLayout,
  validateSettings,
} from './lib/layout.js';
import { composePdf } from './lib/pdf-document.js';
import { initJobBadge } from '../shared/jobs.js';
import { setIcon } from '../shared/icons.js';
import { initMirrorAction } from '../shared/mobile-action.js';
import {
  defaultSettings,
  fineToMm,
  fineUnitSymbol,
  formatInputNumber,
  mmToFine,
  mmToWidth,
  primaryLanguage,
  resolveFieldMm,
  widthToMm,
  widthUnitSymbol,
} from './lib/units.js';
import { isActiveView } from '../shared/nav-guard.js';

if (isActiveView(import.meta.url)) {

const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 40_000_000;
const MAX_PRINT_SIDE = 6000;
const MAX_PRINT_PIXELS = 24_000_000;
const LABEL_PX_PER_MM = 10;
const JPEG_QUALITY = 0.92;
const LANGUAGE_KEY = 'miniServices.lang';
const SUGGESTION_KEY = 'miniServices.langSuggestionDismissed';

const LOCALE = String(document.documentElement.lang || 'ru')
  .toLowerCase()
  .startsWith('en')
  ? 'en'
  : 'ru';
const IS_EN = LOCALE === 'en';
const t = (ru, en) => (IS_EN ? en : ru);

const MESSAGES = Object.freeze({
  format: t(
    'Это не JPG и не PNG. Поддерживаются только JPG, JPEG и PNG. ' +
      'Пересохраните изображение в одном из этих форматов и выберите файл снова.',
    'This is not a JPG or PNG. Only JPG, JPEG and PNG are supported. ' +
      'Save the image in one of these formats and choose it again.',
  ),
  decode: t(
    'Файл похож на JPG или PNG, но не открылся: возможно, он повреждён. ' +
      'Пересохраните изображение или выберите другой файл.',
    'The file looks like a JPG or PNG but did not open, so it may be damaged. ' +
      'Save the image again or choose another file.',
  ),
  prepare: t(
    'Не удалось подготовить изображение к печати. Попробуйте файл меньшего ' +
      'размера или пересохраните его.',
    'The image could not be prepared for printing. Try a smaller file or save ' +
      'it again.',
  ),
  pdf: t(
    'Не удалось собрать PDF. Проверьте, что изображение не повреждено, и ' +
      'нажмите «Повторить». Если ошибка повторится, уменьшите ширину или ' +
      'выберите файл меньшего размера.',
    'The PDF could not be built. Check that the image is not damaged and press ' +
      '“Try again”. If the error repeats, reduce the width or choose a smaller file.',
  ),
});

class UserError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UserError';
  }
}

const $ = (id) => document.getElementById(id);

const el = {
  controls: $('controls'),
  fileInput: $('fileInput'),
  dropzone: $('dropzone'),
  dropTitle: $('dropTitle'),
  dropSub: $('dropSub'),
  imageInfo: $('imageInfo'),
  imageThumb: $('imageThumb'),
  imageName: $('imageName'),
  imageMeta: $('imageMeta'),
  removeImage: $('removeImage'),
  exampleBtn: $('exampleBtn'),
  fileStatus: $('fileStatus'),
  fileError: $('fileError'),

  widthCm: $('widthCm'),
  widthLabel: $('widthLabel'),
  widthSuffix: $('widthSuffix'),
  widthRange: $('widthRange'),
  heightLabel: $('heightLabel'),
  heightOut: $('heightOut'),
  fieldWidth: $('fieldWidth'),
  widthError: $('widthError'),
  fieldOrientation: $('fieldOrientation'),
  orientationLegend: $('orientationLegend'),
  orientationError: $('orientationError'),
  fieldPaper: $('fieldPaper'),
  paperError: $('paperError'),
  fieldUnit: $('fieldUnit'),
  unitError: $('unitError'),
  marginMm: $('marginMm'),
  marginLabel: $('marginLabel'),
  fieldMargin: $('fieldMargin'),
  marginHelp: $('marginHelp'),
  marginError: $('marginError'),
  overlapMm: $('overlapMm'),
  overlapLabel: $('overlapLabel'),
  fieldOverlap: $('fieldOverlap'),
  overlapHelp: $('overlapHelp'),
  overlapError: $('overlapError'),
  calibration: $('calibration'),
  calibrationTitle: $('calibrationTitle'),
  calibrationDescription: $('calibrationDescription'),
  calibrationHelp: $('calibrationHelp'),
  calibrationGuide: $('calibrationGuide'),
  advancedSummary: $('advancedSummary'),
  sheetCountLabel: $('sheetCountLabel'),

  previewTitle: $('preview-title'),
  previewSub: $('previewSub'),
  previewBadge: $('previewBadge'),
  previewStage: $('previewStage'),
  previewContent: $('previewContent'),
  previewCaption: $('previewCaption'),
  captionTitle: $('captionTitle'),
  captionMeta: $('captionMeta'),
  captionBadge: $('captionBadge'),
  previewNote: $('previewNote'),
  previewInfo: $('previewInfo'),
  previewOrder: $('previewOrder'),
  calibrationPreviewNote: $('calibrationPreviewNote'),

  resultSummary: $('resultSummary'),
  printHint: $('printHint'),
  resultBadge: $('resultBadge'),
  physicalSize: $('physicalSize'),
  physicalSizeSub: $('physicalSizeSub'),
  sheetCount: $('sheetCount'),
  sheetGrid: $('sheetGrid'),
  pageCount: $('pageCount'),
  pageCountSub: $('pageCountSub'),
  dpiOut: $('dpiOut'),
  dpiSub: $('dpiSub'),
  downloadBtn: $('downloadBtn'),
  downloadLabel: $('downloadLabel'),
  pdfStatus: $('pdfStatus'),
  pdfError: $('pdfError'),
  mobileDownloadBtn: $('mobileDownloadBtn'),
  mobileDownloadLabel: $('mobileDownloadLabel'),
  mobilePdfStatus: $('mobilePdfStatus'),

  langSuggestion: $('langSuggestion'),
  langSuggestionDismiss: $('langSuggestionDismiss'),
};

// A client-side navigation swaps document.body. Keep the body this module owns
// so a render finishing after the swap cannot write file state onto another
// page.
const pageBody = el.dropzone.closest('body');

initMirrorAction(el.downloadBtn, el.mobileDownloadBtn, {
  label: el.downloadLabel,
  mirrorLabel: el.mobileDownloadLabel,
  status: el.pdfStatus,
  mirrorStatus: el.mobilePdfStatus,
});

const orientationInputs = Array.from(
  document.querySelectorAll('input[name="orientation"]'),
);
const paperInputs = Array.from(
  document.querySelectorAll('input[name="paper"]'),
);
const unitInputs = Array.from(document.querySelectorAll('input[name="unit"]'));

const layoutInputs = [
  el.widthCm,
  el.marginMm,
  el.overlapMm,
  el.calibration,
  ...orientationInputs,
  ...paperInputs,
  ...unitInputs,
];

const state = {
  image: null,
  layout: null,
  settings: null,
  busy: null,
  readToken: 0,
  settingsInvalid: false,
  fileError: null,
  pdfError: null,
  pdf: null,
  paper: 'a4',
  unit: 'cm',
  fields: {
    width: null,
    margin: null,
    overlap: null,
  },
};

let nextImageId = 1;
let exampleCache = null;
let settingsFrame = 0;

init();

function init() {
  const defaults = defaultSettings({
    pageLocale: LOCALE,
    browserLocale:
      window.navigator?.language || window.navigator?.languages?.[0] || '',
  });

  state.paper = defaults.paper;
  state.unit = defaults.unit;
  setChecked(paperInputs, state.paper);
  setChecked(unitInputs, state.unit);
  el.widthCm.value = formatInputNumber(defaults.width, state.unit);
  el.marginMm.value = formatInputNumber(defaults.margin, state.unit);
  el.overlapMm.value = formatInputNumber(defaults.overlap, state.unit);
  trackField('width', el.widthCm, defaults.widthMm);
  trackField('margin', el.marginMm, defaults.marginMm);
  trackField('overlap', el.overlapMm, defaults.overlapMm);

  updateUnitCopy();
  updatePaperCopy();

  el.fileInput.addEventListener('change', (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) handleFile(file);
  });

  el.exampleBtn.addEventListener('click', handleExample);
  el.removeImage.addEventListener('click', removeImage);
  el.downloadBtn.addEventListener('click', handleDownload);

  el.controls.addEventListener('input', (event) => {
    if (event.target === el.fileInput) return;
    if (event.target.name === 'unit' || event.target.name === 'paper') return;
    scheduleSettingsApply();
  });
  el.controls.addEventListener('change', (event) => {
    if (event.target === el.fileInput) return;
    if (event.target.name === 'unit') {
      switchUnit(event.target.value);
      return;
    }
    if (event.target.name === 'paper') {
      state.paper = event.target.value;
      updatePaperCopy();
      scheduleSettingsApply();
      return;
    }
    scheduleSettingsApply();
  });

  el.dropzone.addEventListener('dragenter', onDragEnter);
  el.dropzone.addEventListener('dragover', onDragEnter);
  el.dropzone.addEventListener('dragleave', onDragLeave);
  el.dropzone.addEventListener('dragend', onDragLeave);
  el.dropzone.addEventListener('drop', onDrop);

  el.fileError.hidden = true;
  el.pdfError.hidden = true;
  el.imageInfo.hidden = true;
  el.previewCaption.hidden = true;
  el.previewInfo.hidden = true;
  el.previewNote.hidden = true;
  el.calibrationPreviewNote.hidden = true;
  if (el.langSuggestion) el.langSuggestion.hidden = true;

  setupLanguageLinks();
  setupLanguageSuggestion();
  initJobBadge();

  renderEmptyPreview('empty');
  resetResult(defaultResult());
  syncAdvancedSummary();
  clearSettingsErrors();
  updateDownloadState();
}

function setChecked(inputs, value) {
  for (const input of inputs) input.checked = input.value === value;
}

function readChecked(inputs, fallback) {
  return inputs.find((input) => input.checked)?.value || fallback;
}

function defaultSub() {
  return t(
    'Собранное изображение, стыки и порядок листов',
    'The assembled image, seams and sheet order',
  );
}

function defaultResult() {
  return t(
    'Загрузите изображение — покажем размер, количество листов и PDF.',
    'Upload an image to see its size, sheet count and PDF.',
  );
}

function paperName(paper) {
  return paper === 'letter' ? 'US Letter' : 'A4';
}

function sheetWord(count) {
  if (IS_EN) return Math.abs(count) === 1 ? 'sheet' : 'sheets';
  return plural(count, 'лист', 'листа', 'листов');
}

function pageWord(count) {
  if (IS_EN) return Math.abs(count) === 1 ? 'page' : 'pages';
  return plural(count, 'страница', 'страницы', 'страниц');
}

function sheetPhrase(count, paper) {
  return IS_EN
    ? `${count} ${paper} ${sheetWord(count)}`
    : `${count} ${sheetWord(count)} ${paper}`;
}

function pagePhrase(count) {
  return `${count} ${pageWord(count)}`;
}

function formatNumber(value, digits = 1) {
  if (!Number.isFinite(value)) return '—';
  const factor = 10 ** digits;
  let text = (Math.round(value * factor) / factor).toFixed(digits);
  if (text.includes('.')) text = text.replace(/0+$/, '').replace(/\.$/, '');
  return IS_EN ? text : text.replace('.', ',');
}

function formatWidthMm(mm) {
  return formatNumber(mmToWidth(mm, state.unit), 2);
}

function formatFineMm(mm) {
  return formatNumber(mmToFine(mm, state.unit), 2);
}

function formatMeasurement(mm) {
  return `${formatNumber(mmToWidth(mm, state.unit))} ${widthUnitSymbol(
    state.unit,
    LOCALE,
  )}`;
}

function updateUnitCopy() {
  const widthUnit = widthUnitSymbol(state.unit, LOCALE);
  const fineUnit = fineUnitSymbol(state.unit, LOCALE);
  const widthMin = formatWidthMm(50);
  const widthMax = formatWidthMm(3000);
  const fineMin = formatFineMm(5);
  const fineMax = formatFineMm(20);
  const overlapMax = formatFineMm(20);
  const inches = state.unit === 'in';
  const squareEquivalent = inches
    ? t(' (1,97 × 1,97 дюйм.)', ' (1.97 × 1.97 in)')
    : '';

  if (el.widthLabel) {
    el.widthLabel.textContent = t('Ширина изображения', 'Image width');
  }
  if (el.widthSuffix) el.widthSuffix.textContent = widthUnit;
  if (el.widthRange) {
    el.widthRange.textContent = IS_EN
      ? `${widthMin}–${widthMax} ${widthUnit}`
      : `От ${widthMin} до ${widthMax} ${widthUnit}`;
  }
  if (el.heightLabel) {
    el.heightLabel.textContent = t(
      'высота по пропорциям:',
      'height from proportions:',
    );
  }

  if (el.marginLabel) {
    el.marginLabel.textContent = t(
      `Поля страницы, ${fineUnit}`,
      `Page margins (${fineUnit})`,
    );
  }
  if (el.marginHelp) {
    el.marginHelp.textContent = IS_EN
      ? `${fineMin}–${fineMax} ${fineUnit}`
      : `От ${fineMin} до ${fineMax} ${fineUnit}`;
  }
  if (el.overlapLabel) {
    el.overlapLabel.textContent = t(
      `Нахлёст, ${fineUnit}`,
      `Overlap (${fineUnit})`,
    );
  }
  if (el.overlapHelp) {
    el.overlapHelp.textContent = IS_EN
      ? `0–${overlapMax} ${fineUnit}`
      : `От 0 до ${overlapMax} ${fineUnit}`;
  }

  if (el.calibrationTitle) {
    el.calibrationTitle.textContent = t(
      'Добавить контрольный лист',
      'Add a calibration sheet',
    );
  }
  if (el.calibrationDescription) {
    el.calibrationDescription.textContent = t(
      `Квадрат 50 × 50 мм${squareEquivalent} первым листом PDF. В нумерацию ` +
        'листов с изображением не входит.',
      `A 50 × 50 mm${squareEquivalent} square as the first PDF page. It is ` +
        'not counted in the image sheet numbers.',
    );
  }
  if (el.calibrationHelp) {
    el.calibrationHelp.textContent = t(
      'При включении в PDF будет на одну страницу больше.',
      'This adds one page to the PDF.',
    );
  }
  if (el.calibrationGuide) {
    el.calibrationGuide.textContent = t(
      `Если включён калибровочный лист, начните с него. Стороны квадрата ` +
        `должны быть ровно 50 мм${squareEquivalent}. Если больше или меньше, ` +
        'проверьте масштаб печати и поля.',
      `If the calibration sheet is enabled, start with it. The square sides ` +
        `must be exactly 50 mm${squareEquivalent}. If they are larger or ` +
        'smaller, check the print scale and margins.',
    );
  }

  syncAdvancedSummary();
  updateHeightOutput();
}

function updatePaperCopy() {
  const name = paperName(state.paper);
  if (el.orientationLegend) {
    el.orientationLegend.textContent = t(
      `Ориентация: ${name}`,
      `Orientation: ${name}`,
    );
  }
  if (el.sheetCountLabel) {
    el.sheetCountLabel.textContent = t(
      `Листов ${name}`,
      `${name} sheets`,
    );
  }
  if (!state.image) {
    if (el.previewTitle) {
      el.previewTitle.textContent = t(
        `Схема листов ${name}`,
        `${name} sheet layout`,
      );
    }
    if (el.previewBadge) el.previewBadge.textContent = name;
  }
}

function unitConverter(field) {
  return field === 'width'
    ? (value) => widthToMm(value, state.unit)
    : (value) => fineToMm(value, state.unit);
}

function fieldMm(field, input) {
  return resolveFieldMm(input.value, state.fields[field], unitConverter(field));
}

function trackField(field, input, mm = fieldMm(field, input)) {
  state.fields[field] = { text: input.value, mm };
  return mm;
}

function switchUnit(unit) {
  const to = unit === 'in' ? 'in' : 'cm';
  const widthMm = fieldMm('width', el.widthCm);
  const marginMm = fieldMm('margin', el.marginMm);
  const overlapMm = fieldMm('overlap', el.overlapMm);

  state.unit = to;
  el.widthCm.value = formatInputNumber(mmToWidth(widthMm, to), to);
  el.marginMm.value = formatInputNumber(mmToFine(marginMm, to), to);
  el.overlapMm.value = formatInputNumber(mmToFine(overlapMm, to), to);
  trackField('width', el.widthCm, widthMm);
  trackField('margin', el.marginMm, marginMm);
  trackField('overlap', el.overlapMm, overlapMm);
  updateUnitCopy();
  applySettings({ fromUser: true });
}

function scheduleSettingsApply() {
  if (settingsFrame) return;
  settingsFrame = requestAnimationFrame(() => {
    settingsFrame = 0;
    if (state.busy) return;
    setFileStatus('');
    applySettings({ fromUser: true });
  });
}

function readSettings() {
  const orientation = readChecked(orientationInputs, 'portrait');
  const paper = readChecked(paperInputs, state.paper);
  state.paper = paper;
  const unit = state.unit;
  const widthMm = trackField('width', el.widthCm);
  const marginMm = trackField('margin', el.marginMm);
  const overlapMm = trackField('overlap', el.overlapMm);

  return {
    widthMm,
    targetWidthCm: widthMm / 10,
    marginMm,
    overlapMm,
    orientation,
    paper,
    unit,
    calibration: el.calibration.checked,
  };
}

function applySettings({ announce = false, fromUser = false } = {}) {
  syncAdvancedSummary();
  updateHeightOutput();

  if (!state.image) {
    clearSettingsErrors();
    state.settingsInvalid = false;
    state.layout = null;
    invalidatePdf();
    resetResult(defaultResult());
    if (!state.fileError && !state.busy) renderEmptyPreview('empty');
    updateDownloadState();
    return;
  }

  const settings = readSettings();
  state.settings = settings;

  const errors = validateSettings({
    imageWidthPx: state.image.widthPx,
    imageHeightPx: state.image.heightPx,
    targetWidthCm: settings.targetWidthCm,
    orientation: settings.orientation,
    marginMm: settings.marginMm,
    overlapMm: settings.overlapMm,
    paper: settings.paper,
    locale: LOCALE,
    unit: settings.unit,
  });

  renderSettingsErrors(errors);

  if (errors.length) {
    const hadPreview = !el.previewCaption.hidden;
    state.settingsInvalid = true;
    state.layout = null;
    invalidatePdf();
    updateInvalidResult();
    el.previewSub.textContent = t(
      'Настройки нужно исправить',
      'Settings need attention',
    );
    if (hadPreview) {
      setPreviewNote(
        t(
          'Показана последняя корректная раскладка. Исправьте настройки, ' +
            'чтобы обновить схему и скачать PDF.',
          'The last valid layout is shown. Fix the settings to update the map ' +
            'and download the PDF.',
        ),
      );
    } else if (!state.busy) {
      renderEmptyPreview(
        'settings',
        t(
          'Исправьте ширину, поля или нахлёст — схема появится здесь.',
          'Fix the width, margins or overlap and the map will appear here.',
        ),
      );
      el.previewSub.textContent = t(
        'Настройки нужно исправить',
        'Settings need attention',
      );
    }
    updateDownloadState();
    return;
  }

  state.settingsInvalid = false;
  const layout = computeLayout({
    imageWidthPx: state.image.widthPx,
    imageHeightPx: state.image.heightPx,
    targetWidthCm: settings.targetWidthCm,
    orientation: settings.orientation,
    marginMm: settings.marginMm,
    overlapMm: settings.overlapMm,
    calibration: settings.calibration,
    paper: settings.paper,
  });

  state.layout = layout;
  invalidatePdf();
  renderResult(layout);
  renderPreview(layout, state.image);

  if (state.fileError) {
    setPreviewNote(
      t(
        `Новый файл не открылся. Показана прежняя раскладка: ${state.image.name}.`,
        `The new file did not open. The previous layout is shown: ${state.image.name}.`,
      ),
    );
  } else {
    clearPreviewNote();
  }

  updateDownloadState();

  if (announce) {
    announceReady();
  } else if (fromUser) {
    setFileStatus('');
  }
}

function updateHeightOutput() {
  if (!state.image) {
    el.heightOut.textContent = '—';
    return;
  }

  const widthMm = fieldMm('width', el.widthCm);
  if (!Number.isFinite(widthMm) || widthMm <= 0) {
    el.heightOut.textContent = '—';
    return;
  }

  const heightMm = widthMm * (state.image.heightPx / state.image.widthPx);
  el.heightOut.textContent = formatMeasurement(heightMm);
}

function syncAdvancedSummary() {
  const margin = el.marginMm.value.trim() || '—';
  const overlap = el.overlapMm.value.trim() || '—';
  const fineUnit = fineUnitSymbol(state.unit, LOCALE);
  const calibration = el.calibration.checked
    ? t(' · контрольный лист', ' · calibration sheet')
    : '';
  el.advancedSummary.textContent = t(
    `Поля ${margin} ${fineUnit} · нахлёст ${overlap} ${fineUnit}${calibration}`,
    `Margins ${margin} ${fineUnit} · overlap ${overlap} ${fineUnit}${calibration}`,
  );
}

function renderSettingsErrors(errors) {
  clearSettingsErrors();
  const grouped = new Map();

  for (const error of errors) {
    if (!error || !error.field || error.field === 'image') continue;
    if (!grouped.has(error.field)) grouped.set(error.field, []);
    grouped.get(error.field).push(error.message);
  }

  const configs = {
    widthCm: {
      input: el.widthCm,
      field: el.fieldWidth,
      message: el.widthError,
    },
    orientation: {
      input: null,
      field: el.fieldOrientation,
      message: el.orientationError,
    },
    marginMm: {
      input: el.marginMm,
      field: el.fieldMargin,
      message: el.marginError,
    },
    overlapMm: {
      input: el.overlapMm,
      field: el.fieldOverlap,
      message: el.overlapError,
    },
  };

  for (const [field, messages] of grouped) {
    const config = configs[field];
    if (!config) continue;
    config.field?.classList.add('has-error');
    config.input?.setAttribute('aria-invalid', 'true');
    config.message.textContent = messages.join(' ');
    config.message.hidden = false;
  }
}

function clearSettingsErrors() {
  const configs = [
    { input: el.widthCm, field: el.fieldWidth, message: el.widthError },
    {
      input: null,
      field: el.fieldOrientation,
      message: el.orientationError,
    },
    { input: el.marginMm, field: el.fieldMargin, message: el.marginError },
    { input: el.overlapMm, field: el.fieldOverlap, message: el.overlapError },
  ];

  for (const config of configs) {
    config.field?.classList.remove('has-error');
    config.input?.removeAttribute('aria-invalid');
    if (config.message) {
      config.message.textContent = '';
      config.message.hidden = true;
    }
  }
}

function announceReady() {
  if (!state.layout || !state.image) return;
  const layout = state.layout;
  const name = state.image.kind === 'example' ? t('Пример', 'Example') : state.image.name;
  const prefix =
    state.image.kind === 'example'
      ? t('Пример готов', 'Example ready')
      : t('Изображение готово', 'Image ready');
  const pages = layout.calibrationPage
    ? ` · ${pagePhrase(layout.pageCount)} PDF`
    : '';
  const size = `${formatMeasurement(layout.image.widthMm)} × ${formatMeasurement(
    layout.image.heightMm,
  )}`;

  setFileStatus(
    `${prefix}: ${name}. ${size} · ${sheetPhrase(
      layout.sheetCount,
      paperName(layout.paper),
    )}${pages}.`,
    'is-success',
  );
}

async function handleFile(file) {
  const token = ++state.readToken;
  clearFileError();
  state.fileError = null;
  setBusy('reading');
  setFileStatus(t('Открываем изображение…', 'Opening image…'));

  if (!state.image) {
    renderEmptyPreview('reading');
  } else {
    el.previewSub.textContent = t('Открываем изображение…', 'Opening image…');
    clearPreviewNote();
  }

  let objectUrl = null;
  let keepObjectUrl = false;

  try {
    await assertImageSignature(file);

    if (file.size > MAX_FILE_BYTES) {
      throw new UserError(
        t(
          `Файл больше 25 МБ (${formatFileSize(
            file.size,
          )}). Уменьшите изображение или пересохраните его в меньшем размере.`,
          `The file is larger than 25 MB (${formatFileSize(
            file.size,
          )}). Reduce the image or save it at a smaller size.`,
        ),
      );
    }

    objectUrl = URL.createObjectURL(file);
    const imageElement = await loadImage(objectUrl);

    if (token !== state.readToken) return;

    const widthPx = imageElement.naturalWidth;
    const heightPx = imageElement.naturalHeight;

    if (!(widthPx > 0) || !(heightPx > 0)) {
      throw new UserError(MESSAGES.decode);
    }

    if (widthPx * heightPx > MAX_IMAGE_PIXELS) {
      throw new UserError(
        t(
          `Изображение ${widthPx} × ${heightPx} px — больше 40 мегапикселей. ` +
            'Уменьшите его и попробуйте снова.',
          `The image is ${widthPx} × ${heightPx} px, over 40 megapixels. ` +
            'Reduce it and try again.',
        ),
      );
    }

    let printCanvas;
    try {
      printCanvas = drawPrintCanvas(imageElement);
    } catch {
      throw new UserError(MESSAGES.prepare);
    }

    if (token !== state.readToken) return;

    commitImage({
      name: file.name,
      url: objectUrl,
      isObjectUrl: true,
      widthPx,
      heightPx,
      printCanvas,
      sizeBytes: file.size,
      kind: 'file',
    });
    keepObjectUrl = true;

    updateImageInfo();
    clearFileError();
    state.fileError = null;
    applySettings({ announce: true });
  } catch (error) {
    if (token !== state.readToken) return;
    handleFileFailure(error, file);
  } finally {
    if (objectUrl && !keepObjectUrl) URL.revokeObjectURL(objectUrl);
    if (token === state.readToken) {
      setBusy(null);
      updateDownloadState();
    }
  }
}

async function handleExample() {
  if (state.busy) return;

  const token = ++state.readToken;
  clearFileError();
  state.fileError = null;
  setBusy('reading');
  setFileStatus(
    t('Готовим встроенный пример…', 'Preparing the built-in example…'),
  );

  if (!state.image) {
    renderEmptyPreview('reading');
  } else {
    el.previewSub.textContent = t(
      'Готовим встроенный пример…',
      'Preparing the built-in example…',
    );
    clearPreviewNote();
  }

  try {
    await nextFrame();
    const example = getExample();
    if (token !== state.readToken) return;

    commitImage({
      name: t('Пример', 'Example'),
      url: example.dataUrl,
      isObjectUrl: false,
      widthPx: example.widthPx,
      heightPx: example.heightPx,
      printCanvas: example.canvas,
      sizeBytes: null,
      kind: 'example',
    });

    updateImageInfo();
    applySettings({ announce: true });
  } catch {
    if (token !== state.readToken) return;
    const message = t(
      'Не удалось подготовить встроенный пример. Обновите страницу и попробуйте снова.',
      'The built-in example could not be prepared. Reload the page and try again.',
    );
    showFileError(message);
    state.fileError = { message, name: t('Пример', 'Example') };
    setFileStatus('');
    if (!state.image) {
      renderEmptyPreview('error', message);
      resetResult(
        t(
          'Пример не открылся. Попробуйте обновить страницу.',
          'The example did not open. Try reloading the page.',
        ),
      );
    } else {
      setPreviewNote(
        t(
          `Пример не открылся. Показана прежняя раскладка: ${state.image.name}.`,
          `The example did not open. The previous layout is shown: ${state.image.name}.`,
        ),
      );
      el.previewSub.textContent = defaultSub();
    }
  } finally {
    if (token === state.readToken) {
      setBusy(null);
      updateDownloadState();
    }
  }
}

function commitImage(image) {
  if (state.image?.isObjectUrl) {
    URL.revokeObjectURL(state.image.url);
  }

  state.image = {
    id: nextImageId,
    ...image,
  };
  nextImageId += 1;
  state.pdf = null;
  state.pdfError = null;
  state.settingsInvalid = false;
  el.fileInput.value = '';
}

function handleFileFailure(error, file) {
  const message =
    error instanceof UserError ? error.message : MESSAGES.decode;
  showFileError(message);
  state.fileError = { message, name: file?.name || '' };
  setFileStatus('');

  if (!state.image) {
    renderEmptyPreview('error', message);
    resetResult(
      t(
        'Файл не открылся. Выберите другой JPG или PNG.',
        'The file did not open. Choose another JPG or PNG.',
      ),
    );
  } else if (!el.previewCaption.hidden) {
    setPreviewNote(
      t(
        `Новый файл не открылся. Показана прежняя раскладка: ${state.image.name}.`,
        `The new file did not open. The previous layout is shown: ${state.image.name}.`,
      ),
    );
    el.previewSub.textContent = defaultSub();
  }
}

function showFileError(message) {
  el.fileError.textContent = message;
  el.fileError.hidden = false;
}

function clearFileError() {
  el.fileError.textContent = '';
  el.fileError.hidden = true;
}

function updateImageInfo() {
  pageBody.dataset.hasFile = state.image ? 'true' : 'false';

  if (!state.image) {
    el.imageInfo.hidden = true;
    el.imageThumb.removeAttribute('src');
    el.imageName.textContent = '';
    el.imageMeta.textContent = '';
    el.imageName.removeAttribute('title');
    return;
  }

  const image = state.image;
  const size =
    image.kind === 'example'
      ? t('встроенный пример', 'built-in example')
      : formatFileSize(image.sizeBytes);

  el.imageInfo.hidden = false;
  el.imageThumb.src = image.url;
  el.imageThumb.alt = t(
    `Миниатюра: ${image.name}`,
    `Thumbnail: ${image.name}`,
  );
  el.imageName.textContent = image.name;
  el.imageName.title = image.name;
  el.imageMeta.textContent = `${image.widthPx} × ${image.heightPx} px · ${size}`;
}

function removeImage() {
  if (state.busy) return;

  if (state.image?.isObjectUrl) {
    URL.revokeObjectURL(state.image.url);
  }

  state.readToken += 1;
  state.image = null;
  state.layout = null;
  state.settingsInvalid = false;
  state.fileError = null;
  state.pdfError = null;
  state.pdf = null;

  clearFileError();
  clearSettingsErrors();
  clearPreviewNote();
  setFileStatus('');
  setPdfStatus('');
  el.pdfError.textContent = '';
  el.pdfError.hidden = true;
  el.fileInput.value = '';
  el.imageInfo.hidden = true;
  pageBody.dataset.hasFile = 'false';
  el.heightOut.textContent = '—';
  el.imageThumb.removeAttribute('src');
  el.imageName.textContent = '';
  el.imageMeta.textContent = '';
  el.previewCaption.hidden = true;
  el.previewInfo.hidden = true;
  el.calibrationPreviewNote.hidden = true;
  el.previewSub.textContent = defaultSub();

  resetResult(defaultResult());
  renderEmptyPreview('empty');
  updateDownloadState();
}

function renderPreview(layout, image) {
  const frame = document.createElement('div');
  frame.className = 'poster-frame';

  const name = paperName(layout.paper);
  const sheet = sheetWord(layout.sheetCount);
  frame.setAttribute('role', 'img');
  frame.setAttribute(
    'aria-label',
    IS_EN
      ? `Layout of ${layout.sheetCount} ${name} ${sheet}: ${layout.cols} ` +
          `across, ${layout.rows} down. Sheets run left to right and top to bottom.`
      : `Схема из ${layout.sheetCount} ${sheet} ${name}: ${layout.cols} по ширине, ` +
          `${layout.rows} по высоте. Листы идут слева направо и сверху вниз.`,
  );

  const imageElement = document.createElement('img');
  imageElement.src = image.url;
  imageElement.alt = '';
  imageElement.decoding = 'async';
  imageElement.draggable = false;
  frame.append(imageElement);

  const overlay = document.createElement('div');
  overlay.className = 'poster-overlay';
  overlay.setAttribute('aria-hidden', 'true');

  const xStarts = uniqueSorted(layout.tiles.map((tile) => tile.x0Mm));
  const yStarts = uniqueSorted(layout.tiles.map((tile) => tile.y0Mm));
  const widthMm = layout.image.widthMm;
  const heightMm = layout.image.heightMm;

  const colWidths = xStarts.map(
    (start, index) =>
      (index + 1 < xStarts.length ? xStarts[index + 1] : widthMm) - start,
  );
  const rowHeights = yStarts.map(
    (start, index) =>
      (index + 1 < yStarts.length ? yStarts[index + 1] : heightMm) - start,
  );

  if (layout.overlapMm > 0) {
    for (let index = 1; index < xStarts.length; index += 1) {
      const start = xStarts[index];
      const end = Math.min(widthMm, start + layout.overlapMm);
      overlay.append(
        overlapZone({
          left: (start / widthMm) * 100,
          top: 0,
          width: ((end - start) / widthMm) * 100,
          height: 100,
          axis: 'v',
        }),
      );
    }

    for (let index = 1; index < yStarts.length; index += 1) {
      const start = yStarts[index];
      const end = Math.min(heightMm, start + layout.overlapMm);
      overlay.append(
        overlapZone({
          left: 0,
          top: (start / heightMm) * 100,
          width: 100,
          height: ((end - start) / heightMm) * 100,
          axis: 'h',
        }),
      );
    }
  }

  for (let index = 1; index < xStarts.length; index += 1) {
    const seam = document.createElement('div');
    seam.className = 'poster-seam poster-seam--v';
    seam.style.left = `${(xStarts[index] / widthMm) * 100}%`;
    overlay.append(seam);
  }

  for (let index = 1; index < yStarts.length; index += 1) {
    const seam = document.createElement('div');
    seam.className = 'poster-seam poster-seam--h';
    seam.style.top = `${(yStarts[index] / heightMm) * 100}%`;
    overlay.append(seam);
  }

  for (let row = 0; row < layout.rows; row += 1) {
    for (let col = 0; col < layout.cols; col += 1) {
      const badge = document.createElement('span');
      badge.className = 'poster-badge';
      badge.textContent = String(row * layout.cols + col + 1);
      badge.style.left = `${
        ((xStarts[col] + colWidths[col] / 2) / widthMm) * 100
      }%`;
      badge.style.top = `${
        ((yStarts[row] + rowHeights[row] / 2) / heightMm) * 100
      }%`;
      overlay.append(badge);
    }
  }

  frame.append(overlay);
  el.previewContent.replaceChildren(frame);

  el.previewTitle.textContent = t(
    `Схема листов ${name}`,
    `${name} sheet layout`,
  );
  el.previewSub.textContent =
    image.kind === 'example'
      ? t(
          'Встроенный пример: цветные области пересекают стыки.',
          'Built-in example: coloured areas cross the seams.',
        )
      : defaultSub();
  el.previewBadge.textContent = `${name} · 100%`;

  el.captionTitle.textContent =
    image.kind === 'example' ? t('Пример', 'Example') : image.name;
  el.captionTitle.title =
    image.kind === 'example' ? t('Пример', 'Example') : image.name;
  el.captionMeta.textContent =
    `${formatMeasurement(layout.image.widthMm)} × ` +
    `${formatMeasurement(layout.image.heightMm)} · ${sheetPhrase(
      layout.sheetCount,
      name,
    )} · ${t('сетка', 'grid')} ${layout.cols} × ${layout.rows}`;
  el.captionBadge.textContent = `${layout.sheetCount} ${sheet}`;
  el.previewCaption.hidden = false;

  el.previewOrder.textContent = t(
    'Листы идут слева направо и сверху вниз.',
    'Sheets run left to right and top to bottom.',
  );
  el.calibrationPreviewNote.hidden = !layout.calibrationPage;
  if (layout.calibrationPage) {
    el.calibrationPreviewNote.textContent = t(
      `PDF: ${pagePhrase(layout.pageCount)} = 1 контрольный лист + ` +
        `${layout.sheetCount} ${sheet} с изображением. Контрольный лист ` +
        'стоит первым и не входит в нумерацию листов изображения.',
      `PDF: ${pagePhrase(layout.pageCount)} = 1 calibration sheet + ` +
        `${layout.sheetCount} image ${sheet}. The calibration sheet comes ` +
        'first and is not counted in the image sheet numbers.',
    );
  }
  el.previewInfo.hidden = false;
  el.previewStage.setAttribute('aria-busy', 'false');
}

function overlapZone({ left, top, width, height, axis }) {
  const zone = document.createElement('div');
  zone.className = `poster-overlap poster-overlap--${axis}`;
  zone.style.left = `${left}%`;
  zone.style.top = `${top}%`;
  zone.style.width = `${width}%`;
  zone.style.height = `${height}%`;
  return zone;
}

function uniqueSorted(values) {
  const seen = new Set();
  const result = [];
  for (const value of values) {
    const key = value.toFixed(6);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(value);
  }
  return result.sort((a, b) => a - b);
}

function renderEmptyPreview(kind, message = '') {
  const box = document.createElement('div');
  box.className = 'preview-empty';

  if (kind === 'error') box.classList.add('preview-empty--error');
  if (kind === 'reading') box.classList.add('preview-empty--reading');

  const art = document.createElement('div');
  art.className = 'preview-empty__art';
  art.setAttribute('aria-hidden', 'true');

  const title = document.createElement('h3');
  const text = document.createElement('p');
  const name = paperName(state.paper);

  if (kind === 'reading') {
    title.textContent = t('Открываем изображение…', 'Opening image…');
    text.textContent = t(
      'Настройки прошлой раскладки временно недоступны. Новый файл уже ' +
        'можно выбрать.',
      'The previous layout settings are temporarily unavailable. You can ' +
        'already choose a new file.',
    );
  } else if (kind === 'error') {
    title.textContent = t('Файл не открылся', 'The file did not open');
    text.textContent = message;
  } else if (kind === 'settings') {
    title.textContent = t('Проверьте настройки', 'Check the settings');
    text.textContent = message;
  } else {
    title.textContent = t(
      'Здесь появится схема',
      'Your layout will appear here',
    );
    text.textContent = t(
      'Выберите JPG или PNG либо откройте пример — покажем физический ' +
        'размер, листы и места стыков.',
      'Choose a JPG or PNG or open the example to see the physical size, ' +
        'sheets and seams.',
    );
  }

  box.append(art, title, text);
  el.previewContent.replaceChildren(box);
  el.previewCaption.hidden = true;
  el.previewInfo.hidden = true;
  el.previewBadge.textContent = name;
  el.previewTitle.textContent =
    kind === 'error'
      ? t('Файл не открылся', 'The file did not open')
      : t(`Схема листов ${name}`, `${name} sheet layout`);
  el.previewSub.textContent =
    kind === 'reading'
      ? t('Открываем изображение…', 'Opening image…')
      : defaultSub();
  clearPreviewNote();
  el.previewStage.setAttribute(
    'aria-busy',
    kind === 'reading' ? 'true' : 'false',
  );
}

function setPreviewNote(message) {
  el.previewNote.textContent = message;
  el.previewNote.hidden = false;
}

function clearPreviewNote() {
  el.previewNote.textContent = '';
  el.previewNote.hidden = true;
}

function renderResult(layout) {
  const w = formatMeasurement(layout.image.widthMm);
  const h = formatMeasurement(layout.image.heightMm);
  const name = paperName(layout.paper);

  el.resultSummary.textContent =
    `${w} × ${h} · ${sheetPhrase(layout.sheetCount, name)}`;
  el.physicalSize.textContent = `${w} × ${h}`;
  el.physicalSizeSub.textContent = t('ширина × высота', 'width × height');
  el.sheetCount.textContent = String(layout.sheetCount);
  el.sheetGrid.textContent = t(
    `сетка ${layout.cols} × ${layout.rows}`,
    `grid ${layout.cols} × ${layout.rows}`,
  );
  el.pageCount.textContent = String(layout.pageCount);
  el.pageCountSub.textContent = layout.calibrationPage
    ? t('включая контрольный лист', 'including the calibration sheet')
    : t('листы с изображением', 'image sheets');

  if (state.image?.printCanvas) {
    const widthInches = layout.image.widthMm / 25.4;
    const dpi = Math.round(state.image.printCanvas.width / widthInches);
    el.dpiOut.textContent = `${Math.max(1, dpi)} dpi`;
  } else {
    el.dpiOut.textContent = '—';
  }
  el.dpiSub.textContent = t('эффективное, в PDF', 'effective, in the PDF');

  el.resultBadge.textContent = `${layout.pageCount} ${t('стр.', 'p.')}`;
  el.printHint.hidden = false;
}

function updateInvalidResult() {
  el.resultSummary.textContent = t(
    'Проверьте настройки: ширина, поля и нахлёст должны быть в допустимых ' +
      'пределах, чтобы скачать PDF.',
    'Check the settings: width, margins and overlap must be within their ' +
      'limits before you can download the PDF.',
  );
  el.physicalSize.textContent = '—';
  el.physicalSizeSub.textContent = t('ширина × высота', 'width × height');
  el.sheetCount.textContent = '—';
  el.sheetGrid.textContent = t('нет корректной раскладки', 'no valid layout');
  el.pageCount.textContent = '—';
  el.pageCountSub.textContent = t('исправьте настройки', 'fix the settings');
  el.dpiOut.textContent = '—';
  el.resultBadge.textContent = t('Проверьте', 'Check');
}

function resetResult(message) {
  el.resultSummary.textContent = message;
  el.physicalSize.textContent = '—';
  el.physicalSizeSub.textContent = t('ширина × высота', 'width × height');
  el.sheetCount.textContent = '—';
  el.sheetGrid.textContent = t('листы с изображением', 'image sheets');
  el.pageCount.textContent = '—';
  el.pageCountSub.textContent = t(
    'без контрольного листа',
    'without the calibration sheet',
  );
  el.dpiOut.textContent = '—';
  el.dpiSub.textContent = t('эффективное, в PDF', 'effective, in the PDF');
  el.resultBadge.textContent = t('Локально', 'Local');
  el.printHint.hidden = true;
}

function setBusy(kind) {
  state.busy = kind;
  const busy = Boolean(kind);

  el.fileInput.disabled = kind === 'pdf';
  el.exampleBtn.disabled = busy;
  el.removeImage.disabled = busy || !state.image;
  el.dropzone.classList.toggle('is-busy', kind === 'reading');

  for (const input of layoutInputs) {
    input.disabled = busy;
  }

  el.previewStage.setAttribute(
    'aria-busy',
    kind === 'reading' ? 'true' : 'false',
  );

  updateDownloadState();
}

function updateDownloadState() {
  const generating = state.busy === 'pdf';
  const ready =
    Boolean(state.image) &&
    Boolean(state.layout) &&
    !state.settingsInvalid &&
    !state.busy;

  el.downloadBtn.classList.toggle('is-busy', generating);
  el.downloadBtn.setAttribute('aria-busy', generating ? 'true' : 'false');

  if (generating) {
    el.downloadBtn.disabled = true;
    el.downloadLabel.textContent = t('Готовим PDF…', 'Preparing PDF…');
    el.downloadBtn.dataset.tip = el.downloadLabel.textContent;
    return;
  }

  el.downloadBtn.disabled = !ready;
  el.downloadLabel.textContent = state.pdfError
    ? t('Повторить', 'Try again')
    : t('Скачать PDF', 'Download PDF');
  el.downloadBtn.dataset.tip = el.downloadLabel.textContent;
  setIcon(el.downloadBtn, state.pdfError ? 'icon-rotate' : 'icon-download');
}

function invalidatePdf() {
  state.pdf = null;
  state.pdfError = null;
  el.pdfError.textContent = '';
  el.pdfError.hidden = true;
  setPdfStatus('');
}

function setFileStatus(message, kind = '') {
  el.fileStatus.textContent = message;
  el.fileStatus.classList.toggle('is-success', kind === 'is-success');
  el.fileStatus.classList.toggle('is-error', kind === 'is-error');
}

function setPdfStatus(message, kind = '') {
  el.pdfStatus.textContent = message;
  el.pdfStatus.classList.toggle('is-success', kind === 'is-success');
  el.pdfStatus.classList.toggle('is-error', kind === 'is-error');
}

async function handleDownload() {
  if (settingsFrame) {
    cancelAnimationFrame(settingsFrame);
    settingsFrame = 0;
    if (!state.busy) {
      setFileStatus('');
      applySettings({ fromUser: true });
    }
  }

  if (state.busy) return;
  if (!state.image || !state.layout || state.settingsInvalid) return;

  if (state.pdf) {
    triggerDownload(state.pdf.blob, state.pdf.filename);
    setPdfStatus(
      t(
        `PDF готов: ${pagePhrase(state.pdf.pageCount)}. Схема остаётся на экране.`,
        `PDF ready: ${pagePhrase(state.pdf.pageCount)}. The layout stays on screen.`,
      ),
      'is-success',
    );
    return;
  }

  const layout = state.layout;
  const image = state.image;

  state.pdfError = null;
  el.pdfError.hidden = true;
  el.pdfError.textContent = '';
  setBusy('pdf');
  setPdfStatus(t('Готовим изображение…', 'Preparing the image…'));

  try {
    await nextFrame();
    await document.fonts?.ready;

    const imageJpeg = await canvasToJpeg(image.printCanvas, JPEG_QUALITY);
    const labels = [];

    for (let index = 0; index < layout.tiles.length; index += 1) {
      const tile = layout.tiles[index];

      if (index % 5 === 0) {
        setPdfStatus(
          t(
            `Готовим PDF: лист ${Math.min(index + 1, layout.sheetCount)} ` +
              `из ${layout.sheetCount}…`,
            `Preparing PDF: sheet ${Math.min(index + 1, layout.sheetCount)} ` +
              `of ${layout.sheetCount}…`,
          ),
        );
      }

      const labelCanvas = renderTileLabel(layout, tile);
      labels.push(await canvasToJpeg(labelCanvas, 0.95));

      if (index % 5 === 4) await nextFrame();
    }

    let calibrationLabels = null;
    if (layout.calibrationPage) {
      setPdfStatus(t('Готовим контрольный лист…', 'Preparing the calibration sheet…'));
      const title = renderTextLabel(
        t(
          `Контрольный лист · квадрат 50 × 50 мм${
            state.unit === 'in' ? ' (1,97 × 1,97 дюйм.)' : ''
          }`,
          `Calibration sheet · 50 × 50 mm square${
            state.unit === 'in' ? ' (1.97 × 1.97 in)' : ''
          }`,
        ),
        PDF_LABEL.widthMm,
        PDF_LABEL.heightMm,
      );
      const hint = renderTextLabel(
        t(
          `Стороны квадрата должны быть ровно 50 мм${
            state.unit === 'in' ? ' (1,97 дюйм.)' : ''
          }. Масштаб печати — 100%.`,
          `Square sides must be exactly 50 mm${
            state.unit === 'in' ? ' (1.97 in)' : ''
          }. Print scale 100%.`,
        ),
        CALIBRATION_HINT.widthMm,
        CALIBRATION_HINT.heightMm,
      );
      calibrationLabels = {
        title: await canvasToJpeg(title, 0.95),
        hint: await canvasToJpeg(hint, 0.95),
      };
    }

    setPdfStatus(t('Собираем страницы PDF…', 'Assembling PDF pages…'));
    await nextFrame();

    const pdfBytes = composePdf({
      layout,
      imageJpeg,
      labels,
      calibrationLabels,
      title: t(
        `Печать на ${paperName(layout.paper)}`,
        `Print on ${paperName(layout.paper)}`,
      ),
    });
    const blob = new Blob([pdfBytes], { type: 'application/pdf' });
    const filename = buildPdfFileName(layout, image);

    state.pdf = {
      blob,
      filename,
      pageCount: layout.pageCount,
    };
    state.pdfError = null;
    el.pdfError.hidden = true;
    setPdfStatus(
      t(
        `PDF готов: ${pagePhrase(layout.pageCount)}. Схема остаётся на экране.`,
        `PDF ready: ${pagePhrase(layout.pageCount)}. The layout stays on screen.`,
      ),
      'is-success',
    );
    el.resultBadge.textContent = t('PDF готов', 'PDF ready');

    triggerDownload(blob, filename);
  } catch (error) {
    console.error(t('Не удалось собрать PDF:', 'Could not build the PDF:'), error);
    state.pdf = null;
    state.pdfError = MESSAGES.pdf;
    setPdfStatus('');
    el.pdfError.textContent = MESSAGES.pdf;
    el.pdfError.hidden = false;
    el.resultBadge.textContent = t('Ошибка', 'Error');
  } finally {
    if (state.busy === 'pdf') setBusy(null);
    updateDownloadState();
  }
}

function renderTileLabel(layout, tile) {
  return renderTextLabel(
    t(
      `Лист ${tile.index} из ${layout.sheetCount} · ряд ${tile.row}, ` +
        `колонка ${tile.col}`,
      `Sheet ${tile.index} of ${layout.sheetCount} · row ${tile.row}, ` +
        `column ${tile.col}`,
    ),
    PDF_LABEL.widthMm,
    PDF_LABEL.heightMm,
  );
}

function renderTextLabel(text, widthMm, heightMm) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(widthMm * LABEL_PX_PER_MM));
  canvas.height = Math.max(1, Math.round(heightMm * LABEL_PX_PER_MM));

  const context = canvas.getContext('2d', { alpha: false });
  if (!context) {
    throw new Error(t('Canvas 2D недоступен', 'Canvas 2D is unavailable'));
  }

  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);

  const barWidth = Math.max(6, Math.round(canvas.height * 0.13));
  context.fillStyle = '#2149c9';
  context.fillRect(
    Math.round(barWidth * 0.7),
    Math.round(canvas.height * 0.12),
    barWidth,
    canvas.height - Math.round(canvas.height * 0.24),
  );

  const left = barWidth * 2 + 10;
  const right = Math.round(canvas.width * 0.02);
  const maxTextWidth = canvas.width - left - right;
  const fontStack =
    '"Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif';
  let fontSize = Math.max(12, Math.round(canvas.height * 0.56));

  do {
    context.font = `700 ${fontSize}px ${fontStack}`;
    if (context.measureText(text).width <= maxTextWidth) break;
    fontSize -= 1;
  } while (fontSize > 9);

  context.fillStyle = '#101b33';
  context.textBaseline = 'middle';
  context.fillText(text, left, canvas.height / 2 + 1, maxTextWidth);
  return canvas;
}

function canvasToJpeg(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      async (blob) => {
        if (!blob) {
          reject(
            new Error(t('Не удалось закодировать JPEG', 'Could not encode JPEG')),
          );
          return;
        }

        try {
          const buffer = await blob.arrayBuffer();
          resolve({
            bytes: new Uint8Array(buffer),
            widthPx: canvas.width,
            heightPx: canvas.height,
          });
        } catch (error) {
          reject(error);
        }
      },
      'image/jpeg',
      quality,
    );
  });
}

function buildPdfFileName(layout, image) {
  const base =
    image.kind === 'example'
      ? t('miniServices-primer', 'miniServices-example')
      : sanitizeFileBase(image.name);
  const paper = layout.paper === 'letter' ? 'Letter' : 'A4';

  if (IS_EN) {
    const width = formatNumber(mmToWidth(layout.image.widthMm, state.unit));
    const height = formatNumber(mmToWidth(layout.image.heightMm, state.unit));
    return `${base}-${paper}-${width}x${height}${state.unit}.pdf`;
  }

  const width = Math.round(layout.image.widthCm);
  const height = Math.round(layout.image.heightCm);
  return `${base}-${paper}-${width}x${height}.pdf`;
}

function sanitizeFileBase(name) {
  const withoutExtension = String(name).replace(/\.[^.]+$/, '');
  const safe = withoutExtension
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 70);
  return safe || t('изображение', 'image');
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function assertImageSignature(file) {
  let bytes;
  try {
    bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  } catch {
    throw new UserError(MESSAGES.decode);
  }

  const jpeg =
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff;
  const png =
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a;

  if (!jpeg && !png) {
    throw new UserError(MESSAGES.format);
  }
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => {
      if (typeof image.decode === 'function') {
        image.decode().then(
          () => resolve(image),
          () => resolve(image),
        );
      } else {
        resolve(image);
      }
    };
    image.onerror = () => reject(new Error('decode'));
    image.src = url;
  });
}

function drawPrintCanvas(source) {
  const sourceWidth = source.naturalWidth;
  const sourceHeight = source.naturalHeight;
  const area = sourceWidth * sourceHeight;
  const scale = Math.min(
    1,
    MAX_PRINT_SIDE / Math.max(sourceWidth, sourceHeight),
    Math.sqrt(MAX_PRINT_PIXELS / area),
  );
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const context = canvas.getContext('2d', { alpha: false });
  if (!context) {
    throw new Error(t('Canvas 2D недоступен', 'Canvas 2D is unavailable'));
  }

  context.fillStyle = '#fff';
  context.fillRect(0, 0, width, height);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, 0, 0, width, height);

  if (canvas.width !== width || canvas.height !== height) {
    throw new Error(
      t('Canvas не принял размер изображения', 'Canvas rejected the image size'),
    );
  }

  return canvas;
}

function getExample() {
  if (exampleCache) return exampleCache;

  const widthPx = 3000;
  const heightPx = 2000;
  const canvas = document.createElement('canvas');
  canvas.width = widthPx;
  canvas.height = heightPx;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) {
    throw new Error(t('Canvas 2D недоступен', 'Canvas 2D is unavailable'));
  }

  const fontSans =
    '"Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif';
  const fontSerif = 'Georgia, "Times New Roman", serif';

  context.fillStyle = '#f5f0e3';
  context.fillRect(0, 0, widthPx, heightPx);

  context.strokeStyle = 'rgba(16, 27, 51, 0.075)';
  context.lineWidth = 2;
  for (let x = 0; x <= widthPx; x += 150) {
    context.beginPath();
    context.moveTo(x, 0);
    context.lineTo(x, heightPx);
    context.stroke();
  }
  for (let y = 0; y <= heightPx; y += 150) {
    context.beginPath();
    context.moveTo(0, y);
    context.lineTo(widthPx, y);
    context.stroke();
  }

  context.strokeStyle = '#101b33';
  context.lineWidth = 9;
  context.strokeRect(54, 54, widthPx - 108, heightPx - 108);

  context.fillStyle = '#2149c9';
  context.beginPath();
  context.arc(1800, 640, 505, 0, Math.PI * 2);
  context.fill();

  context.fillStyle = '#e6b83d';
  context.fillRect(0, 1268, widthPx, 132);

  context.fillStyle = '#0c6550';
  roundRect(context, 690, 1490, 430, 260, 80);
  context.fill();

  context.fillStyle = '#d9684a';
  roundRect(context, 2580, 300, 180, 720, 90);
  context.fill();

  context.fillStyle = '#101b33';
  context.font = `700 220px ${fontSerif}`;
  context.textBaseline = 'top';
  context.fillText(t('БОЛЬШОЙ', 'BIG'), 160, 180);
  context.fillText(t('ФОРМАТ', 'FORMAT'), 160, 390);

  context.fillStyle = '#2149c9';
  context.font = `700 96px ${fontSans}`;
  context.fillText('100%', 164, 660);

  context.fillStyle = '#101b33';
  context.font = `650 58px ${fontSans}`;
  context.fillText(
    t('СОБЕРИТЕ ПЛАКАТ A4', 'ASSEMBLE THE POSTER'),
    160,
    1500,
  );

  context.font = `500 34px ${fontSans}`;
  context.fillStyle = 'rgba(16, 27, 51, 0.76)';
  context.fillText(
    t(
      'Цветные области пересекают стыки — так видно, что сборка сошлась.',
      'Colour blocks cross the seams so you can check the assembly.',
    ),
    160,
    1590,
  );

  context.fillStyle = '#101b33';
  context.font = `700 74px ${fontSans}`;
  context.fillText(t('ПРИМЕР', 'EXAMPLE'), 2280, 1580);

  context.fillStyle = 'rgba(255, 253, 248, 0.92)';
  roundRect(context, 1620, 1150, 360, 100, 50);
  context.fill();
  context.fillStyle = '#101b33';
  context.font = `650 36px ${fontSans}`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(t('ПЕЧАТЬ НА A4', 'PRINT AT 100%'), 1800, 1200);
  context.textAlign = 'start';

  const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
  exampleCache = { canvas, dataUrl, widthPx, heightPx };
  return exampleCache;
}

function roundRect(context, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  context.beginPath();
  context.moveTo(x + r, y);
  context.arcTo(x + width, y, x + width, y + height, r);
  context.arcTo(x + width, y + height, x, y + height, r);
  context.arcTo(x, y + height, x, y, r);
  context.arcTo(x, y, x + width, y, r);
  context.closePath();
}

function onDragEnter(event) {
  event.preventDefault();
  event.stopPropagation();
  if (state.busy === 'pdf') return;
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
  if (state.busy === 'pdf') return;
  const file = event.dataTransfer?.files?.[0];
  if (file) handleFile(file);
}

function formatFileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return t('размер неизвестен', 'unknown size');
  }
  if (bytes < 1024) {
    return `${bytes} ${t('Б', 'B')}`;
  }
  if (bytes < 1024 * 1024) {
    return `${formatNumber(bytes / 1024)} ${t('КБ', 'KB')}`;
  }
  return `${formatNumber(bytes / (1024 * 1024))} ${t('МБ', 'MB')}`;
}

function plural(count, one, few, many) {
  const abs = Math.abs(Math.trunc(count));
  const mod10 = abs % 10;
  const mod100 = abs % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
  return many;
}

function storage(name) {
  try {
    return window[name] || null;
  } catch {
    return null;
  }
}

function safeGet(name, key) {
  try {
    return storage(name)?.getItem(key) || null;
  } catch {
    return null;
  }
}

function safeSet(name, key, value) {
  try {
    storage(name)?.setItem(key, value);
  } catch {
    /* Storage can be blocked; language links still work. */
  }
}

function setupLanguageLinks() {
  document.querySelectorAll('[data-set-lang]').forEach((link) => {
    link.addEventListener('click', () => {
      safeSet('localStorage', LANGUAGE_KEY, link.dataset.setLang);
    });
  });
}

function setupLanguageSuggestion() {
  if (!el.langSuggestion) return;

  if (safeGet('sessionStorage', SUGGESTION_KEY)) return;

  const saved = safeGet('localStorage', LANGUAGE_KEY);
  const browser = primaryLanguage(
    window.navigator?.languages?.[0] || window.navigator?.language || '',
  );
  const preferred =
    saved === 'ru' || saved === 'en' ? saved : browser;
  const other = IS_EN ? 'ru' : 'en';

  if (preferred !== other) return;

  el.langSuggestion.hidden = false;

  const dismiss = () => {
    el.langSuggestion.hidden = true;
    safeSet('sessionStorage', SUGGESTION_KEY, '1');
  };

  el.langSuggestionDismiss?.addEventListener('click', dismiss);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !el.langSuggestion.hidden) {
      event.preventDefault();
      dismiss();
    }
  });
}

function nextFrame() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      window.setTimeout(resolve, 0);
    });
  });
}

}
