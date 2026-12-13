/**
 * Last visited tool marker for the catalog.
 *
 * Tool pages are static documents, so the catalog needs a small hint to mark
 * the card the visitor just came back from. The path is stored without query
 * or hash and matched against the card's own href; RU and EN catalogs keep
 * their own slugs, so each language marks its own card.
 */

const RECENT_KEY = 'miniServices.recentTool.v1';

function normalizePath(pathname) {
  let path = String(pathname || '/').replace(/\/index\.html$/, '/');
  if (!path.startsWith('/')) path = `/${path}`;
  if (!path.endsWith('/')) path = `${path}/`;
  return path;
}

function readStored() {
  try {
    return localStorage.getItem(RECENT_KEY) || '';
  } catch {
    return '';
  }
}

function writeStored(value) {
  try {
    localStorage.setItem(RECENT_KEY, value);
  } catch {
    /* Storage can be blocked; the catalog simply has no marker. */
  }
}

export function rememberToolPage(doc = document, locationRef = location) {
  if (!doc.body?.classList.contains('tool-page')) return null;
  const path = normalizePath(locationRef.pathname);
  writeStored(path);
  return path;
}

function clearMarks(doc) {
  for (const card of doc.querySelectorAll('.catalog-card.is-recent')) {
    card.classList.remove('is-recent');
    card.querySelector('.catalog-card__recent-label')?.remove();
  }
}

export function markRecentTool(doc = document, locationRef = location) {
  clearMarks(doc);
  const stored = readStored();
  if (!stored) return null;
  const match = [...doc.querySelectorAll('.catalog-card[href]')].find((card) => (
    normalizePath(new URL(card.getAttribute('href'), locationRef.href).pathname) === stored
  ));
  if (!match) return null;
  match.classList.add('is-recent');
  const label = doc.createElement('span');
  label.className = 'sr-only catalog-card__recent-label';
  label.textContent = String(doc.documentElement.lang || '').toLowerCase().startsWith('en')
    ? 'Last opened tool'
    : 'Последний открытый инструмент';
  match.append(label);
  return match;
}
