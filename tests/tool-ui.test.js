import test from 'node:test';
import assert from 'node:assert/strict';
import { recommendedMiB } from '../dist/shared/device-size.js';
import { bindAdvancedSettings, bindFilePicker, revealSettingError } from '../dist/shared/tool-ui.js';

test('device size advice uses reported memory and respects each tool limit', () => {
  const videoCap = 200 * 1024 ** 2;
  assert.equal(recommendedMiB('video', 2, videoCap), 64);
  assert.equal(recommendedMiB('video', 16, videoCap), 200);
  assert.equal(recommendedMiB('transcription', 2, videoCap), 32);
  assert.equal(recommendedMiB('image', 8, 25 * 1024 ** 2), 25);
  assert.equal(recommendedMiB('subtitles', 4), 4);
  for (const unavailable of [undefined, 0, NaN, Infinity]) {
    assert.equal(recommendedMiB('video', unavailable, videoCap), null);
  }
});

test('input and drop share delivery, keep same-name files, and ignore cancellation', () => {
  const input = new EventTarget();
  const zone = new EventTarget();
  const highlights = new Set();
  const label = { textContent: 'Choose', dataset: { readyLabel: 'Add' } };
  const limits = {};
  const body = { dataset: {} };
  zone.querySelector = () => label;
  zone.parentElement = { querySelector: () => limits };
  zone.closest = () => body;
  zone.classList = {
    toggle: (name, enabled) => enabled ? highlights.add(name) : highlights.delete(name),
    remove: (name) => highlights.delete(name),
  };
  let blocked = false;
  const calls = [];
  const showSelected = bindFilePicker(input, zone, (files) => calls.push(files), {
    blocked: () => blocked,
    limits: '25 MiB',
  });
  const files = [{ name: 'photo.png', size: 10 }, { name: 'photo.png', size: 20 }];
  input.files = files;
  input.value = 'photo.png';
  input.dispatchEvent(new Event('change'));
  assert.equal(input.value, '');
  input.dispatchEvent(new Event('cancel'));
  assert.equal(calls.length, 1);

  const drag = (type, types = ['Files']) => Object.assign(new Event(type, { cancelable: true }), {
    dataTransfer: { types, files },
  });
  zone.dispatchEvent(drag('dragover', ['text/plain']));
  assert.equal(highlights.size, 0);
  zone.dispatchEvent(drag('dragover'));
  assert.deepEqual([...highlights], ['is-dragging']);
  const drop = drag('drop');
  zone.dispatchEvent(drop);
  assert.equal(drop.defaultPrevented, true);
  assert.equal(highlights.size, 0);
  assert.deepEqual(calls, [files, files]);
  blocked = true;
  zone.dispatchEvent(drag('drop'));
  assert.equal(calls.length, 2);

  showSelected(true);
  assert.equal(body.dataset.hasFile, 'true');
  assert.equal(label.textContent, 'Add');
  showSelected(false);
  assert.equal(label.textContent, 'Choose');
  assert.equal(limits.textContent, '25 MiB');
});

test('files picked before the tool loads are delivered after initialization', async () => {
  const input = new EventTarget();
  const files = [{ name: 'early.png' }];
  input.files = files;
  const zone = new EventTarget();
  zone.querySelector = () => null;
  zone.parentElement = zone;
  zone.closest = () => ({ dataset: {} });
  const calls = [];
  bindFilePicker(input, zone, (selection) => calls.push(selection));
  assert.deepEqual(calls, []);
  await Promise.resolve();
  assert.deepEqual(calls, [files]);
  assert.equal(input.value, '');
});

test('a hidden invalid setting opens its section and receives focus once', () => {
  const details = new EventTarget();
  details.open = false;
  const attrs = new Map();
  details.querySelector = () => ({ setAttribute: (key, value) => attrs.set(key, value) });
  bindAdvancedSettings({ querySelectorAll: () => [details] });
  assert.equal(attrs.get('aria-expanded'), 'false');
  let focuses = 0;
  const field = { closest: () => details, isConnected: true, focus: () => { focuses += 1; } };
  revealSettingError(field);
  details.dispatchEvent(new Event('toggle'));
  assert.equal(details.open, true);
  assert.equal(attrs.get('aria-expanded'), 'true');
  revealSettingError(field);
  assert.equal(focuses, 1);
});
