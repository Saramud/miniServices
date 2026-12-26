/**
 * Client-side navigation for the static tools site.
 *
 * Each URL still returns a complete HTML document, so crawlers, direct links
 * and hard reloads behave exactly as before. Once a document is open, internal
 * links are handled in place: the target HTML and styles are prepared, then
 * metadata and <body> are switched and the page's modules run.
 *
 * The current document never unloads, which is the point: long-running work
 * (ffmpeg, Whisper, PDF building) keeps living when the user moves to another
 * tool. Every visited page keeps its own body and module instance in memory,
 * so coming back restores the exact previous UI state — progress bars, ready
 * results and scroll position included.
 */

import { initJobBadge, clearFinishedJob, getJob, clearJob, trackBackgroundJob } from './jobs.js';
import { cancelTransfer, stageTransfer, receiveTransfer } from './handoff.js';
import { MAX_CACHED_VIEWS, canEvictView } from './nav-cache.js';
import { markRecentTool, rememberToolPage } from './recent-tool.js';
import { initFilesUI, closeFilesUI } from './files-ui.js';

const NAV_PATH = new URL('./nav.js', import.meta.url).pathname;
const STYLESHEET = 'link[rel="stylesheet"]';

/** key -> { head, body, lang, scripts, scrollY, focused } */
const views = new Map();
const styleSets = new Map();
const initialStyles = [...document.head.querySelectorAll(STYLESHEET)];

let currentKey = pageKey(location.href);
let activeStyles = null;
let navigationToken = 0;
let scriptRunCounter = 0;
let loadingTimer;
const navigationStatus = document.createElement('div');
navigationStatus.className = 'navigation-status';
navigationStatus.setAttribute('role', 'status');
const navigationMessage = document.createElement('span');
navigationMessage.className = 'sr-only';
navigationStatus.append(navigationMessage);

function pageKey(href) {
  const url = new URL(href, location.href);
  return `${url.pathname}${url.search}`;
}

function evictViews() {
  if (views.size <= MAX_CACHED_VIEWS) return;
  const job = getJob();
  for (const [key, view] of views) {
    if (views.size <= MAX_CACHED_VIEWS) break;
    if (!canEvictView({
      key,
      currentKey,
      scripts: view.scripts,
      toolState: view.body?.dataset?.toolState || '',
      activeJobRoute: job?.status === 'running' ? job.route : '',
      cachePolicy: view.body?.dataset?.cachePolicy || '',
    })) continue;
    views.delete(key);
  }
}

function scrollRoot() {
  return document.querySelector('.page-scroll');
}

function getScrollTop() {
  const root = scrollRoot();
  return root ? root.scrollTop : window.scrollY;
}

function setScrollTop(top) {
  const root = scrollRoot();
  if (root) root.scrollTo({ top, left: 0, behavior: 'instant' });
  else window.scrollTo({ top, left: 0, behavior: 'instant' });
}

function captureView() {
  return {
    head: document.head.cloneNode(true),
    body: document.body,
    lang: document.documentElement.lang || 'ru',
    scripts: null,
    scrollY: getScrollTop(),
  };
}

function resolveHeadLinks(head, pageUrl) {
  // Back/Forward changes location before popstate runs. Keep the outgoing
  // document's icons and other head links anchored while the next view loads.
  for (const link of head.querySelectorAll('link[href]')) {
    link.href = new URL(link.getAttribute('href'), pageUrl).href;
  }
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
  resolveHeadLinks(parsed.head, url.href);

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

function prepareStyles(head, url) {
  const links = [...head.querySelectorAll(STYLESHEET)].map((source) => {
    const link = document.importNode(source);
    link.href = new URL(source.getAttribute('href'), url).href;
    return link;
  });
  const key = links.map((link) => link.outerHTML).join('\n');
  if (styleSets.has(key)) return styleSets.get(key);

  // Keep the target cascade in document order, loaded but inactive, so the
  // current screen stays styled even when the CSS is slow or uncached.
  const ready = Promise.all(links.map((link) => new Promise((resolve, reject) => {
    const media = link.media;
    link.media = 'not all';
    link.addEventListener('load', () => resolve({ link, media }), { once: true });
    link.addEventListener('error', () => reject(new Error(`Could not load ${link.href}`)), { once: true });
    document.head.append(link);
  }))).catch((error) => {
    for (const link of links) link.remove();
    styleSets.delete(key);
    throw error;
  });
  styleSets.set(key, ready);
  return ready;
}

function applyView(view, styles) {
  // Language is read by tool modules at evaluation time.
  document.documentElement.lang = view.lang;

  pauseMedia(document);
  if (activeStyles !== styles) {
    for (const { link, media } of styles) link.media = media;
    if (activeStyles) {
      for (const { link } of activeStyles) link.media = 'not all';
    } else {
      for (const link of initialStyles) link.remove();
    }
    activeStyles = styles;
  }

  for (const child of [...document.head.children]) {
    if (!child.matches(STYLESHEET)) child.remove();
  }
  document.head.prepend(...[...view.head.children]
    .filter((child) => !child.matches(STYLESHEET))
    .map((child) => document.importNode(child, true)));

  document.documentElement.replaceChild(
    document.adoptNode(view.body),
    document.body,
  );
}

function runScripts(scripts, pageUrl, targetKey, view) {
  const runId = String(++scriptRunCounter);
  view.pendingRun = runId;
  window.__miniServicesNavRun = runId;
  let pending = 0;
  let loadedWhileActive = true;

  const finish = () => {
    if (pending > 0) return;
    if (
      view.pendingRun === runId &&
      loadedWhileActive &&
      currentKey === targetKey
    ) {
      // The view is bound and safe to restore from cache without rerunning.
      view.scripts = null;
    }
  };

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
      // A delayed module response may arrive after the user has already
      // navigated away. Its guard will no-op; if the view is restored, this
      // changing run id forces a fresh module instance to initialize it.
      src.searchParams.set('miniNavRun', runId);

      pending += 1;
      const done = (loaded) => {
        if (!loaded || currentKey !== targetKey) loadedWhileActive = false;
        pending -= 1;
        finish();
      };
      script.addEventListener('load', () => done(true), { once: true });
      script.addEventListener('error', () => done(false), { once: true });
      script.src = src.href;
    } else {
      script.textContent = descriptor.text;
    }

    document.body.append(script);
  }

  finish();
}

function focusDestination(target) {
  if (!(target instanceof HTMLElement)) return;
  if (target.tabIndex < 0 && !target.hasAttribute('tabindex')) target.tabIndex = -1;
  target.focus({ preventScroll: true });
}

function clearNavigationStatus() {
  clearTimeout(loadingTimer);
  navigationStatus.removeAttribute('data-loading');
  navigationMessage.textContent = '';
}

/**
 * The help action links to #guide, which is now a native <details>. A plain
 * anchor scroll reaches the element but leaves it collapsed, so open it
 * whenever the hash points at the guide (link click, Back/Forward and in-app
 * history restores alike). Manual collapse still works: only a #guide hash
 * opens it.
 */
function revealGuideFromHash() {
  if (location.hash !== '#guide') return;
  const guide = document.getElementById('guide');
  if (guide instanceof HTMLDetailsElement) guide.open = true;
}

function restoreScroll(view, url, restorePreviousFocus) {
  const target = view.scrollY || 0;
  let hash = restorePreviousFocus ? '' : url.hash.slice(1);
  try {
    hash = decodeURIComponent(hash);
  } catch {
    // A malformed escape can still be part of an element's literal ID.
  }

  if (hash) {
    revealGuideFromHash();
    const anchor = document.getElementById(hash);
    focusDestination(anchor?.matches('details') ? anchor.querySelector('summary') : anchor);
    requestAnimationFrame(() => {
      anchor?.scrollIntoView({ behavior: 'instant' });
    });
    return;
  }

  if (!target) {
    requestAnimationFrame(() => setScrollTop(0));
    return;
  }

  // Media and fonts can still change the page height after styles are applied.
  // Keep trying until the offset fits or the user starts scrolling.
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
    setScrollTop(target);
    const settled = Math.abs(getScrollTop() - target) <= 1;
    if (!settled && performance.now() - startedAt < 800) {
      requestAnimationFrame(apply);
    }
  };
  requestAnimationFrame(apply);
}

export async function navigate(url, { push = true, outputs, sourceTool = '' } = {}) {
  cancelTransfer();
  const targetKey = pageKey(url.href);
  const token = ++navigationToken;
  clearNavigationStatus();
  if (targetKey === currentKey) return false;

  loadingTimer = setTimeout(() => {
    navigationStatus.setAttribute('data-loading', '');
    navigationMessage.textContent = document.documentElement.lang === 'en'
      ? 'Opening page…'
      : 'Открываем страницу…';
  }, 180);

  let view = views.get(targetKey);
  let styles;
  try {
    if (!view) {
      view = await fetchView(url);
      if (token !== navigationToken) return false;
      views.set(targetKey, view);
    }
    styles = await prepareStyles(view.head, url);
  } catch {
    if (token === navigationToken && !outputs) location.assign(url.href);
    return false;
  } finally {
    if (token === navigationToken) clearNavigationStatus();
  }
  if (token !== navigationToken) return false;

  const outgoing = views.get(currentKey);
  if (outgoing) {
    trackBackgroundJob(outgoing.body, currentKey);
    outgoing.scrollY = getScrollTop();
    outgoing.focused = document.activeElement?.matches(':focus-visible')
      ? document.activeElement
      : null;
  }

  if (push) history.pushState({ miniNav: targetKey }, '', url.href);

  const scripts = view.scripts || [];

  closeFilesUI();
  applyView(view, styles);
  currentKey = targetKey;
  // Only the view we just left may release idle inputs. A later navigation
  // must not discard a background result before the user opens it.
  outgoing?.body.dispatchEvent(new Event('miniservices:leave'));
  const cached = views.get(targetKey);
  if (cached) {
    views.delete(targetKey);
    views.set(targetKey, cached);
  }
  if (outputs) stageTransfer(url, outputs, { sourceTool });
  document.querySelector('.site-header__inner')?.append(navigationStatus);
  runScripts(scripts, url.href, targetKey, view);

  const previousFocus = !push && view.focused?.isConnected ? view.focused : null;
  focusDestination(previousFocus || document.querySelector('main h1'));
  restoreScroll(view, url, Boolean(previousFocus));
  receiveTransfer(document.body);

  // The header of the new page has no badge yet (or it belongs to the cached
  // body), so the badge module rebuilds it and re-reads the job state.
  initJobBadge();
  // The files button belongs to the header of the page that just became
  // visible; its dialog lives outside the body and survives the swap.
  initFilesUI();
  // A finished job is cleared once its own tool page is on screen; the result
  // itself lives in that page and is ready to download.
  clearFinishedJob();
  evictViews();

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
  // Same-origin file links (for example the runtime license) open natively.
  if (!url.pathname.endsWith('/') && !url.pathname.endsWith('/index.html')) return;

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
  resolveHeadLinks(document.head, location.href);
  history.scrollRestoration = 'manual';
  views.set(currentKey, captureView());
  history.replaceState({ miniNav: currentKey }, '', location.href);
  document.querySelector('.site-header__inner')?.append(navigationStatus);

  // A finished job from an earlier visit has no result behind it: the page
  // that produced the file no longer exists in this document.
  const stale = getJob();
  if (stale && stale.status === 'done') clearJob();

  document.addEventListener('click', onClick, false);
  window.addEventListener('popstate', onPopState);
  window.addEventListener('hashchange', revealGuideFromHash);

  // A direct load (or hard reload) with #guide must open the disclosure even
  // though no navigation happened.
  revealGuideFromHash();

  // Contextual help links to #guide. If the fragment is already #guide
  // (e.g. after a manual collapse) no hashchange fires, so open it explicitly.
  // Modifier clicks keep their normal browser behaviour.
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link =
      event.target instanceof Element
        ? event.target.closest('a[href="#guide"]')
        : null;
    if (!link) return;
    const guide = document.getElementById('guide');
    if (guide instanceof HTMLDetailsElement) {
      guide.open = true;
      if (event.detail === 0) focusDestination(guide.querySelector('summary'));
    }
  });

  clearFinishedJob();

  // The shelf button is shared by every page and lives in the current header.
  initFilesUI();

  // Remember the tool the visitor is leaving and mark its card when the
  // catalog is on screen again, including restored cached views.
  rememberToolPage();
  markRecentTool();
  document.addEventListener('miniservices:navigated', () => {
    rememberToolPage();
    markRecentTool();
  });
}

init();
