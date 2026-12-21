/**
 * Cross-page job registry.
 *
 * Internal navigation keeps tool pages alive. Track their processing state
 * in this tab. The original storage-backed registry remains available to
 * tools that also report interrupted work across document loads.
 *
 * Statuses:
 *   running     - the tool page is alive and working
 *   interrupted - the page went away while the job was running
 *   failed      - the tool reported an error
 *   done        - finished, ready to open on the original page
 *   partial     - finished with some results or warnings
 */
import { toolByPath } from './tool-registry.js';
import { currentSiteBase } from './site-path.js';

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
    partial: 'частично',
    open: 'Открыть',
    badge: 'Задача',
  },
  en: {
    running: (percent) => (percent === null ? 'running' : `${percent}%`),
    interrupted: 'interrupted',
    failed: 'failed',
    done: 'ready',
    partial: 'partial',
    open: 'Open',
    badge: 'Task',
  },
};

let channel = null;
const backgroundJobs = new Map();
const badges = new Map();
let badgeList;
let baseTitle = '';
let titleObserver = null;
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
  renderTabTitle();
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

export function getActiveJobs() {
  const jobs = new Map();
  for (const [route, job] of backgroundJobs) jobs.set(route, job);
  const stored = getJob();
  if (stored && !jobs.has(stored.route)) jobs.set(stored.route, stored);
  return [...jobs.values()].map((job) => (
    job.page ? job : { ...job, page: pageForRoute(job.route) }
  ));
}

export function startJob({ tool, route }) {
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

export function updateJob(id, progress) {
  const job = ownedJob(id);
  if (!job || job.status !== 'running') return;
  const now = Date.now();
  const next = { ...job, updatedAt: now };
  if (progress === null) {
    next.progress = null;
  } else if (typeof progress === 'number' && Number.isFinite(progress)) {
    next.progress = Math.min(1, Math.max(0, progress));
  }

  // ffmpeg reports progress many times per second. Writing localStorage on
  // every tick would jank the page, so same-percent updates are coalesced.
  const percent =
    typeof next.progress === 'number' ? Math.round(next.progress * 100) : null;
  const burst =
    typeof progress === 'number' &&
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
 * Acknowledge a result or error once the user returns to its tool.
 */
export function clearFinishedJob() {
  const job = getJob();
  if (!job || !['done', 'failed'].includes(job.status)) return;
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
  return route === location.pathname + location.search;
}

function pageForRoute(route) {
  if (!route) return null;
  const path = String(route).split('?')[0].replace(/\/index\.html$/, '/');
  const base = currentSiteBase();
  return toolByPath(path.startsWith(base) ? path.slice(base.length) : path);
}

function jobToolTitle(job, lang) {
  const labels = TOOL_LABELS[job.tool] || { ru: 'Задача', en: 'Task' };
  const page = job.page || pageForRoute(job.route);
  return (lang === 'en' ? page?.titleEn : page?.titleRu) || labels[lang] || labels.ru;
}

function progressFraction(bar) {
  if (!bar) return null;
  if (bar.tagName === 'PROGRESS') {
    if (bar.hasAttribute('value')) {
      const max = Number(bar.getAttribute('max')) || 1;
      const value = Number(bar.getAttribute('value'));
      if (Number.isFinite(value) && max > 0) {
        const fraction = value / max;
        return fraction >= 0 && fraction <= 1 ? fraction : null;
      }
    }
    const position = Number(bar.position);
    return Number.isFinite(position) && position > 0 && position <= 1 ? position : null;
  }
  const raw = bar.getAttribute('aria-valuenow');
  if (raw === null || raw === '') return null;
  const now = Number(raw);
  const max = Number(bar.getAttribute('aria-valuemax') || 100);
  if (!Number.isFinite(now) || !(max > 0)) return null;
  const fraction = now / max;
  return fraction >= 0 && fraction <= 1 ? fraction : null;
}

function activeWork(scopeDocument = document) {
  const body = scopeDocument?.body;
  if (!body) return null;
  const ai = body.querySelector('.ai-box[data-tool-state="processing"]');
  const owner = ai || (body.dataset.toolState === 'processing' ? body : null);
  if (!owner) return null;
  const bar = owner.querySelector('progress:not([hidden]), [role="progressbar"]');
  return { owner, fraction: progressFraction(bar) };
}

function renderTabTitle() {
  if (typeof document === 'undefined') return;
  const lang = currentLanguage();
  const strings = TEXT[lang];
  const active = activeWork(document);
  const stored = getJob();
  let title = baseTitle || document.title;
  if (active) {
    const percent = active.fraction === null ? null : Math.round(active.fraction * 100);
    title = percent === null ? `⏳ ${title}` : `${percent}% · ${title}`;
  } else if (stored && sameRoute(stored.route) && stored.status === 'running') {
    const percent = typeof stored.progress === 'number' ? Math.round(stored.progress * 100) : null;
    title = percent === null ? `⏳ ${title}` : `${percent}% · ${title}`;
  } else {
    const jobs = [];
    for (const job of backgroundJobs.values()) {
      if (!sameRoute(job.route)) jobs.push(job);
    }
    if (stored && !sameRoute(stored.route) && !backgroundJobs.has(stored.route)) {
      jobs.push(stored);
    }
    const running = jobs.filter((job) => job.status === 'running');
    if (running.length) {
      const job = running[running.length - 1];
      const percent = typeof job.progress === 'number' ? Math.round(job.progress * 100) : null;
      const label = jobToolTitle(job, lang) + (running.length > 1 ? ` (+${running.length - 1})` : '');
      title = percent === null ? `⏳ ${label}` : `${percent}% · ${label}`;
    } else {
      const finished = jobs.find((job) =>
        ['done', 'partial', 'failed', 'interrupted'].includes(job.status),
      );
      if (finished) {
        const label = jobToolTitle(finished, lang);
        if (finished.status === 'done') title = `✓ ${label} — ${strings.done}`;
        else if (finished.status === 'partial') title = `◐ ${label} — ${strings.partial}`;
        else if (finished.status === 'failed') title = `✕ ${label} — ${strings.failed}`;
        else title = `⚠ ${label} — ${strings.interrupted}`;
      }
    }
  }
  if (title && document.title !== title) document.title = title;
}

function badgeText(job) {
  const lang = currentLanguage();
  const strings = TEXT[lang];
  const labels = TOOL_LABELS[job.tool] || { ru: 'Задача', en: 'Task' };
  const tool = (lang === 'en' ? job.page?.titleEn : job.page?.titleRu) || labels[lang] || labels.ru;
  if (job.status === 'running') {
    const percent =
      typeof job.progress === 'number' ? Math.round(job.progress * 100) : null;
    return `${tool}: ${strings.running(percent)}`;
  }
  if (job.status === 'interrupted') return `${tool}: ${strings.interrupted}`;
  if (job.status === 'done') return `${tool}: ${strings.done}`;
  if (job.status === 'partial') return `${tool}: ${strings.partial}`;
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

// Observe only the outgoing task, never the whole document or its file data.
// The view key (including query) is stable even on browser Back/Forward.
export function trackBackgroundJob(body, route) {
  const owner = body.querySelector('.ai-box[data-tool-state="processing"]') || body;
  if (owner.dataset.toolState !== 'processing') return;
  const path = route.split('?')[0].replace(/\/index\.html$/, '/');
  const base = currentSiteBase();
  const page = toolByPath(path.startsWith(base) ? path.slice(base.length) : path);
  const bar = owner.querySelector('progress:not([hidden]), [role="progressbar"]');
  const job = { route, page, status: 'running', progress: null };
  const sync = () => {
    const state = owner.dataset.toolState;
    if (state !== 'processing') {
      observer.disconnect();
      if (state === 'success') job.status = 'done';
      else if (state === 'partial-success') job.status = 'partial';
      else if (state === 'error') job.status = 'failed';
      else backgroundJobs.delete(route);
    } else if (bar) {
      const fraction = bar.tagName === 'PROGRESS' ? bar.position
        : Number(bar.getAttribute('aria-valuenow')) / Number(bar.getAttribute('aria-valuemax') || 100);
      job.progress = fraction > 0 && fraction <= 1 ? fraction : null;
    }
  };
  const observer = new MutationObserver(() => {
    const previous = badgeText(job);
    sync();
    const changed = !backgroundJobs.has(route) || previous !== badgeText(job);
    if (changed) notify();
    else renderTabTitle();
  });
  job.observer = observer;
  observer.observe(owner, { attributeFilter: ['data-tool-state'] });
  if (bar) observer.observe(bar, { attributeFilter: ['value', 'max', 'aria-valuenow', 'aria-valuemax'] });
  backgroundJobs.set(route, job);
  sync();
}

function updateBadge(badge, job) {
  const lang = currentLanguage();
  const label = badgeText(job);
  const text = badge.querySelector('.job-badge__label');
  if (text.textContent === label && badge.lang === lang) return;
  badge.lang = lang;
  badge.dataset.status = job.status;
  badge.href = job.route;
  badge.hidden = false;
  text.textContent = label;
  badge.setAttribute('title', label);
  badge.setAttribute(
    'aria-label',
    `${TEXT[lang].badge}: ${label}. ${TEXT[lang].open}`,
  );
}

function renderBadge() {
  if (typeof document === 'undefined') return;
  const header = document.querySelector('.site-header__inner');
  if (!header) return;
  const jobs = new Map(backgroundJobs);
  const stored = getJob();
  if (stored && !sameRoute(stored.route) && !jobs.has(stored.route)) jobs.set(stored.route, stored);
  for (const [route, badge] of badges) {
    if (jobs.has(route)) continue;
    badge.remove();
    badges.delete(route);
  }
  if (!jobs.size) {
    badgeList?.remove();
    return;
  }
  if (!badgeList) {
    badgeList = document.createElement('div');
    badgeList.className = 'job-list';
  }
  if (badgeList.parentNode !== header) {
    header.insertBefore(badgeList, header.querySelector('.site-nav, .files-button, .lang-switch'));
  }
  for (const [route, job] of jobs) {
    let badge = badges.get(route);
    if (!badge) {
      badge = createBadge();
      badges.set(route, badge);
      badge.addEventListener('click', (event) => {
        if (backgroundJobs.has(route) || getJob()?.route === route) return;
        event.preventDefault();
        renderBadge();
      });
    }
    updateBadge(badge, job);
    if (badge.parentNode !== badgeList) badgeList.append(badge);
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
  const route = location.pathname + location.search;
  backgroundJobs.get(route)?.observer.disconnect();
  backgroundJobs.delete(route);
  bindGlobalBadgeListeners();
  baseTitle = document.title || baseTitle;
  if (titleObserver) titleObserver.disconnect();
  titleObserver = null;
  if (typeof MutationObserver === 'function' && document.body) {
    titleObserver = new MutationObserver(() => renderTabTitle());
    titleObserver.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: [
        'data-tool-state',
        'value',
        'max',
        'aria-valuenow',
        'aria-valuemax',
      ],
    });
  }
  renderBadge();
  renderTabTitle();
}
