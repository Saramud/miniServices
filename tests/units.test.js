import test from 'node:test';
import assert from 'node:assert/strict';

import {
  convertDimensions,
  defaultSettings,
  fineToMm,
  formatInputNumber,
  mmToFine,
  mmToWidth,
  resolveFieldMm,
  widthToMm,
} from '../dist/pechat-na-a4/lib/units.js';

function close(actual, expected) {
  assert.ok(
    Math.abs(actual - expected) < 1e-9,
    `${actual} should be ${expected}`,
  );
}

test('unit changes keep the physical width and fine settings', () => {
  const metric = { width: 60, margin: 10, overlap: 10 };
  const imperial = convertDimensions(metric, 'cm', 'in');

  close(widthToMm(imperial.width, 'in'), 600);
  close(fineToMm(imperial.margin, 'in'), 10);
  close(fineToMm(imperial.overlap, 'in'), 10);

  const back = convertDimensions(imperial, 'in', 'cm');
  close(back.width, 60);
  close(back.margin, 10);
  close(back.overlap, 10);
});

test('one inch is exactly 25.4 millimetres', () => {
  close(widthToMm(1, 'in'), 25.4);
  close(mmToWidth(25.4, 'in'), 1);
  close(fineToMm(1, 'in'), 25.4);
  close(mmToFine(25.4, 'in'), 1);
  close(widthToMm(10, 'cm'), 100);
});

test('unit toggles keep exact millimetres while the shown text is unchanged', () => {
  const resolve = (shown, mm, toMm) =>
    resolveFieldMm(shown, { text: shown, mm }, toMm);

  const widthIn = formatInputNumber(mmToWidth(50, 'in'), 'in');
  assert.equal(widthIn, '1.9685');
  close(resolve(widthIn, 50, (value) => widthToMm(value, 'in')), 50);

  const a4In = formatInputNumber(mmToWidth(210, 'in'), 'in');
  close(resolve(a4In, 210, (value) => widthToMm(value, 'in')), 210);

  const minMarginIn = formatInputNumber(mmToFine(5, 'in'), 'in');
  close(resolve(minMarginIn, 5, (value) => fineToMm(value, 'in')), 5);

  const maxMarginIn = formatInputNumber(mmToFine(20, 'in'), 'in');
  close(resolve(maxMarginIn, 20, (value) => fineToMm(value, 'in')), 20);

  const edited = resolveFieldMm(
    '5',
    { text: widthIn, mm: 50 },
    (value) => widthToMm(value, 'in'),
  );
  close(edited, 127);
});

test('initial paper and units follow the page and en-US locale', () => {
  const enUs = defaultSettings({
    pageLocale: 'en',
    browserLocale: 'en-US',
  });
  assert.equal(enUs.paper, 'letter');
  assert.equal(enUs.unit, 'in');
  close(widthToMm(enUs.width, enUs.unit), 600);

  const enGb = defaultSettings({
    pageLocale: 'en',
    browserLocale: 'en-GB',
  });
  assert.equal(enGb.paper, 'a4');
  assert.equal(enGb.unit, 'cm');

  const russian = defaultSettings({
    pageLocale: 'ru',
    browserLocale: 'en-US',
  });
  assert.equal(russian.paper, 'a4');
  assert.equal(russian.unit, 'cm');
  assert.equal(russian.width, 60);
});
