/**
 * Short-lived references to files produced by a tool.
 *
 * A tool always owns its own inputs and results. The registry exists only for
 * an explicit, user-initiated handoff: the source page creates records that
 * point at the same Blobs, the destination consumes them and the records are
 * released. No file data is put into a URL, storage or a network request.
 */

const records = new Map();
let sequence = 0;

export const ARTIFACT_BUDGET = 100;

export class ArtifactError extends Error {
  constructor(code, message = '') {
    super(message || code);
    this.name = 'ArtifactError';
    this.code = code;
  }
}

function nextId() {
  sequence += 1;
  return `art-${Date.now().toString(36)}-${sequence.toString(36)}`;
}

/**
 * @param {{
 *   kind: string,
 *   blob: Blob,
 *   filename: string,
 *   mime?: string,
 *   metadata?: object,
 *   sourceTool?: string,
 *   parentIds?: string[],
 *   revision?: number
 * }} input
 */
export function createArtifact({
  kind,
  blob,
  filename,
  mime = '',
  metadata = {},
  sourceTool = '',
  parentIds = [],
  revision = 0,
}) {
  if (!(blob instanceof Blob)) throw new ArtifactError('blob');
  const record = {
    id: nextId(),
    kind,
    mime: mime || blob.type || '',
    filename: filename || 'file',
    size: blob.size,
    blob,
    metadata: { ...metadata },
    createdAt: Date.now(),
    sourceTool,
    parentIds: [...parentIds],
    revision,
    refs: 1,
  };
  records.set(record.id, record);
  trimToBudget();
  return record;
}

export function getArtifact(id) {
  return records.get(id) || null;
}

export function retainArtifact(id) {
  const record = records.get(id);
  if (!record) return null;
  record.refs += 1;
  return record;
}

export function releaseArtifact(id) {
  const record = records.get(id);
  if (!record) return false;
  record.refs -= 1;
  if (record.refs <= 0) records.delete(id);
  return record.refs <= 0;
}

export function invalidateArtifacts(predicate = () => true) {
  for (const [id, record] of records) {
    if (predicate(record)) records.delete(id);
  }
}

export function clearArtifacts() {
  records.clear();
}

export function artifactCount() {
  return records.size;
}

/** Oldest unreferenced records go first; a busy transfer is never evicted. */
function trimToBudget() {
  if (records.size <= ARTIFACT_BUDGET) return;
  for (const [id, record] of records) {
    if (records.size <= ARTIFACT_BUDGET) break;
    if (record.refs <= 1) records.delete(id);
  }
}

/** The destination owns the new File; the Blob itself is shared, not copied. */
export function artifactToFile(record, fallbackType = '') {
  if (!record) throw new ArtifactError('missing');
  return new File([record.blob], record.filename, {
    type: record.mime || fallbackType || record.blob.type,
  });
}
