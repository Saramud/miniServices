import { initJobBadge } from './jobs.js';

/**
 * Language preference shared by every miniServices page.
 *
 * The URL always decides which language is rendered. Storage is only a hint for
 * the compact "switch language?" suggestion and for choosing the equivalent
 * link. Nothing here redirects.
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
  setupLanguageSuggestion({ documentRef, win });
  // The header task badge lives here because initLanguage() is the single
  // shared entry point called by every page.
  initJobBadge();
}
