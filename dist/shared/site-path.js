/**
 * Site-root helpers for links built at runtime.
 *
 * The static site may live at the domain root or under a Pages project path
 * such as /miniServices/. Routes in the registry are always written from the
 * site root, so they need the same base the document was served from.
 */

export function withSiteBase(route, basePath = '/') {
  const base = String(basePath || '/').replace(/\/+$/, '');
  const clean = String(route || '/').replace(/^\/+/, '');
  return `${base}/${clean}`.replace(/\/{2,}/g, '/');
}

export function currentSiteBase() {
  if (typeof document === 'undefined') return '/';
  const icon = document.querySelector('link[rel="icon"]');
  if (!icon) return '/';
  try {
    const path = new URL(icon.href, location.href).pathname;
    return path.slice(0, path.lastIndexOf('/') + 1) || '/';
  } catch {
    return '/';
  }
}
