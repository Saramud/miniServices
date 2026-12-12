export const SCAN_MAX_PIXELS = 4_000_000;
export const SCAN_MAX_PAGES = 10;
export const SCAN_QUEUE_BYTES = 100 * 1024 * 1024;
export const fullPageCorners = () => [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];

/** Clockwise in image space: top-left, top-right, bottom-right, bottom-left. */
export function validateCorners(points) {
  if (!Array.isArray(points) || points.length !== 4 || points.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1)) throw new Error('corners');
  let area = 0;
  for (let i = 0; i < 4; i++) {
    const a = points[i], b = points[(i + 1) % 4], c = points[(i + 2) % 4];
    if ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) < .0001) throw new Error('corners');
    area += a.x * b.y - b.x * a.y;
  }
  if (area / 2 < .01) throw new Error('corners');
  return points;
}
/** Destination unit square -> source quadrilateral, avoiding an iterative solver. */
export function squareToQuad(points) {
  validateCorners(points);
  const [a, b, c, d] = points;
  const dx1 = b.x - c.x, dx2 = d.x - c.x, dx3 = a.x - b.x + c.x - d.x;
  const dy1 = b.y - c.y, dy2 = d.y - c.y, dy3 = a.y - b.y + c.y - d.y;
  let g = 0, h = 0;
  if (Math.abs(dx3) + Math.abs(dy3) > 1e-10) {
    const determinant = dx1 * dy2 - dx2 * dy1;
    if (Math.abs(determinant) < 1e-10) throw new Error('corners');
    g = (dx3 * dy2 - dx2 * dy3) / determinant;
    h = (dx1 * dy3 - dx3 * dy1) / determinant;
  }
  const matrix = [b.x - a.x + g * b.x, d.x - a.x + h * d.x, a.x, b.y - a.y + g * b.y, d.y - a.y + h * d.y, a.y, g, h];
  if ([1, 1 + g, 1 + h, 1 + g + h].some((v) => v <= 1e-8)) throw new Error('corners');
  return matrix;
}
export function projectPoint(matrix, x, y) {
  const [a, b, c, d, e, f, g, h] = matrix, divisor = g * x + h * y + 1;
  return { x: (a * x + b * y + c) / divisor, y: (d * x + e * y + f) / divisor };
}
export function scanOutputSize(points, width, height, maxPixels = SCAN_MAX_PIXELS) {
  validateCorners(points);
  const length = (a, b) => Math.hypot((a.x - b.x) * width, (a.y - b.y) * height);
  const w = Math.max(length(points[0], points[1]), length(points[3], points[2]));
  const h = Math.max(length(points[0], points[3]), length(points[1], points[2]));
  const scale = Math.min(1, Math.sqrt(maxPixels / (w * h)));
  return { width: Math.max(2, Math.floor(w * scale)), height: Math.max(2, Math.floor(h * scale)) };
}
export function rotateCorners(points) {
  const rotated = points.map(({ x, y }) => ({ x: 1 - y, y: x }));
  return [rotated[3], rotated[0], rotated[1], rotated[2]];
}
/** Bilinear sampling in a worker; no user content leaves memory. */
export function rectifyPixels(pixels, width, height, points, { mode = 'color', threshold = 160 } = {}) {
  if (!['color', 'gray', 'bw'].includes(mode) || !Number.isFinite(threshold) || threshold < 0 || threshold > 255) throw new Error('settings');
  const size = scanOutputSize(points, width, height), matrix = squareToQuad(points);
  const output = new Uint8ClampedArray(size.width * size.height * 4);
  for (let y = 0; y < size.height; y++) for (let x = 0; x < size.width; x++) {
    const p = projectPoint(matrix, x / (size.width - 1), y / (size.height - 1));
    const sx = Math.max(0, Math.min(width - 1, p.x * (width - 1))), sy = Math.max(0, Math.min(height - 1, p.y * (height - 1)));
    const ix = Math.floor(sx), iy = Math.floor(sy), fx = sx - ix, fy = sy - iy, index = (y * size.width + x) * 4;
    for (let channel = 0; channel < 3; channel++) {
      const sample = (px, py) => pixels[(py * width + px) * 4 + channel];
      const nx = Math.min(width - 1, ix + 1), ny = Math.min(height - 1, iy + 1);
      output[index + channel] = sample(ix, iy) * (1 - fx) * (1 - fy) + sample(nx, iy) * fx * (1 - fy) + sample(ix, ny) * (1 - fx) * fy + sample(nx, ny) * fx * fy;
    }
    if (mode !== 'color') {
      let gray = Math.round(.299 * output[index] + .587 * output[index + 1] + .114 * output[index + 2]);
      if (mode === 'bw') gray = gray >= threshold ? 255 : 0;
      output[index] = output[index + 1] = output[index + 2] = gray;
    }
    output[index + 3] = 255;
  }
  return { pixels: output, ...size };
}
