import { PdfBuilder } from '../pechat-na-a4/lib/pdf.js';

/** A readable, reflowed PDF; source layouts are deliberately not reproduced. */
export async function exportTextPdf(pages, { signal, title = 'Translation' } = {}) {
  const pdf = new PdfBuilder({ title });
  const canvas = document.createElement('canvas');
  canvas.width = 1240; canvas.height = 1754;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('canvas');
  const margin = 90, lineHeight = 32, bottom = canvas.height - margin;
  let y;
  function begin(label) {
    context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = '#172033'; context.font = '22px sans-serif'; context.fillText(label, margin, 55);
    context.font = '24px sans-serif'; y = margin + lineHeight;
  }
  async function flush() {
    signal?.throwIfAborted();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.94));
    if (!blob) throw new Error('canvas');
    const image = pdf.addJpegImage(new Uint8Array(await blob.arrayBuffer()), { width: canvas.width, height: canvas.height });
    pdf.addPage({ widthPt: 595.276, heightPt: 841.89, content: 'q\n595.276 0 0 841.89 0 0 cm\n/Im Do\nQ', xobjects: { Im: image } });
  }
  try {
    for (let index = 0; index < pages.length; index += 1) {
      const label = `${index + 1} / ${pages.length}`;
      begin(label);
      if (!pages[index]) { await flush(); continue; }
      for (const paragraph of pages[index].split('\n')) {
        // Character wrapping also handles long URLs and languages without spaces.
        let line = '';
        for (const character of paragraph) {
          if (context.measureText(line + character).width > canvas.width - 2 * margin) {
            context.fillText(line, margin, y); y += lineHeight; line = '';
            if (y > bottom) { await flush(); begin(label + ' +'); }
          }
          line += character;
        }
        context.fillText(line, margin, y); y += lineHeight;
        if (y > bottom) { await flush(); begin(label + ' +'); }
      }
      // Avoid an empty continuation page when text exactly fills the previous one.
      if (y > margin + lineHeight) await flush();
    }
    signal?.throwIfAborted();
    return new Blob([pdf.toUint8Array()], { type: 'application/pdf' });
  } finally { canvas.width = 0; canvas.height = 0; }
}
