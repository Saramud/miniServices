import { PdfBuilder, formatPdfNumber as n } from '../pechat-na-a4/lib/pdf.js';

export function idPhotoSize(widthMM, heightMM, dpi) {
  if (![widthMM, heightMM, dpi].every(Number.isFinite) || widthMM < 10 || widthMM > 100 || heightMM < 10 || heightMM > 100 || ![150, 300, 600].includes(dpi)) throw new Error('settings');
  return { width: Math.round(widthMM / 25.4 * dpi), height: Math.round(heightMM / 25.4 * dpi) };
}
export function idSheetLayout(widthMM, heightMM, copies, margin = 10, gap = 5) {
  idPhotoSize(widthMM, heightMM, 300);
  if (!Number.isInteger(copies) || copies < 1 || copies > 40) throw new Error('settings');
  const cols = Math.floor((210 - 2 * margin + gap) / (widthMM + gap));
  // Reserve space below the photos for a 10 mm calibration square.
  const rows = Math.floor((277 - 2 * margin + gap) / (heightMM + gap));
  if (copies > cols * rows) throw new Error('sheet-capacity');
  return Array.from({ length: copies }, (_, i) => ({ x: margin + (i % cols) * (widthMM + gap), y: margin + Math.floor(i / cols) * (heightMM + gap), width: widthMM, height: heightMM }));
}
export function buildIdSheet(jpegBytes, pixels, { widthMM, heightMM, copies }) {
  const places = idSheetLayout(widthMM, heightMM, copies);
  const pt = (mm) => mm * 72 / 25.4;
  const pdf = new PdfBuilder({ title: 'ID photo sheet — print at 100%' });
  const image = pdf.addJpegImage(jpegBytes, pixels);
  let content = '0 G 0.3 w\n';
  for (const rect of places) {
    const x = pt(rect.x), y = pt(297 - rect.y - rect.height), w = pt(rect.width), h = pt(rect.height);
    content += `q ${n(w)} 0 0 ${n(h)} ${n(x)} ${n(y)} cm /Photo Do Q\n`;
    for (const cx of [x, x + w]) for (const cy of [y, y + h]) {
      const dx = cx === x ? -1 : 1, dy = cy === y ? -1 : 1;
      content += `${n(cx + dx * pt(.5))} ${n(cy)} m ${n(cx + dx * pt(2))} ${n(cy)} l S\n`;
      content += `${n(cx)} ${n(cy + dy * pt(.5))} m ${n(cx)} ${n(cy + dy * pt(2))} l S\n`;
    }
  }
  content += `${n(pt(10))} ${n(pt(10))} ${n(pt(10))} ${n(pt(10))} re S\n`;
  pdf.addPage({ widthPt: pt(210), heightPt: pt(297), content, xobjects: { Photo: image } });
  return new Blob([pdf.toUint8Array()], { type: 'application/pdf' });
}
