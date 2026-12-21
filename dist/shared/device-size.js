const MIB = 1024 ** 2;

// Advisory input size per GiB of reported RAM. Kept for callers that only
// need a conservative hint; enforced limits are calculated below.
const MIB_PER_GIB = { video: 32, transcription: 16, image: 8, subtitles: 1 };

// Actual runtime limits scale with the device. Every profile has an absolute
// service ceiling so a misreported capability can never unlock an unsafe file.
// The baseline (used when the browser reports no capability at all) stays in
// each tool as MAX_*_BYTES: 200 MiB for video/transcription, 25 MiB for photos.
const LIMIT_PROFILES = {
  video: { mibPerGiB: 64, minMiB: 32, ceilingMiB: 1024 },
  transcription: {
    mibPerGiB: 64,
    minMiB: 32,
    ceilingMiB: 1024,
    durationMinutesPerGiB: 7.5,
    minDurationMinutes: 10,
    maxDurationMinutes: 120,
  },
  image: { mibPerGiB: 8, minMiB: 4, ceilingMiB: 25 },
  subtitles: { mibPerGiB: 1, minMiB: 1, ceilingMiB: null },
  pdf: { mibPerGiB: 32, minMiB: 32, ceilingMiB: 512 },
};

const KIND_TEXT = {
  video: { ru: 'видео', en: 'video' },
  transcription: { ru: 'аудио и распознавания речи', en: 'audio and speech recognition' },
  image: { ru: 'фото', en: 'photos' },
  subtitles: { ru: 'субтитров', en: 'subtitles' },
  pdf: { ru: 'PDF', en: 'PDF' },
};

function numberLocale(value, locale) {
  return Number(value).toLocaleString(locale === 'en' ? 'en' : 'ru');
}

export function recommendedMiB(kind, memoryGiB, maxBytes) {
  if (!Number.isFinite(memoryGiB) || memoryGiB <= 0) return null;
  const estimate = Math.max(1, Math.floor(memoryGiB * MIB_PER_GIB[kind]));
  return Math.min(estimate, maxBytes === undefined ? Infinity : maxBytes / MIB);
}

/**
 * Estimates usable device memory in GiB from browser hints.
 *
 * Chrome caps navigator.deviceMemory at 8 GiB, so many cores are used as an
 * additional desktop signal; browsers without deviceMemory fall back to a
 * conservative core-based estimate. Returns null when nothing is reported.
 */
export function deviceCapabilityGiB(scope = globalThis) {
  const nav = scope?.navigator;
  const memory = Number(nav?.deviceMemory);
  const cores = Number(nav?.hardwareConcurrency);
  const hasMemory = Number.isFinite(memory) && memory > 0;
  const hasCores = Number.isFinite(cores) && cores > 0;
  if (hasMemory) {
    if (memory >= 8 && hasCores && cores >= 24) return 16;
    return memory;
  }
  if (hasCores) {
    if (cores >= 16) return 8;
    if (cores >= 8) return 4;
    if (cores >= 4) return 2;
    return 1;
  }
  return null;
}

/**
 * Full limit calculation, including the reason behind the final number.
 * Returned fields are plain data so callers can localize them consistently.
 */
export function deviceLimitInfo(
  kind,
  { fallbackMiB, fallbackSeconds = 10 * 60, scope = globalThis } = {},
) {
  const profile = LIMIT_PROFILES[kind];
  const tierGiB = deviceCapabilityGiB(scope);
  const fallback =
    Number.isFinite(fallbackMiB) && fallbackMiB > 0 ? fallbackMiB : null;
  const memory = Number(scope?.navigator?.deviceMemory);
  const cores = Number(scope?.navigator?.hardwareConcurrency);
  const memoryGiB = Number.isFinite(memory) && memory > 0 ? memory : null;
  const threadCount = Number.isFinite(cores) && cores > 0 ? cores : null;

  const rawLimitMiB = profile && tierGiB !== null
    ? Math.max(profile.minMiB, Math.floor(tierGiB * profile.mibPerGiB))
    : null;
  let limitMiB;
  if (!profile) limitMiB = fallback;
  else if (tierGiB === null) limitMiB = fallback ?? profile.ceilingMiB ?? null;
  else {
    limitMiB = rawLimitMiB;
    if (profile.ceilingMiB !== null) {
      limitMiB = Math.min(limitMiB, profile.ceilingMiB);
    }
  }

  const cappedByService = Boolean(
    profile &&
      tierGiB !== null &&
      profile.ceilingMiB !== null &&
      rawLimitMiB >= profile.ceilingMiB,
  );

  let durationSeconds = null;
  let durationMinutes = null;
  let durationCappedByService = false;
  if (kind === 'transcription' && profile) {
    if (tierGiB === null) {
      durationSeconds = fallbackSeconds;
    } else {
      const rawMinutes = Math.max(
        profile.minDurationMinutes,
        Math.round(tierGiB * profile.durationMinutesPerGiB),
      );
      durationCappedByService = rawMinutes >= profile.maxDurationMinutes;
      durationSeconds = Math.min(profile.maxDurationMinutes, rawMinutes) * 60;
    }
    durationMinutes = Math.round(durationSeconds / 60);
  }

  return {
    kind,
    profile,
    tierGiB,
    memoryGiB,
    cores: threadCount,
    fallbackMiB: fallback,
    rawLimitMiB,
    limitMiB,
    ceilingMiB: profile?.ceilingMiB ?? null,
    cappedByService,
    durationSeconds,
    durationMinutes,
    durationCappedByService,
  };
}

/**
 * Enforced per-file limit in MiB for a tool kind.
 * `fallbackMiB` is the static baseline for devices that expose nothing.
 */
export function deviceLimitMiB(
  kind,
  { fallbackMiB, scope = globalThis } = {},
) {
  return deviceLimitInfo(kind, { fallbackMiB, scope }).limitMiB;
}

export function deviceLimitBytes(
  kind,
  { fallbackBytes, scope = globalThis } = {},
) {
  const fallbackMiB =
    Number.isFinite(fallbackBytes) && fallbackBytes > 0
      ? fallbackBytes / MIB
      : undefined;
  const mib = deviceLimitMiB(kind, { fallbackMiB, scope });
  return mib === null ? null : Math.round(mib) * MIB;
}

/**
 * Transcription duration scales with the same capability estimate: a weak
 * device keeps the 10-minute baseline, while a desktop can use up to 2 hours.
 */
export function deviceTranscriptionDurationSeconds({
  fallbackSeconds = 10 * 60,
  scope = globalThis,
} = {}) {
  return deviceLimitInfo('transcription', { fallbackSeconds, scope }).durationSeconds;
}

function sourceDescription(info, ru) {
  const parts = [];
  if (info.memoryGiB !== null) {
    parts.push(
      ru
        ? `около ${numberLocale(info.memoryGiB, 'ru')} ГиБ ОЗУ`
        : `about ${info.memoryGiB} GiB RAM`,
    );
  }
  if (info.cores !== null) {
    parts.push(ru ? `${info.cores} потоков` : `${info.cores} threads`);
  }
  return parts.join(ru ? ' и ' : ' and ');
}

/**
 * Explains why the current device got this limit, for the visible hint and
 * for file-rejection messages. `part: 'duration'` explains the transcription
 * duration limit instead of the byte limit.
 */
export function deviceLimitReason(
  kind,
  {
    fallbackBytes,
    fallbackSeconds = 10 * 60,
    locale = 'ru',
    part = 'size',
    scope = globalThis,
  } = {},
) {
  const ru = locale !== 'en';
  const info = deviceLimitInfo(kind, {
    fallbackMiB:
      Number.isFinite(fallbackBytes) && fallbackBytes > 0
        ? fallbackBytes / MIB
        : undefined,
    fallbackSeconds,
    scope,
  });
  const name = KIND_TEXT[kind]?.[ru ? 'ru' : 'en'] || kind;
  if (part === 'duration' && kind === 'transcription') {
    const minutes = info.durationMinutes;
    if (info.tierGiB === null) {
      return ru
        ? `Браузер не сообщает объём памяти и число потоков, поэтому действует базовый лимит длительности — до ${minutes} минут.`
        : `The browser does not report memory or threads, so the baseline duration limit of up to ${minutes} minutes applies.`;
    }
    if (info.durationCappedByService) {
      return ru
        ? `Для вашего устройства доступен максимум сервиса — до ${minutes} минут. Это ограничение защищает память браузера при длинной записи.`
        : `Your device gets the maximum service duration limit — up to ${minutes} minutes. This protects browser memory on long recordings.`;
    }
    const source = sourceDescription(info, ru);
    return ru
      ? `Лимит длительности для вашего устройства — до ${minutes} минут (браузер сообщает ${source}). На устройстве с большей памятью — до ${info.profile.maxDurationMinutes} минут.`
      : `The duration limit for your device is up to ${minutes} minutes (browser reports ${source}). A device with more memory can use up to ${info.profile.maxDurationMinutes} minutes.`;
  }

  const mib = info.limitMiB;
  if (info.tierGiB === null) {
    return ru
      ? `Браузер не сообщает объём памяти и число потоков, поэтому действует базовый лимит — ${mib} МиБ.`
      : `The browser does not report memory or threads, so the baseline limit of ${mib} MiB applies.`;
  }
  if (info.cappedByService) {
    return ru
      ? `Для вашего устройства доступен максимум сервиса для ${name} — ${mib} МиБ. Это ограничение защищает память браузера от перегрузки.`
      : `Your device gets the maximum service limit for ${name} — ${mib} MiB. This protects browser memory from overloading.`;
  }
  const source = sourceDescription(info, ru);
  const tail = info.ceilingMiB !== null && info.ceilingMiB > mib
    ? (ru
        ? ` На устройстве с большей памятью доступно до ${info.ceilingMiB} МиБ.`
        : ` A device with more memory can use up to ${info.ceilingMiB} MiB.`)
    : '';
  return ru
    ? `Лимит для вашего устройства — ${mib} МиБ: браузер сообщает ${source}.${tail}`
    : `The limit for your device is ${mib} MiB: the browser reports ${source}.${tail}`;
}

export function addDeviceSizeHint(
  input,
  { kind, maxBytes, scope = globalThis } = {},
) {
  const ru = document.documentElement.lang === 'ru';
  const locale = ru ? 'ru' : 'en';
  const fallbackMiB =
    Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes / MIB : undefined;
  const info = deviceLimitInfo(kind, { fallbackMiB, scope });
  const details = input.closest('.file-pick').querySelector('.device-size');
  const label = details.querySelector('#deviceSizeLabel');
  const value = details.querySelector('#deviceSizeValue');
  label.textContent = ru ? 'Лимит для вашего устройства' : 'Limit for your device';
  value.textContent = info.limitMiB === null
    ? (ru ? 'Не задан' : 'No fixed limit')
    : (ru ? `до ${info.limitMiB} МиБ` : `up to ${info.limitMiB} MiB`);
  const note = details.querySelector('p');
  const sizeReason = deviceLimitReason(kind, {
    fallbackBytes: maxBytes,
    locale,
    scope,
  });
  const durationReason = kind === 'transcription'
    ? deviceLimitReason('transcription', {
        fallbackBytes: maxBytes,
        locale,
        part: 'duration',
        scope,
      })
    : '';
  const caveat = ru
    ? 'Фактический результат также зависит от свободной памяти и содержимого файла.'
    : 'The actual result also depends on available memory and file contents.';
  const parts = [sizeReason];
  if (durationReason && info.tierGiB !== null) parts.push(durationReason);
  else if (durationReason && info.tierGiB === null) {
    parts[0] = ru
      ? `Браузер не сообщает объём памяти и число потоков, поэтому действуют базовые лимиты: до ${info.limitMiB} МиБ и до ${info.durationMinutes} минут.`
      : `The browser does not report memory or threads, so the baseline limits apply: up to ${info.limitMiB} MiB and up to ${info.durationMinutes} minutes.`;
  }
  parts.push(caveat);
  note.textContent = parts.join(' ');
}
