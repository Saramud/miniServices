/** Pure cache policy for views kept by client-side navigation. */

export const MAX_CACHED_VIEWS = 8;

function normalizeKey(value) {
  let path = String(value || '/');
  if (!path.startsWith('/')) path = `/${path}`;
  if (path.length > 1) path = path.replace(/\/+$/, '');
  return `${path}/`;
}

export function canEvictView({
  key,
  currentKey,
  scripts = null,
  toolState = '',
  activeJobRoute = '',
  cachePolicy = '',
}) {
  if (key === currentKey) return false;
  if (scripts) return false;
  if (toolState === 'processing') return false;
  if (activeJobRoute && normalizeKey(activeJobRoute) === normalizeKey(key)) return false;
  // Only pages that explicitly opt in as stateless may be evicted. Tools,
  // scenario pages and any initialized view keep their DOM, Blobs and result.
  if (cachePolicy !== 'ephemeral') return false;
  return true;
}
