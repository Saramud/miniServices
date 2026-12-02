import { makeIcon } from './icons.js';

const MIB = 1024 ** 2;

// Advisory input size per GiB of reported RAM. Encoded file size doesn't
// measure the working set: transcription also loads a model, photos expand
// into pixel buffers, and subtitle cues become text and DOM nodes.
const MIB_PER_GIB = { video: 32, transcription: 16, image: 8, subtitles: 1 };

export function recommendedMiB(kind, memoryGiB, maxBytes) {
  if (!Number.isFinite(memoryGiB) || memoryGiB <= 0) return null;
  const estimate = Math.max(1, Math.floor(memoryGiB * MIB_PER_GIB[kind]));
  return Math.min(estimate, maxBytes === undefined ? Infinity : maxBytes / MIB);
}

export function addDeviceSizeHint(input, { kind, maxBytes }) {
  const ru = document.documentElement.lang === 'ru';
  const memory = navigator.deviceMemory;
  const estimate = recommendedMiB(kind, memory, maxBytes);
  const cap = maxBytes === undefined ? null : maxBytes / MIB;
  const size = estimate ?? cap;
  const details = document.createElement('details');
  details.className = 'device-size';
  const summary = document.createElement('summary');
  const label = document.createElement('span');
  const value = document.createElement('strong');
  if (estimate !== null) {
    label.textContent = ru ? 'Ориентир для одного файла на вашем устройстве' : 'Suggested file size on this device';
  } else {
    label.textContent = ru ? 'Лимит сервиса на один файл' : 'Service limit per file';
  }
  value.textContent = size === null
    ? (ru ? 'Не задан' : 'No fixed limit')
    : (ru ? `до ${size} МиБ` : `up to ${size} MiB`);
  value.id = 'deviceSizeValue';
  label.id = 'deviceSizeLabel';
  summary.append(label, value, makeIcon('icon-chevron-down'));

  const note = document.createElement('p');
  if (estimate === null) {
    note.textContent = ru
      ? 'Браузер не сообщает объём оперативной памяти. Размер файла, который удастся обработать, зависит от свободной памяти и содержимого файла.'
      : 'This browser does not report device memory. The file size it can process depends on available memory and file contents.';
  } else {
    const limitText = cap === null
      ? (ru ? 'У сервиса нет фиксированного лимита на файл.' : 'This service has no fixed file size limit.')
      : (ru ? `Сервис принимает файлы до ${cap} МиБ.` : `The service accepts files up to ${cap} MiB.`);
    note.textContent = ru
      ? `Браузер сообщает около ${memory.toLocaleString('ru')} ГиБ оперативной памяти. Ориентир учитывает тип обработки. Фактический размер зависит от свободной памяти и содержимого файла. ${limitText}`
      : `The browser reports about ${memory} GiB of RAM. The estimate accounts for the type of processing. Actual capacity depends on available memory and file contents. ${limitText}`;
  }
  details.append(summary, note);
  input.closest('.file-pick').append(details);
  input.setAttribute('aria-describedby', [input.getAttribute('aria-describedby'), label.id, value.id].filter(Boolean).join(' '));
}
