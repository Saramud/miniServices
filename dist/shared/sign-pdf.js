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

/**
 * Converts a pixel from a light-background scan into an ink alpha value.
 * Dark ink stays opaque, near-white paper becomes transparent, and the
 * in-between values keep anti-aliased edges smooth after re-colouring.
 */
export function inkAlpha(red, green, blue, alpha = 255) {
  const luma = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  const ink = Math.min(1, Math.max(0, (245 - luma) / 165));
  return Math.round(alpha * ink);
}

/**
 * Bounding box of RGBA pixels whose alpha exceeds the threshold.
 * Returns null when the image contains no visible pixels.
 */
export function alphaBounds(pixels, width, height, threshold = 8) {
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      if (pixels[(row + x) * 4 + 3] <= threshold) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < left || bottom < top) return null;
  return { left, top, width: right - left + 1, height: bottom - top + 1 };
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
