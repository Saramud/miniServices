/**
 * Client-side navigation for the static tools site.
 *
 * Each URL still returns a complete HTML document, so crawlers, direct links
 * and hard reloads behave exactly as before. Once a document is open, internal
 * links are handled in place: the target HTML is fetched, <head> and <body> are
 * swapped, and the target page's module scripts are executed.
 *
 * The current document never unloads, which is the point: long-running work
 * (ffmpeg, Whisper, PDF building) keeps living when the user moves to another
 * tool. Every visited page keeps its own body and module instance in memory,
 * so coming back restores the exact previous UI state — progress bars, ready
 * results and scroll position included.
 */

import { initJobBadge, clearFinishedJob, getJob, clearJob } from './jobs.js';

const NAV_PATH = new URL('./nav.js', import.meta.url).pathname;

/** key -> { head, body, lang, scripts, scrollY } */
const views = new Map();

let currentKey = pageKey(location.href);
let navigationToken = 0;

function pageKey(href) {
  const url = new URL(href, location.href);
  return `${url.pathname}${url.search}`;
}

function captureView() {
  return {
    head: document.head,
    body: document.body,
    lang: document.documentElement.lang || 'ru',
    scripts: null,
    scrollY: window.scrollY,
  };
}

async function fetchView(url) {
  const response = await fetch(url.href, {
    credentials: 'same-origin',
    headers: { 'X-MiniServices-Nav': '1' },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);

  const html = await response.text();
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  if (!parsed.head || !parsed.body) throw new Error('empty document');

  // Scripts parsed from HTML are inert. Re-create them as live elements after
  // the new body is attached instead of letting the browser run them twice.
  const scripts = [];
  for (const script of [...parsed.body.querySelectorAll('script')]) {
    const descriptor = {
      type: script.type || '',
      src: '',
      text: '',
    };
    const source = script.getAttribute('src');
    if (source) descriptor.src = new URL(source, url.href).href;
    else descriptor.text = script.textContent || '';
    scripts.push(descriptor);
    script.remove();
  }

  return {
    head: parsed.head,
    body: parsed.body,
    lang: parsed.documentElement.lang || 'ru',
    scripts,
    scrollY: 0,
  };
}

function pauseMedia(root) {
  if (!root) return;
  root.querySelectorAll('audio, video').forEach((media) => {
    try {
      media.pause();
    } catch {
      /* The element may not be playing. */
    }
  });
}

function applyView(view) {
  // Language is read by tool modules at evaluation time.
  document.documentElement.lang = view.lang;

  pauseMedia(document);
  document.documentElement.replaceChild(
    document.adoptNode(view.head),
    document.head,
  );
  document.documentElement.replaceChild(
    document.adoptNode(view.body),
    document.body,
  );
}

function runScripts(scripts, pageUrl) {
  for (const descriptor of scripts) {
    const script = document.createElement('script');
    if (descriptor.type) script.type = descriptor.type;

    if (descriptor.src) {
      const src = new URL(descriptor.src, pageUrl);
      // nav.js already runs in this document; a second copy would double
      // history entries and click handlers.
      if (src.pathname === NAV_PATH) continue;
      // Distinct module instances per page URL: RU and EN tool pages share
      // the same app module, and each instance must bind its own DOM.
      src.searchParams.set('miniNav', pageKey(pageUrl));
      script.src = src.href;
    } else {
      script.textContent = descriptor.text;
    }

    document.body.append(script);
  }
}

function focusHeading() {
  const heading =
    document.querySelector('main h1') || document.querySelector('h1');
  if (!(heading instanceof HTMLElement)) return;
  if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
  heading.focus({ preventScroll: true });
}

function restoreScroll(view, url) {
  const target = view.scrollY || 0;
  const hash = url.hash ? decodeURIComponent(url.hash.slice(1)) : '';

  if (hash) {
    requestAnimationFrame(() => {
      document.getElementById(hash)?.scrollIntoView({ behavior: 'instant' });
    });
    return;
  }

  if (!target) {
    requestAnimationFrame(() =>
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' }),
    );
    return;
  }

  // A cached page is restored before its stylesheets and fonts are re-applied,
  // so the document may still be too short for the saved offset. Keep trying
  // until it fits, but stop immediately if the user starts scrolling.
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
  };
  const options = { passive: true, once: true };
  window.addEventListener('wheel', cancel, options);
  window.addEventListener('touchstart', cancel, options);
  window.addEventListener('keydown', cancel, options);

  const startedAt = performance.now();
  const apply = () => {
    if (cancelled) return;
    window.scrollTo({ top: target, left: 0, behavior: 'instant' });
    const settled = Math.abs(window.scrollY - target) <= 1;
    if (!settled && performance.now() - startedAt < 800) {
      requestAnimationFrame(apply);
    }
  };
  requestAnimationFrame(apply);
}

async function navigate(url, { push = true } = {}) {
  const targetKey = pageKey(url.href);
  if (targetKey === currentKey) return false;

  const outgoing = views.get(currentKey);
  if (outgoing) outgoing.scrollY = window.scrollY;

  const token = ++navigationToken;
  let view = views.get(targetKey);
  if (!view) {
    try {
      view = await fetchView(url);
    } catch {
      // Network or parse failure: fall back to a normal, full navigation.
      location.assign(url.href);
      return false;
    }
    if (token !== navigationToken) return false;
    views.set(targetKey, view);
  }

  if (push) history.pushState({ miniNav: targetKey }, '', url.href);

  const scripts = view.scripts || [];
  view.scripts = null;

  applyView(view);
  runScripts(scripts, url.href);

  currentKey = targetKey;
  restoreScroll(view, url);
  focusHeading();

  // The header of the new page has no badge yet (or it belongs to the cached
  // body), so the badge module rebuilds it and re-reads the job state.
  initJobBadge();
  // A finished job is cleared once its own tool page is on screen; the result
  // itself lives in that page and is ready to download.
  clearFinishedJob();

  document.dispatchEvent(
    new CustomEvent('miniservices:navigated', {
      detail: { url: url.href, key: targetKey },
    }),
  );
  return true;
}

function onClick(event) {
  if (event.defaultPrevented || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

  const link =
    event.target instanceof Element ? event.target.closest('a[href]') : null;
  if (!link) return;
  if (link.target && link.target !== '_self') return;
  if (link.hasAttribute('download')) return;

  const href = link.getAttribute('href');
  if (!href) return;
  if (/^(mailto|tel|javascript):/i.test(href)) return;

  const url = new URL(href, location.href);
  if (url.origin !== location.origin) return;

  // Same document: anchors and reloads stay native.
  if (
    url.pathname === location.pathname &&
    url.search === location.search
  ) {
    return;
  }

  event.preventDefault();
  void navigate(url);
}

function onPopState() {
  void navigate(new URL(location.href), { push: false });
}

function init() {
  history.scrollRestoration = 'manual';
  views.set(currentKey, captureView());
  history.replaceState({ miniNav: currentKey }, '', location.href);

  // A finished job from an earlier visit has no result behind it: the page
  // that produced the file no longer exists in this document.
  const stale = getJob();
  if (stale && stale.status === 'done') clearJob();

  document.addEventListener('click', onClick, false);
  window.addEventListener('popstate', onPopState);

  clearFinishedJob();
}

init();
