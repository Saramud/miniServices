/** Pure helpers for the visual PDF signature page. */

export function dataUrlToBytes(dataUrl) {
  const comma = String(dataUrl).indexOf(',');
  if (comma < 0) throw new Error('data-url');
  const meta = dataUrl.slice(0, comma);
  const payload = dataUrl.slice(comma + 1);
  const binary = meta.includes(';base64') ? atob(payload) : decodeURIComponent(payload);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/**
 * Converts a normalized placement on the rendered viewport to PDF user-space
 * points. The supplied toPdfPoint is PDF.js viewport.convertToPdfPoint, so
 * rotation and crop are handled by the viewport.
 */
export function placementPdfRect({ xRatio, yRatio, widthRatio }, viewport, aspect = 3) {
  const point = (value) => Array.isArray(value) ? { x: value[0], y: value[1] } : value;
  const p0 = point(viewport.toPdfPoint(0, 0));
  const p1 = point(viewport.toPdfPoint(viewport.width, 0));
  const pointsPerPixel = Math.hypot(p1.x - p0.x, p1.y - p0.y) / Math.max(1, viewport.width);
  const center = point(viewport.toPdfPoint(
    Math.min(1, Math.max(0, xRatio)) * viewport.width,
    Math.min(1, Math.max(0, yRatio)) * viewport.height,
  ));
  const width = Math.min(1, Math.max(0.02, widthRatio)) * viewport.width * pointsPerPixel;
  const height = width / Math.max(0.2, aspect);
  return {
    x: center.x - width / 2,
    y: center.y - height / 2,
    width,
    height,
  };
}

export function signedPdfName(base) {
  const name = String(base || 'document').split(/[\\/]/).pop() || 'document';
  const safe = name
    .replace(/\.[^.]+$/, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.\s-]+|[.\s-]+$/g, '')
    .slice(0, 70) || 'document';
  return `${safe}-signed.pdf`;
}
