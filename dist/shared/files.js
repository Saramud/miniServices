/**
 * Persistent result shelf.
 *
 * Results are stored only in this browser. Metadata lives in one object store
 * and blobs in another, so opening the shelf never reads megabytes of file
 * data just to render a list. Nothing here uploads or sends a file anywhere.
 */

import { artifactKindForMime } from './tool-registry.js';

export const FILES_DB_NAME = 'miniServices.files.v1';
export const FILES_DB_VERSION = 1;
export const FILES_LIMIT = 100;
export const LARGE_FILE_BYTES = 100 * 1024 * 1024;
export const DEFAULT_BUDGET_BYTES = 500 * 1024 * 1024;
export const MAX_BUDGET_BYTES = 1.5 * 1024 * 1024 * 1024;
export const MIN_BUDGET_BYTES = 50 * 1024 * 1024;
export const BUDGET_SHARE = 0.2;

const META_STORE = 'files';
const BLOB_STORE = 'blobs';
const CHANNEL_NAME = 'miniServices.files.changed.v1';

const listeners = new Set();
let channel = null;
let dbPromise = null;
let persistRequested = false;

export class FilesError extends Error {
  constructor(code, message = '') {
    super(message || code);
    this.name = 'FilesError';
    this.code = code;
  }
}

export function isFilesSupported() {
  return typeof indexedDB !== 'undefined';
}

export function makeId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `f-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = (event) => reject(event.target.error || transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error('aborted'));
  });
}

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!isFilesSupported()) {
      reject(new FilesError('unsupported'));
      return;
    }
    const request = indexedDB.open(FILES_DB_NAME, FILES_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(META_STORE)) {
        const store = db.createObjectStore(META_STORE, { keyPath: 'id' });
        store.createIndex('batchId', 'batchId', { unique: false });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(BLOB_STORE)) {
        db.createObjectStore(BLOB_STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new FilesError('storage'));
    request.onblocked = () => reject(new FilesError('blocked'));
  }).catch((error) => {
    dbPromise = null;
    throw error instanceof FilesError ? error : new FilesError('storage', error?.message || '');
  });
  return dbPromise;
}

/** text and plain-text are the same family for tool compatibility. */
export function normalizeKind(kind, mime = '') {
  const value = String(kind || artifactKindForMime(mime) || 'file').toLowerCase();
  if (value === 'plain-text' || value === 'txt' || value === 'srt' || value === 'vtt') return 'text';
  return value;
}

export function toolAcceptsKind(tool, kind) {
  if (!tool?.accepts?.length) return false;
  const value = normalizeKind(kind);
  if (tool.accepts.includes(value)) return true;
  if (value === 'text') return tool.accepts.includes('plain-text');
  if (value === 'plain-text') return tool.accepts.includes('text');
  return false;
}

// Shelf entries have a format chosen by the exporting tool. Prefer its
// extension, since TXT, SRT and VTT can all be stored as text/plain.
export function matchesFileInput(item, accept) {
  const rules = accept.toLowerCase().split(',').map(rule => rule.trim()).filter(Boolean);
  const extension = splitFilename(item.filename || item.name || '').ext.toLowerCase();
  if (extension && rules.some(rule => rule.startsWith('.'))) return rules.includes(extension);
  const mime = (item.mime || '').split(';')[0].toLowerCase();
  return !rules.length || rules.some(rule => rule === mime ||
    (rule.endsWith('/*') && mime.startsWith(rule.slice(0, -1))));
}

function normalizeFilename(name, fallback = 'file') {
  const clean = String(name || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/-+/g, '-')
    .replace(/^[.\s-]+|[.\s-]+$/g, '')
    .trim();
  return clean || fallback;
}

export function splitFilename(filename) {
  const ext = filename.match(/\.[a-z0-9]{1,12}$/i)?.[0] || '';
  return { base: filename.slice(0, filename.length - ext.length), ext };
}

/** Only the stem is editable. Accept pasting the complete filename, too. */
export function renamedFilename(original, value) {
  const { base, ext } = splitFilename(original);
  let stem = String(value).trim();
  if (stem === base) return original;
  if (ext && stem.toLowerCase().endsWith(ext.toLowerCase())) stem = stem.slice(0, -ext.length);
  stem = normalizeFilename(stem, '');
  if (!stem || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(stem)) return '';
  const filename = stem + ext;
  return new TextEncoder().encode(filename).length <= 255 ? filename : '';
}

function normalizeOutput(output, index) {
  if (!output || !(output.blob instanceof Blob)) {
    throw new FilesError('blob', 'Result is not a Blob');
  }
  const mime = output.mime || output.blob.type || '';
  const kind = normalizeKind(output.kind, mime);
  return {
    blob: output.blob,
    filename: normalizeFilename(output.filename || output.name, `file-${index + 1}`),
    mime,
    kind,
    metadata: output.metadata && typeof output.metadata === 'object' ? { ...output.metadata } : {},
  };
}

export async function filesBudget() {
  let quota = 0;
  try {
    const estimate = await navigator.storage?.estimate?.();
    quota = Number(estimate?.quota) || 0;
  } catch {
    quota = 0;
  }
  const share = quota > 0
    ? Math.min(MAX_BUDGET_BYTES, quota * BUDGET_SHARE)
    : DEFAULT_BUDGET_BYTES;
  return Math.max(MIN_BUDGET_BYTES, share);
}

async function requestPersistence() {
  if (persistRequested) return;
  persistRequested = true;
  try {
    const storage = navigator.storage;
    if (!storage?.persist || !storage?.persisted) return;
    if (await storage.persisted()) return;
    await storage.persist();
  } catch {
    /* Persistence is a hint; the shelf still works without it. */
  }
}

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
      listener();
    } catch {
      /* A broken listener must not stop the shelf. */
    }
  }
}

function broadcast() {
  notify();
  try {
    getChannel()?.postMessage({ type: 'changed' });
  } catch {
    /* Cross-tab updates are optional. */
  }
}

export function subscribe(listener) {
  listeners.add(listener);
  getChannel();
  return () => listeners.delete(listener);
}

/** Metadata only: never loads blobs into memory. */
export async function listFiles() {
  if (!isFilesSupported()) return [];
  const db = await openDb();
  const tx = db.transaction(META_STORE, 'readonly');
  const records = await requestResult(tx.objectStore(META_STORE).getAll());
  return records
    .filter((record) => record && record.id)
    .sort((left, right) => (right.createdAt || 0) - (left.createdAt || 0));
}

export async function filesCount() {
  try {
    return (await listFiles()).length;
  } catch {
    return 0;
  }
}

export async function filesUsage() {
  try {
    return (await listFiles()).reduce((sum, item) => sum + (Number(item.size) || 0), 0);
  } catch {
    return 0;
  }
}

export async function getFileBlob(id) {
  if (!isFilesSupported() || !id) return null;
  const db = await openDb();
  const tx = db.transaction(BLOB_STORE, 'readonly');
  const record = await requestResult(tx.objectStore(BLOB_STORE).get(id));
  if (record?.bytes instanceof ArrayBuffer) return new Blob([record.bytes], { type: record.mime });
  return record?.blob instanceof Blob ? record.blob : null;
}

/**
 * Save a batch of outputs as one group. A single result is a group of one.
 * The caller decides when to save; no result is persisted automatically.
 */
export async function saveFiles(outputs, {
  sourceTool = '',
  batchId = makeId(),
  createdAt = Date.now(),
  batchLabel = '',
} = {}) {
  if (!Array.isArray(outputs) || !outputs.length) throw new FilesError('empty');
  const items = outputs.map((output, index) => normalizeOutput(output, index));
  const existing = await listFiles();
  if (existing.length + items.length > FILES_LIMIT) throw new FilesError('full');
  const budget = await filesBudget();
  const used = existing.reduce((sum, item) => sum + (Number(item.size) || 0), 0);
  const total = items.reduce((sum, item) => sum + item.blob.size, 0);
  if (used + total > budget) throw new FilesError('budget');

  const db = await openDb();
  const saved = items.map((item, order) => ({
    id: makeId(), batchId, batchLabel, filename: item.filename,
    size: item.blob.size, kind: item.kind, mime: item.mime,
    sourceTool, createdAt, order, metadata: item.metadata,
  }));
  async function writeBatch(buffers) {
    const tx = db.transaction([META_STORE, BLOB_STORE], 'readwrite');
    const metaStore = tx.objectStore(META_STORE);
    const blobStore = tx.objectStore(BLOB_STORE);
    const put = (meta, i) => blobStore.put(buffers
      ? { id: meta.id, bytes: buffers[i], mime: meta.mime }
      : { id: meta.id, blob: items[i].blob });
    // WebKit may stall the transaction if several unsupported Blob writes
    // are pending at once. Check the first write before queueing the rest.
    put(saved[0], 0).onsuccess = () => {
      saved.forEach((meta, i) => {
        if (i > 0) put(meta, i);
        metaStore.put(meta);
      });
    };
    await transactionDone(tx);
  }
  try {
    await writeBatch();
  } catch (error) {
    // Some WebKit stores reject Blob values but accept the same bytes.
    // Only materialize the files after a failed Blob write, never on rename.
    if (error?.name === 'UnknownError' && /blob/i.test(error.message)) {
      try {
        const buffers = [];
        for (const item of items) buffers.push(await item.blob.arrayBuffer());
        await writeBatch(buffers);
      } catch (retryError) {
        throw new FilesError(retryError?.name === 'QuotaExceededError' ? 'quota' : 'storage');
      }
    } else {
      throw new FilesError(error?.name === 'QuotaExceededError' ? 'quota' : 'storage', error?.message);
    }
  }
  void requestPersistence();
  broadcast();
  return { batchId, items: saved };
}

/** Update just the metadata, keeping the same blob, batch and ordering. */
export async function renameFile(id, original, filename) {
  if (!filename || renamedFilename(original, filename) !== filename) throw new FilesError('name');
  const db = await openDb();
  const tx = db.transaction(META_STORE, 'readwrite');
  const store = tx.objectStore(META_STORE);
  const request = store.get(id);
  let updated = false;
  request.onsuccess = () => {
    const item = request.result;
    if (!item || item.filename !== original) return;
    store.put({ ...item, filename });
    updated = true;
  };
  await transactionDone(tx);
  if (!updated) throw new FilesError('changed');
  broadcast();
}

export function deleteFile(id) {
  return deleteFiles(id ? [id] : []);
}

export async function deleteFiles(ids) {
  if (!ids.length) return false;
  const db = await openDb();
  const tx = db.transaction([META_STORE, BLOB_STORE], 'readwrite');
  for (const id of ids) {
    tx.objectStore(META_STORE).delete(id);
    tx.objectStore(BLOB_STORE).delete(id);
  }
  await transactionDone(tx);
  broadcast();
  return true;
}

export async function deleteBatch(batchId) {
  if (!batchId) return false;
  const db = await openDb();
  const transaction = db.transaction([META_STORE, BLOB_STORE], 'readwrite');
  const metaStore = transaction.objectStore(META_STORE);
  const blobStore = transaction.objectStore(BLOB_STORE);
  let removed = 0;
  const keysRequest = metaStore.index('batchId').getAllKeys(batchId);
  keysRequest.onsuccess = () => {
    for (const key of keysRequest.result) {
      metaStore.delete(key);
      blobStore.delete(key);
      removed += 1;
    }
  };
  await transactionDone(transaction);
  broadcast();
  return removed > 0;
}

export async function clearFiles() {
  if (!isFilesSupported()) return;
  const db = await openDb();
  const tx = db.transaction([META_STORE, BLOB_STORE], 'readwrite');
  tx.objectStore(META_STORE).clear();
  tx.objectStore(BLOB_STORE).clear();
  await transactionDone(tx);
  broadcast();
}

export function groupFiles(files) {
  const groups = new Map();
  for (const file of files) {
    const key = file.batchId || file.id;
    let group = groups.get(key);
    if (!group) {
      group = {
        batchId: key,
        createdAt: file.createdAt || 0,
        sourceTool: file.sourceTool || '',
        items: [],
        totalSize: 0,
      };
      groups.set(key, group);
    }
    group.items.push(file);
    group.totalSize += Number(file.size) || 0;
    group.createdAt = Math.max(group.createdAt, file.createdAt || 0);
  }
  for (const group of groups.values()) {
    group.items.sort((left, right) => (left.order || 0) - (right.order || 0));
  }
  return [...groups.values()].sort((left, right) => right.createdAt - left.createdAt);
}

export function formatBytes(bytes, lang = 'ru') {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} ${lang === 'en' ? 'B' : 'Б'}`;
  const units = lang === 'en' ? ['KB', 'MB', 'GB'] : ['КБ', 'МБ', 'ГБ'];
  let number = value / 1024;
  let index = 0;
  while (number >= 1024 && index < units.length - 1) {
    number /= 1024;
    index += 1;
  }
  const rounded = number >= 10 ? Math.round(number) : Math.round(number * 10) / 10;
  return `${rounded} ${units[index]}`;
}

export function formatFileDate(timestamp, lang = 'ru') {
  const value = Number(timestamp);
  if (!value) return '';
  try {
    return new Intl.DateTimeFormat(lang === 'en' ? 'en' : 'ru', {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(value));
  } catch {
    return '';
  }
}
