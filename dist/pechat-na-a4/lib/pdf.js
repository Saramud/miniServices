/**
 * Small dependency-free PDF 1.4 writer.
 *
 * It writes classic indirect objects and a byte-accurate xref table, which is
 * enough for A4 pages, vector crop marks, and JPEG image XObjects produced by
 * a canvas. No compression, fonts, or third-party code is required.
 */

const encoder = new TextEncoder();

export function formatPdfNumber(value) {
  if (!Number.isFinite(value)) {
    throw new Error('PDF: получено недопустимое число.');
  }
  const rounded = Math.round(value * 1000) / 1000;
  const fixed = rounded.toFixed(3).replace(/\.?0+$/, '');
  return fixed === '-0' ? '0' : fixed;
}

function pdfTextString(value) {
  const text = String(value);
  if (/^[\x20-\x7E]*$/.test(text)) {
    return `(${text
      .replaceAll('\\', '\\\\')
      .replaceAll('(', '\\(')
      .replaceAll(')', '\\)')})`;
  }

  let hex = 'FEFF';
  for (let i = 0; i < text.length; i += 1) {
    hex += text.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
  }
  return `<${hex}>`;
}

export class PdfBuilder {
  #objects = [];
  #pageIds = [];
  #built = null;

  constructor({ title = 'miniServices', creator = 'miniServices' } = {}) {
    this.title = title;
    this.creator = creator;

    this.catalogId = this.#addObject('<< /Type /Catalog /Pages 2 0 R >>');
    this.pagesId = this.#addObject('<< /Type /Pages /Kids [] /Count 0 >>');
  }

  #addObject(dict, stream = null) {
    const id = this.#objects.length + 1;
    this.#objects.push({ dict, stream });
    return id;
  }

  /**
   * Adds a baseline JPEG as an image XObject.
   * @param {Uint8Array} jpegBytes
   * @param {{width: number, height: number, colorSpace?: string, interpolate?: boolean}} options
   */
  addJpegImage(
    jpegBytes,
    { width, height, colorSpace = 'DeviceRGB', interpolate = true } = {},
  ) {
    if (!(jpegBytes instanceof Uint8Array)) {
      jpegBytes = new Uint8Array(jpegBytes);
    }
    if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
      throw new Error('PDF: у JPEG-изображения неверные размеры.');
    }

    return this.#addObject(
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} ` +
        `/ColorSpace /${colorSpace} /BitsPerComponent 8 /Filter /DCTDecode ` +
        `/Interpolate ${interpolate ? 'true' : 'false'} /Length ${jpegBytes.length} >>`,
      jpegBytes,
    );
  }

  addContentStream(content) {
    const bytes =
      typeof content === 'string' ? encoder.encode(content) : content;
    if (!(bytes instanceof Uint8Array)) {
      throw new Error('PDF: содержимое страницы должно быть строкой или Uint8Array.');
    }
    return this.#addObject(`<< /Length ${bytes.length} >>`, bytes);
  }

  /**
   * Adds one page. Sizes are in PDF points, not millimetres.
   */
  addPage({ widthPt, heightPt, content, xobjects = {} }) {
    if (!Number.isFinite(widthPt) || widthPt <= 0 || !Number.isFinite(heightPt) || heightPt <= 0) {
      throw new Error('PDF: у страницы неверные размеры MediaBox.');
    }

    const contentId = this.addContentStream(content);
    const xobjectEntries = Object.entries(xobjects);
    const xobjectDict = xobjectEntries.length
      ? ` /XObject << ${xobjectEntries
          .map(([name, id]) => `/${name} ${id} 0 R`)
          .join(' ')} >>`
      : '';

    const pageId = this.#addObject(
      `<< /Type /Page /Parent ${this.pagesId} 0 R ` +
        `/MediaBox [0 0 ${formatPdfNumber(widthPt)} ${formatPdfNumber(heightPt)}] ` +
        `/Resources <<${xobjectDict} >> /Contents ${contentId} 0 R >>`,
    );

    this.#pageIds.push(pageId);
    return pageId;
  }

  toUint8Array() {
    if (this.#built) return this.#built;

    this.#objects[this.pagesId - 1].dict =
      `<< /Type /Pages /Kids [${this.#pageIds
        .map((id) => `${id} 0 R`)
        .join(' ')}] /Count ${this.#pageIds.length} >>`;

    const infoId = this.#addObject(
      `<< /Producer ${pdfTextString(this.creator)} ` +
        `/Creator ${pdfTextString(this.creator)} ` +
        `/Title ${pdfTextString(this.title)} >>`,
    );

    const chunks = [];
    const offsets = new Array(this.#objects.length + 1).fill(0);
    let offset = 0;

    const push = (bytes) => {
      chunks.push(bytes);
      offset += bytes.length;
    };

    push(encoder.encode('%PDF-1.4\n'));
    push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

    this.#objects.forEach((object, index) => {
      const id = index + 1;
      offsets[id] = offset;
      push(encoder.encode(`${id} 0 obj\n${object.dict}\n`));

      if (object.stream) {
        push(encoder.encode('stream\n'));
        push(object.stream);
        push(encoder.encode('\nendstream\n'));
      }

      push(encoder.encode('endobj\n'));
    });

    const xrefOffset = offset;
    push(encoder.encode(`xref\n0 ${this.#objects.length + 1}\n`));
    push(encoder.encode('0000000000 65535 f \n'));
    for (let id = 1; id <= this.#objects.length; id += 1) {
      push(
        encoder.encode(
          `${String(offsets[id]).padStart(10, '0')} 00000 n \n`,
        ),
      );
    }

    push(
      encoder.encode(
        `trailer\n<< /Size ${this.#objects.length + 1} /Root ` +
          `${this.catalogId} 0 R /Info ${infoId} 0 R >>\n` +
          `startxref\n${xrefOffset}\n%%EOF\n`,
      ),
    );

    const totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const bytes = new Uint8Array(totalLength);
    let cursor = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, cursor);
      cursor += chunk.length;
    }

    this.#built = bytes;
    return bytes;
  }
}

export { pdfTextString };
