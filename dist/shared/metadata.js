/**
 * Byte-level metadata inspection and removal for JPEG, PNG and WebP.
 *
 * Removing metadata chunks is lossless: pixels and animation frames are not
 * re-encoded. JPEG EXIF orientation is read first; when the orientation is not
 * 1, the caller must bake it into pixels before dropping the tag.
 */

function readU16(bytes, offset, little) {
  return little
    ? bytes[offset] | (bytes[offset + 1] << 8)
    : (bytes[offset] << 8) | bytes[offset + 1];
}

function readU32(bytes, offset, little) {
  return little
    ? (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0
    : ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function writeU32(bytes, offset, value, little) {
  if (little) {
    bytes[offset] = value & 0xff;
    bytes[offset + 1] = (value >>> 8) & 0xff;
    bytes[offset + 2] = (value >>> 16) & 0xff;
    bytes[offset + 3] = (value >>> 24) & 0xff;
  } else {
    bytes[offset] = (value >>> 24) & 0xff;
    bytes[offset + 1] = (value >>> 16) & 0xff;
    bytes[offset + 2] = (value >>> 8) & 0xff;
    bytes[offset + 3] = value & 0xff;
  }
}

function ascii(bytes, offset, length) {
  return String.fromCharCode(...bytes.slice(offset, offset + length));
}

function startsWith(bytes, offset, text) {
  if (offset + text.length > bytes.length) return false;
  for (let index = 0; index < text.length; index += 1) {
    if (bytes[offset + index] !== text.charCodeAt(index)) return false;
  }
  return true;
}

export function jpegOrientation(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) break;
    const marker = bytes[offset + 1];
    if (marker === 0xda || marker === 0xd9) break;
    const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (length < 2 || offset + 2 + length > bytes.length) break;
    if (marker === 0xe1 && startsWith(bytes, offset + 4, 'Exif\0\0')) {
      const tiff = offset + 10;
      if (tiff + 8 <= bytes.length) {
        const little = startsWith(bytes, tiff, 'II');
        const big = startsWith(bytes, tiff, 'MM');
        if (little || big) {
          const ifdOffset = readU32(bytes, tiff + 4, little);
          const ifd = tiff + ifdOffset;
          if (ifd + 2 <= bytes.length) {
            const count = readU16(bytes, ifd, little);
            for (let index = 0; index < count; index += 1) {
              const entry = ifd + 2 + index * 12;
              if (entry + 12 > bytes.length) break;
              if (readU16(bytes, entry, little) === 0x0112) {
                const value = readU16(bytes, entry + 8, little);
                if (value >= 1 && value <= 8) return value;
              }
            }
          }
        }
      }
    }
    offset += 2 + length;
  }
  return 1;
}

export function jpegMetadata(bytes) {
  const found = [];
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return found;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) break;
    const marker = bytes[offset + 1];
    if (marker === 0xda || marker === 0xd9) break;
    const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (length < 2 || offset + 2 + length > bytes.length) break;
    if (marker === 0xe1) {
      if (startsWith(bytes, offset + 4, 'Exif\0\0')) found.push('EXIF');
      else if (startsWith(bytes, offset + 4, 'http://ns.adobe.com/xap/1.0/')) found.push('XMP');
    }
    if (marker === 0xed) found.push('IPTC');
    if (marker === 0xfe) found.push('comment');
    offset += 2 + length;
  }
  return found;
}

export function stripJpegMetadata(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return bytes.slice();
  const chunks = [bytes.slice(0, 2)];
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) {
      chunks.push(bytes.slice(offset));
      break;
    }
    const marker = bytes[offset + 1];
    if (marker === 0xda) {
      chunks.push(bytes.slice(offset));
      break;
    }
    if (marker === 0xd9) {
      chunks.push(bytes.slice(offset, offset + 2));
      break;
    }
    const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (length < 2 || offset + 2 + length > bytes.length) {
      chunks.push(bytes.slice(offset));
      break;
    }
    const segment = bytes.slice(offset, offset + 2 + length);
    const remove = marker === 0xe1 || marker === 0xed || marker === 0xfe;
    if (!remove) chunks.push(segment);
    offset += 2 + length;
  }
  return concat(chunks);
}

function concat(chunks) {
  const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

const PNG_METADATA = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function isPng(bytes) {
  return PNG_SIGNATURE.every((value, index) => bytes[index] === value);
}

export function pngMetadata(bytes) {
  const found = [];
  if (!isPng(bytes)) return found;
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = readU32(bytes, offset, false);
    const type = ascii(bytes, offset + 4, 4);
    if (offset + 12 + length > bytes.length) break;
    if (type === 'eXIf') found.push('EXIF');
    if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') found.push('text');
    if (type === 'tIME') found.push('time');
    offset += 12 + length;
    if (type === 'IEND') break;
  }
  return [...new Set(found)];
}

export function stripPngMetadata(bytes) {
  if (!isPng(bytes)) return bytes.slice();
  const chunks = [bytes.slice(0, 8)];
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = readU32(bytes, offset, false);
    const type = ascii(bytes, offset + 4, 4);
    const end = offset + 12 + length;
    if (end > bytes.length) break;
    if (!PNG_METADATA.has(type)) chunks.push(bytes.slice(offset, end));
    offset = end;
    if (type === 'IEND') break;
  }
  if (offset < bytes.length) chunks.push(bytes.slice(offset));
  return concat(chunks);
}

function isWebp(bytes) {
  return bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP';
}

export function webpMetadata(bytes) {
  const found = [];
  if (!isWebp(bytes)) return found;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const type = ascii(bytes, offset, 4);
    const length = readU32(bytes, offset + 4, true);
    if (offset + 8 + length > bytes.length) break;
    if (type === 'EXIF') found.push('EXIF');
    if (type === 'XMP ') found.push('XMP');
    offset += 8 + length + (length & 1);
  }
  return found;
}

export function stripWebpMetadata(bytes) {
  if (!isWebp(bytes)) return bytes.slice();
  const chunks = [bytes.slice(0, 12)];
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const type = ascii(bytes, offset, 4);
    const length = readU32(bytes, offset + 4, true);
    const end = offset + 8 + length + (length & 1);
    if (end > bytes.length) break;
    if (type !== 'EXIF' && type !== 'XMP ') chunks.push(bytes.slice(offset, end));
    offset = end;
  }
  if (offset < bytes.length) chunks.push(bytes.slice(offset));
  const out = concat(chunks);
  writeU32(out, 4, out.length - 8, true);
  return out;
}

export function metadataReport(bytes, mime = '') {
  if (mime === 'image/png' || isPng(bytes)) return pngMetadata(bytes);
  if (mime === 'image/webp' || isWebp(bytes)) return webpMetadata(bytes);
  if (mime === 'image/jpeg' || (bytes[0] === 0xff && bytes[1] === 0xd8)) return jpegMetadata(bytes);
  return [];
}

export function stripImageMetadata(bytes, mime = '') {
  if (mime === 'image/png' || isPng(bytes)) return stripPngMetadata(bytes);
  if (mime === 'image/webp' || isWebp(bytes)) return stripWebpMetadata(bytes);
  if (mime === 'image/jpeg' || (bytes[0] === 0xff && bytes[1] === 0xd8)) return stripJpegMetadata(bytes);
  return bytes.slice();
}
