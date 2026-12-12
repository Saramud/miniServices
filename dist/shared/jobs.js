/**
 * Cross-page job registry.
 *
 * Static pages unload on navigation, so a running conversion cannot survive a
 * link click. This module keeps the *state* of the last job in localStorage so
 * every page can show what happened and link back to the tool, and it keeps the
 * chosen input file in IndexedDB so the tool can offer it again after a return.
 *
 * Statuses:
 *   running     - the tool page is alive and working
 *   interrupted - the page went away while the job was running
 *   failed      - the tool reported an error
 *   done        - finished; the record is cleared because the result only
 *                 exists in the page that produced it
 */

const JOB_KEY = 'miniServices.job.v1';
const TOOL_KEY = 'miniServices.job.tool.v1';
const CHANNEL_NAME = 'miniServices.jobs.v1';
const MAX_AGE_MS = 60 * 60 * 1000;
const DB_NAME = 'miniServices';
const DB_VERSION = 1;
const INPUT_STORE = 'inputs';

const TOOL_LABELS = {
  'video-convert': { ru: 'Видео', en: 'Video' },
  'video-srt': { ru: 'Субтитры', en: 'Subtitles' },
  'photo-pdf': { ru: 'PDF', en: 'PDF' },
};

const TEXT = {
  ru: {
    running: (percent) => (percent === null ? 'идёт' : `${percent}%`),
    interrupted: 'прервано',
    failed: 'ошибка',
    done: 'готово',
    open: 'Открыть',
    badge: 'Задача',
  },
  en: {
    running: (percent) => (percent === null ? 'running' : `${percent}%`),
    interrupted: 'interrupted',
    failed: 'failed',
    done: 'ready',
    open: 'Open',
    badge: 'Task',
  },
};

let channel = null;
let badge = null;
let lastJobWriteAt = 0;
let lastJobPercent = null;
const listeners = new Set();

function getChannel() {
  if (channel !== null) return channel;
  if (typeof BroadcastChannel !== 'function') {
    channel = false;
    return channel;
  }
  try {
    channel = new BroadcastChannel(CHANNEL_NAME);
    channel.addEventListener('message', () => notify());
  } catch {
    channel = false;
  }
  return channel;
}

function notify() {
  for (const listener of listeners) {
    try {
      listener(getJob());
    } catch {
      /* A broken listener must not stop the others. */
    }
  }
  renderBadge();
}

function broadcast() {
  const open = getChannel();
  if (open) {
    try {
      open.postMessage({ type: 'change' });
    } catch {
      /* Posting is best-effort. */
    }
  }
}

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getJob() {
  let raw = '';
  try {
    raw = localStorage.getItem(JOB_KEY) || '';
  } catch {
    return null;
  }
  if (!raw) return null;
  let job;
  try {
    job = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!job || typeof job !== 'object' || !job.tool || !job.status) return null;
  if (Date.now() - Number(job.updatedAt || 0) > MAX_AGE_MS) {
    clearJob();
    return null;
  }
  return job;
}

function writeJob(job) {
  try {
    localStorage.setItem(JOB_KEY, JSON.stringify(job));
    localStorage.setItem(TOOL_KEY, job.tool);
  } catch {
    return;
  }
  notify();
  broadcast();
}

export function startJob({ tool, route, detail = '' }) {
  const now = Date.now();
  const id = `${tool}-${now.toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 7)}`;
  lastJobWriteAt = now;
  lastJobPercent = null;
  writeJob({
    id,
    tool,
    route: route || location.pathname,
    detail,
    status: 'running',
    progress: null,
    startedAt: now,
    updatedAt: now,
  });
  return id;
}

// Tools call update/fail/finish with the id they got from startJob. A page that
// keeps working in the background must never touch a job started elsewhere.
function ownedJob(id) {
  if (!id) return null;
  const job = getJob();
  if (!job || job.id !== id) return null;
  return job;
}

export function updateJob(id, progress, detail) {
  const job = ownedJob(id);
  if (!job || job.status !== 'running') return;
  const now = Date.now();
  const next = { ...job, updatedAt: now };
  if (progress === null) {
    next.progress = null;
  } else if (typeof progress === 'number' && Number.isFinite(progress)) {
    next.progress = Math.min(1, Math.max(0, progress));
  }
  if (typeof detail === 'string') next.detail = detail;

  // ffmpeg reports progress many times per second. Writing localStorage on
  // every tick would jank the page, so same-percent updates are coalesced.
  const percent =
    typeof next.progress === 'number' ? Math.round(next.progress * 100) : null;
  const burst =
    typeof progress === 'number' &&
    detail === undefined &&
    percent === lastJobPercent &&
    now - lastJobWriteAt < 750;
  if (burst) return;
  lastJobWriteAt = now;
  lastJobPercent = percent;
  writeJob(next);
}

export function failJob(id) {
  const job = ownedJob(id);
  if (!job) return;
  writeJob({ ...job, status: 'failed', updatedAt: Date.now() });
}

/**
 * Marks a job as finished. The result itself stays in the page that produced
 * it — with client-side navigation that page keeps living, so the header badge
 * can lead straight back to the ready file.
 */
export function finishJob(id) {
  const job = ownedJob(id);
  if (!job || job.status !== 'running') return;
  writeJob({ ...job, status: 'done', progress: 1, updatedAt: Date.now() });
}

export function interruptJob(id) {
  const job = ownedJob(id);
  if (!job || job.status !== 'running') return;
  // The page went away mid-run, so the engine is gone even if the tool
  // happened to report an error while unloading. "Interrupted" is the truth.
  writeJob({ ...job, status: 'interrupted', updatedAt: Date.now() });
}

/**
 * Drops a finished job once the user is back on the tool page that owns the
 * result. Called after client-side navigation.
 */
export function clearFinishedJob() {
  const job = getJob();
  if (!job || job.status !== 'done') return;
  if (sameRoute(job.route)) clearJob();
}

export function clearJob(id) {
  if (id) {
    const job = getJob();
    if (job && job.id !== id) return;
  }
  lastJobPercent = null;
  try {
    localStorage.removeItem(JOB_KEY);
    localStorage.removeItem(TOOL_KEY);
  } catch {
    return;
  }
  notify();
  broadcast();
}

/* ---------------------------------------------------------------- inputs */

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('indexeddb'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(INPUT_STORE)) {
        db.createObjectStore(INPUT_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch((error) => {
    dbPromise = null;
    throw error;
  });
  return dbPromise;
}

async function withStore(mode, action) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(INPUT_STORE, mode);
    const store = tx.objectStore(INPUT_STORE);
    let result;
    try {
      result = action(store);
    } catch (error) {
      reject(error);
      return;
    }
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function saveInput(file, tool, { persist = false } = {}) {
  if (!persist) return false;
  if (!file || typeof file.arrayBuffer !== 'function') return false;
  try {
    await withStore('readwrite', (store) =>
      store.put(
        {
          blob: file,
          name: file.name,
          type: file.type,
          size: file.size,
          tool,
          savedAt: Date.now(),
        },
        'current',
      ),
    );
    return true;
  } catch {
    return false;
  }
}

export async function loadInput(tool, { persist = false } = {}) {
  if (!persist) return null;
  try {
    const db = await openDb();
    const record = await new Promise((resolve, reject) => {
      const tx = db.transaction(INPUT_STORE, 'readonly');
      const request = tx.objectStore(INPUT_STORE).get('current');
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
    if (!record || !record.blob) return null;
    if (tool && record.tool !== tool) return null;
    if (Date.now() - Number(record.savedAt || 0) > MAX_AGE_MS) {
      await clearInput();
      return null;
    }
    return record;
  } catch {
    return null;
  }
}

export async function clearInput() {
  try {
    await withStore('readwrite', (store) => store.delete('current'));
  } catch {
    /* Storage may be unavailable; nothing to clear. */
  }
}

/* ----------------------------------------------------------------- queues */

const QUEUE_SLOT = 'queue';

export async function saveQueue(records, tool, { persist = false } = {}) {
  if (!persist) return false;
  if (!Array.isArray(records) || !records.length) return false;
  const plain = records
    .filter((record) => record && record.blob && !record.temporary)
    .map((record) => ({
      blob: record.blob,
      name: record.name || '',
      rotation: Number(record.rotation) || 0,
    }));
  if (!plain.length) {
    await clearQueue();
    return false;
  }
  try {
    await withStore('readwrite', (store) =>
      store.put({ records: plain, tool, savedAt: Date.now() }, QUEUE_SLOT),
    );
    return true;
  } catch {
    return false;
  }
}

export async function loadQueue(tool, { persist = false } = {}) {
  if (!persist) return null;
  try {
    const db = await openDb();
    const record = await new Promise((resolve, reject) => {
      const tx = db.transaction(INPUT_STORE, 'readonly');
      const request = tx.objectStore(INPUT_STORE).get(QUEUE_SLOT);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
    if (!record || !Array.isArray(record.records) || !record.records.length) {
      return null;
    }
    if (tool && record.tool !== tool) return null;
    if (Date.now() - Number(record.savedAt || 0) > MAX_AGE_MS) {
      await clearQueue();
      return null;
    }
    return record.records;
  } catch {
    return null;
  }
}

export async function clearQueue() {
  try {
    await withStore('readwrite', (store) => store.delete(QUEUE_SLOT));
  } catch {
    /* Storage may be unavailable; nothing to clear. */
  }
}

/* ----------------------------------------------------------------- badge */

function currentLanguage() {
  return String(document.documentElement.lang || 'ru')
    .toLowerCase()
    .startsWith('en')
    ? 'en'
    : 'ru';
}

function sameRoute(route) {
  const normalize = (value) => {
    const path = String(value || '/').split('?')[0].split('#')[0];
    return path.endsWith('/') ? path : `${path}/`;
  };
  return normalize(route) === normalize(location.pathname);
}

function badgeText(job) {
  const lang = currentLanguage();
  const strings = TEXT[lang];
  const labels = TOOL_LABELS[job.tool] || { ru: 'Задача', en: 'Task' };
  const tool = labels[lang] || labels.ru;
  if (job.status === 'running') {
    const percent =
      typeof job.progress === 'number' ? Math.round(job.progress * 100) : null;
    return `${tool}: ${strings.running(percent)}`;
  }
  if (job.status === 'interrupted') return `${tool}: ${strings.interrupted}`;
  if (job.status === 'done') return `${tool}: ${strings.done}`;
  return `${tool}: ${strings.failed}`;
}

function createBadge() {
  const link = document.createElement('a');
  link.className = 'job-badge';
  link.hidden = true;
  link.innerHTML =
    '<span class="job-badge__dot" aria-hidden="true"></span>' +
    '<span class="job-badge__label"></span>' +
    '<span class="job-badge__arrow" aria-hidden="true">→</span>';
  return link;
}

function renderBadge() {
  if (!badge) return;
  const job = getJob();
  if (!job || sameRoute(job.route)) {
    badge.remove();
    return;
  }
  const lang = currentLanguage();
  const label = badgeText(job);
  badge.dataset.status = job.status;
  badge.href = job.route;
  badge.hidden = false;
  badge.querySelector('.job-badge__label').textContent = label;
  const detail = job.detail ? ` · ${job.detail}` : '';
  badge.setAttribute('title', `${label}${detail}`);
  badge.setAttribute(
    'aria-label',
    `${TEXT[lang].badge}: ${label}${detail}. ${TEXT[lang].open}`,
  );
  if (!badge.isConnected) {
    const header = document.querySelector('.site-header__inner');
    header?.insertBefore(badge, header.querySelector('.site-nav'));
  }
}

let badgeClickBound = false;

function bindGlobalBadgeListeners() {
  if (badgeClickBound) return;
  badgeClickBound = true;
  window.addEventListener('storage', (event) => {
    if (event.key === JOB_KEY) notify();
  });
  getChannel();
  window.setInterval(renderBadge, 15000);
}

export function initJobBadge() {
  if (typeof document === 'undefined') return;
  if (badge && badge.isConnected) return;
  const header = document.querySelector('.site-header__inner');
  if (!header) return;

  // Cached pages keep their own badge inside their detached header. When a
  // page is restored, replace that stale element instead of adding a second.
  header.querySelectorAll('.job-badge').forEach((old) => old.remove());

  badge = createBadge();
  bindGlobalBadgeListeners();
  badge.addEventListener('click', (event) => {
    // Re-check freshness: an expired job must not navigate anywhere.
    if (!getJob()) {
      event.preventDefault();
      renderBadge();
    }
  });
  renderBadge();
  return badge;
}
