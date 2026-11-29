/**
 * Shared icon helpers for the key-style action buttons.
 *
 * Every tool page loads this module's own URL, so the sprite path is resolved
 * relative to this file (dist/shared/icons.js) and stays correct whether the
 * page is the RU copy or the EN copy that reuses the same app module.
 */

const SPRITE_URL = new URL('../catalog-icons.svg', import.meta.url).href;

export function spriteHref(id) {
  return `${SPRITE_URL}#${id}`;
}

/** Creates a decorative 24 x 24 <svg> that references a sprite symbol. */
export function makeIcon(id) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', spriteHref(id));
  svg.append(use);
  return svg;
}

/**
 * Points an existing <svg> (or the <svg> inside `container`) at a different
 * sprite symbol. Used where a single action changes meaning, e.g. Download ->
 * Retry, so the glyph and the localized label stay in sync.
 */
export function setIcon(container, id) {
  const svg = container && container.matches && container.matches('svg')
    ? container
    : container?.querySelector('svg');
  if (!svg) return;
  let use = svg.querySelector('use');
  if (!use) {
    use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    svg.replaceChildren(use);
  }
  use.setAttribute('href', spriteHref(id));
}
