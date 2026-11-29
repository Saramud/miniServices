/*
 * Compact mobile action mirror.
 *
 * Some stacked tool pages keep the real result button below the controls.
 * This helper keeps a second, visible button in sync with that existing
 * action without moving or duplicating any tool logic: clicks are forwarded
 * to the real button, and disabled/busy/label/status state is copied over.
 */
export function initMirrorAction(action, mirror, options = {}) {
  if (!action || !mirror) return null;

  const label = options.label || null;
  const mirrorLabel = options.mirrorLabel || null;
  const status = options.status || null;
  const mirrorStatus = options.mirrorStatus || null;

  const copyStatusClass = (name) => {
    mirrorStatus.classList.toggle(name, status.classList.contains(name));
  };

  const sync = () => {
    mirror.disabled = action.disabled;
    mirror.classList.toggle('is-busy', action.classList.contains('is-busy'));
    mirror.setAttribute(
      'aria-busy',
      action.getAttribute('aria-busy') === 'true' ? 'true' : 'false',
    );

    if (label && mirrorLabel) mirrorLabel.textContent = label.textContent;

    if (status && mirrorStatus) {
      mirrorStatus.textContent = status.textContent;
      copyStatusClass('is-success');
      copyStatusClass('is-error');
    }
  };

  mirror.addEventListener('click', () => {
    if (action.disabled || action.classList.contains('is-busy')) return;
    action.click();
  });

  const observer = new MutationObserver(sync);
  observer.observe(action, {
    attributes: true,
    attributeFilter: ['disabled', 'class', 'aria-busy', 'data-tip'],
  });
  if (label) {
    observer.observe(label, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  }
  if (status) {
    observer.observe(status, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class'],
    });
  }

  sync();
  return sync;
}
