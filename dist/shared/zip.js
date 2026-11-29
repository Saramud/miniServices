/**
 * Small dependency-free ZIP writer using the "store" method.
 *
 * Compression is not needed: the files inside are already compressed JPEGs or
 * PNGs. Storing avoids pulling a DEFLATE implementation into the static site.
 * Names are UTF-8 (bit 11), paths are flattened and duplicates get -2, -3…
 */

const encoder = new TextEncoder();
const CRC_TABLE = makeCrcTable();

function makeCrcTable() {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
}

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function normalizeZipName(name) {
  const cleaned = String(name || 'file')
    .replaceAll('\\', '-')
    .replaceAll('/', '-')
    .replace(/[\u0000-\u001f<>:"|?*]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.\s-]+|[.\s-]+$/g, '');
  return cleaned || 'file';
}

export function uniqueZipName(name, used) {
  const base = normalizeZipName(name);
  const key = base.toLowerCase();
  if (!used.has(key)) {
    used.add(key);
    return base;
  }

  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : '';

  for (let index = 2; index < 10_000; index += 1) {
    const candidate = `${stem}-${index}${ext}`;
    const candidateKey = candidate.toLowerCase();
    if (!used.has(candidateKey)) {
      used.add(candidateKey);
      return candidate;
    }
  }

  const fallback = `${stem}-${Date.now()}${ext}`;
  used.add(fallback.toLowerCase());
  return fallback;
}

function dosDateTime(date = new Date()) {
  const time =
    (Math.max(0, date.getHours()) << 11) |
    (Math.max(0, date.getMinutes()) << 5) |
    Math.floor(Math.max(0, date.getSeconds()) / 2);
  const day =
    ((Math.max(1980, date.getFullYear()) - 1980) << 9) |
    ((date.getMonth() + 1) << 5) |
    Math.max(1, date.getDate());
  return { time, day };
}

function u16(value) {
  return [value & 0xff, (value >>> 8) & 0xff];
}

function u32(value) {
  return [
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 24) & 0xff,
  ];
}

class ByteSink {
  #chunks = [];
  length = 0;

  push(bytes) {
    const chunk = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    this.#chunks.push(chunk);
    this.length += chunk.length;
  }

  toUint8Array() {
    const out = new Uint8Array(this.length);
    let offset = 0;
    for (const chunk of this.#chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }
}

/**
 * @param {{name: string, bytes: Uint8Array|ArrayBuffer, date?: Date}[]} entries
 */
export function buildZip(entries) {
  const sink = new ByteSink();
  const central = [];
  const usedNames = new Set();
  const now = new Date();
  let offset = 0;

  for (const entry of entries || []) {
    const name = uniqueZipName(entry.name, usedNames);
    const nameBytes = encoder.encode(name);
    const data =
      entry.bytes instanceof Uint8Array
        ? entry.bytes
        : new Uint8Array(entry.bytes);
    const crc = crc32(data);
    const { time, day } = dosDateTime(entry.date || now);

    const localOffset = offset;
    const local = new Uint8Array(30 + nameBytes.length);
    const view = new DataView(local.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 0x0800, true);
    view.setUint16(8, 0, true);
    view.setUint16(10, time, true);
    view.setUint16(12, day, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, data.length, true);
    view.setUint32(22, data.length, true);
    view.setUint16(26, nameBytes.length, true);
    view.setUint16(28, 0, true);
    local.set(nameBytes, 30);

    sink.push(local);
    sink.push(data);
    offset += local.length + data.length;

    central.push({ nameBytes, crc, size: data.length, localOffset, time, day });
  }

  const centralOffset = offset;
  for (const item of central) {
    const record = new Uint8Array(46 + item.nameBytes.length);
    const view = new DataView(record.buffer);
    view.setUint32(0, 0x02014b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 20, true);
    view.setUint16(8, 0x0800, true);
    view.setUint16(10, 0, true);
    view.setUint16(12, item.time, true);
    view.setUint16(14, item.day, true);
    view.setUint32(16, item.crc, true);
    view.setUint32(20, item.size, true);
    view.setUint32(24, item.size, true);
    view.setUint16(28, item.nameBytes.length, true);
    view.setUint16(30, 0, true);
    view.setUint16(32, 0, true);
    view.setUint16(34, 0, true);
    view.setUint16(36, 0, true);
    view.setUint32(38, 0, true);
    view.setUint32(42, item.localOffset, true);
    record.set(item.nameBytes, 46);

    sink.push(record);
    offset += record.length;
  }

  const centralSize = offset - centralOffset;
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(4, 0, true);
  endView.setUint16(6, 0, true);
  endView.setUint16(8, central.length, true);
  endView.setUint16(10, central.length, true);
  endView.setUint32(12, centralSize, true);
  endView.setUint32(16, centralOffset, true);
  endView.setUint16(20, 0, true);
  sink.push(end);

  return sink.toUint8Array();
}
