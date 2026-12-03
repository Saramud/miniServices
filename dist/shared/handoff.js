// Only a pending, user-initiated transfer holds extra references to the files.
// Cached tools keep ownership of their own inputs and results.
import { createArtifact, releaseArtifact } from './artifacts.js';
import { artifactKindForMime, handoffTargets, toolByPath } from './tool-registry.js';

const destinations = new WeakMap();
let pending;
let dialog;

/**
 * Turn a result link into a local handoff. The link still has a real href so
 * it works without JavaScript; this handler intercepts a plain click, keeps
 * the result on the current page and lets navigation.js activate the target.
 */
export function bindOutputAction(link, getOutputs, report) {
  if (!link) return;
  link.addEventListener('click', async (event) => {
    if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const { navigate } = await import('./nav.js');
    if (!link.isConnected) return;
    const outputs = getOutputs();
    if (!outputs.length) return;
    const sourceTool = toolByPath(location.pathname)?.id || '';
    const opened = await navigate(new URL(link.href), { outputs, sourceTool });
    if (!opened && link.isConnected) report(document.documentElement.lang === 'en'
      ? 'Could not open the tool. Your files are still here.'
      : 'Не удалось открыть инструмент. Ваши файлы остались здесь.');
  });
}

export function cancelTransfer() {
  if (pending) {
    for (const artifact of pending.artifacts) releaseArtifact(artifact.id);
  }
  pending = null;
  if (dialog?.open) dialog.close();
  dialog?.remove();
  dialog = null;
}

export function registerDestination(body, adapter) {
  destinations.set(body, adapter);
  receiveTransfer(body);
}

/**
 * Keep the produced Blobs in memory only for the time between the user's click
 * and the destination accepting (or refusing) them. Metadata is advisory; the
 * destination validates signatures again through its normal file handler.
 */
export function stageTransfer(url, outputs, { sourceTool = '' } = {}) {
  cancelTransfer();
  if (!outputs.length) return null;
  const artifacts = outputs.map((output) => createArtifact({
    kind: output.kind || artifactKindForMime(output.blob?.type || output.mime),
    blob: output.blob,
    filename: output.filename || output.name || 'file',
    mime: output.mime || output.blob?.type || '',
    metadata: output.metadata || {},
    sourceTool,
    parentIds: output.parentIds || [],
    revision: output.revision || 0,
  }));
  pending = {
    path: url.pathname,
    operationId: crypto.randomUUID(),
    artifacts,
    consumed: false,
  };
  return pending.operationId;
}

export function pendingTransfer() {
  return pending ? { ...pending, artifacts: [...pending.artifacts] } : null;
}

export function receiveTransfer(body) {
  const adapter = destinations.get(body);
  if (!pending || pending.consumed || !adapter || dialog ||
      document.body !== body || location.pathname !== pending.path) return;

  const transfer = pending;
  const en = document.documentElement.lang === 'en';
  const take = (mode) => {
    if (pending !== transfer || transfer.consumed || document.body !== body) return;
    transfer.consumed = true;
    cancelTransfer();
    if (mode === 'cancel') return;
    if (adapter.busy()) {
      adapter.report(en
        ? 'Wait for the current task to finish, then transfer the files again.'
        : 'Дождитесь окончания текущей задачи и повторите передачу.');
      return;
    }
    const files = transfer.artifacts.map((artifact) => new File(
      [artifact.blob],
      artifact.filename,
      { type: artifact.mime || artifact.blob.type },
    ));
    adapter.acceptInputs(files, { mode, operationId: transfer.operationId, artifacts: transfer.artifacts });
  };

  if (adapter.busy()) {
    take('add');
    return;
  }
  if (!adapter.hasInputs()) {
    take('add');
    return;
  }

  dialog = document.createElement('dialog');
  dialog.className = 'handoff-dialog';
  dialog.dataset.handoff = 'incoming';
  const heading = document.createElement('h2');
  heading.id = 'transfer-title';
  heading.textContent = en ? 'There are already files here' : 'Здесь уже есть файлы';
  dialog.setAttribute('aria-labelledby', heading.id);
  dialog.append(heading);
  const detail = document.createElement('p');
  detail.textContent = en
    ? `Incoming files: ${transfer.artifacts.length}. Keep both sets, replace the current files, or cancel.`
    : `Файлов для передачи: ${transfer.artifacts.length}. Добавьте их к текущим, замените текущие или отмените.`;
  dialog.append(detail);
  const choices = [['cancel', en ? 'Cancel' : 'Отмена']];
  if (adapter.canAdd !== false) choices.push(['add', en ? 'Add files' : 'Добавить']);
  choices.push(['replace', en ? 'Replace files' : 'Заменить']);
  for (const [mode, label] of choices) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button button--ghost';
    button.textContent = label;
    button.onclick = () => take(mode);
    dialog.append(button);
  }
  dialog.oncancel = (event) => {
    event.preventDefault();
    take('cancel');
  };
  body.append(dialog);
  dialog.showModal();
  dialog.querySelector('button')?.focus();
}

/**
 * Result actions are real links with a translated label. They are not offered
 * for a kind that the target cannot read.
 */
export function continueTargets(sourceToolId, outputs) {
  const kinds = [...new Set(outputs.map((output) =>
    output.kind || artifactKindForMime(output.blob?.type || output.mime)))];
  return handoffTargets(sourceToolId, kinds);
}
