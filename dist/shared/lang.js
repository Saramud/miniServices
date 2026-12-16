import { initJobBadge } from './jobs.js';

/**
 * Language preference shared by every miniServices page.
 *
 * The URL still decides which language is rendered, but the first visit uses
 * the browser locale: Russian browsers stay on the Russian page, every other
 * locale goes to the matching English page. The detected or explicitly chosen
 * language is stored so later visits keep the visitor's choice.
 */

export const LANGUAGE_KEY = 'miniServices.lang';
export const SUGGESTION_KEY = 'miniServices.langSuggestionDismissed';

export function pageLocale(documentRef = globalThis.document) {
  const lang = String(documentRef?.documentElement?.lang || 'ru').toLowerCase();
  return lang.startsWith('en') ? 'en' : 'ru';
}

export function primaryLanguage(locale) {
  return String(locale || '').toLowerCase().split(/[-_]/)[0];
}

function storage(win, name) {
  try {
    return win?.[name] || null;
  } catch {
    return null;
  }
}

export function safeGet(win, storeName, key) {
  try {
    return storage(win, storeName)?.getItem(key) || null;
  } catch {
    return null;
  }
}

export function safeSet(win, storeName, key, value) {
  try {
    storage(win, storeName)?.setItem(key, value);
  } catch {
    /* Storage can be blocked; the language links still work. */
  }
}

export function rememberLanguage(locale, win = globalThis.window) {
  if (locale !== 'ru' && locale !== 'en') return;
  safeSet(win, 'localStorage', LANGUAGE_KEY, locale);
}

export function browserLocale(win = globalThis.window) {
  return primaryLanguage(
    win?.navigator?.languages?.[0] || win?.navigator?.language || '',
  );
}

/**
 * Russian browsers prefer Russian; every other locale prefers English.
 * A saved choice (from the header switch or an earlier automatic pick) wins.
 */
export function preferredLocale(win = globalThis.window) {
  const saved = safeGet(win, 'localStorage', LANGUAGE_KEY);
  if (saved === 'ru' || saved === 'en') return saved;
  return browserLocale(win) === 'ru' ? 'ru' : 'en';
}

/**
 * Sends a non-Russian browser from a Russian page to its English twin and
 * remembers the detected preference. The English page never redirects back,
 * so a shared /en/ link still opens in English and the header switch remains
 * an explicit override.
 */
export function routeLanguage({
  documentRef = globalThis.document,
  win = globalThis.window,
} = {}) {
  const current = pageLocale(documentRef);
  const saved = safeGet(win, 'localStorage', LANGUAGE_KEY);
  const preferred = preferredLocale(win);

  if (saved !== 'ru' && saved !== 'en') {
    safeSet(win, 'localStorage', LANGUAGE_KEY, preferred);
  }

  if (preferred !== 'en' || current === 'en') return false;
  const link = documentRef.querySelector('.lang-switch[data-set-lang="en"]');
  const href = link?.getAttribute('href');
  if (!href) return false;
  win?.location?.replace?.(new URL(href, documentRef.baseURI).href);
  return true;
}

/**
 * Attaches the storage hint to every link marked with data-set-lang.
 * The link's existing href and page language always win.
 */
export function setupLanguageLinks(
  documentRef = globalThis.document,
  win = globalThis.window,
) {
  documentRef.querySelectorAll('[data-set-lang]').forEach((link) => {
    link.addEventListener('click', () => {
      rememberLanguage(link.dataset.setLang, win);
    });
  });
}

/**
 * Shows a one-line suggestion when the browser (or the saved explicit choice)
 * prefers the other language. Dismissal lasts for the browser session.
 */
export function setupLanguageSuggestion({
  documentRef = globalThis.document,
  win = globalThis.window,
  suggestionId = 'langSuggestion',
  dismissId = 'langSuggestionDismiss',
} = {}) {
  const box = documentRef.getElementById(suggestionId);
  if (!box) return false;

  if (safeGet(win, 'sessionStorage', SUGGESTION_KEY)) return false;

  const current = pageLocale(documentRef);
  const saved = safeGet(win, 'localStorage', LANGUAGE_KEY);
  const browser = primaryLanguage(
    win?.navigator?.languages?.[0] || win?.navigator?.language || '',
  );
  const preferred = saved === 'ru' || saved === 'en' ? saved : browser;
  const other = current === 'en' ? 'ru' : 'en';

  if (preferred !== other) return false;

  box.hidden = false;

  const dismiss = () => {
    const hadFocus = box.contains(documentRef.activeElement);
    box.hidden = true;
    safeSet(win, 'sessionStorage', SUGGESTION_KEY, '1');
    if (hadFocus) documentRef.querySelector('.lang-switch')?.focus();
  };

  documentRef.getElementById(dismissId)?.addEventListener('click', dismiss);
  documentRef.addEventListener('keydown', (event) => {
    // Pages that were visited earlier stay alive in the document but detached;
    // their Escape handler must not swallow the key on the visible page.
    if (!box.isConnected) return;
    if (event.key === 'Escape' && !event.defaultPrevented && !box.hidden) {
      // The active dialog owns Escape, including when focus is between rows.
      if (documentRef.querySelector('dialog[open]')) return;
      event.preventDefault();
      dismiss();
    }
  });

  return true;
}

export function initLanguage({
  documentRef = globalThis.document,
  win = globalThis.window,
} = {}) {
  setupLanguageLinks(documentRef, win);
  // A locale-based redirect replaces the document; do not flash a suggestion
  // or bind the task badge on the page that is already leaving.
  if (routeLanguage({ documentRef, win })) return;
  setupLanguageSuggestion({ documentRef, win });
  // The header task badge lives here because initLanguage() is the single
  // shared entry point called by every page.
  initJobBadge();
}
