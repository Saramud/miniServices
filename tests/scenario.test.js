import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  activeScenario,
  backToPreviousStep,
  clearScenario,
  completeCurrentStep,
  currentInputs,
  currentStep,
  finalOutputs,
  finishWithOutputs,
  hasDerivedOutputs,
  scenarioStepStatus,
  skipCurrentStep,
  startScenario,
  withSiteBase,
} from '../dist/shared/scenario-context.js';

const images = [
  { blob: new Blob(['a'], { type: 'image/png' }), filename: 'a.png', kind: 'image' },
  { blob: new Blob(['b'], { type: 'image/png' }), filename: 'b.png', kind: 'image' },
];
const pdf = [
  { blob: new Blob(['p'], { type: 'application/pdf' }), filename: 'a.pdf', kind: 'pdf' },
];

test('photo scenario advances, skips optional steps and keeps inputs', () => {
  clearScenario();
  startScenario({ id: 'photos', lang: 'ru', inputs: images });
  assert.deepEqual(activeScenario().steps.map((step) => step.tool), [
    'resize-image', 'image-converter', 'remove-exif', 'compress',
  ]);
  assert.equal(currentStep().optional, true);
  completeCurrentStep([{ ...images[0], filename: 'resized.png' }]);
  assert.equal(currentStep().tool, 'image-converter');
  assert.equal(currentInputs()[0].filename, 'resized.png');
  skipCurrentStep();
  assert.equal(currentStep().tool, 'remove-exif');
  assert.equal(currentInputs()[0].filename, 'resized.png');
  assert.equal(scenarioStepStatus(1), 'skipped');
  skipCurrentStep();
  assert.equal(currentStep().tool, 'compress');
  completeCurrentStep([{ ...images[0], filename: 'small.png' }]);
  assert.equal(activeScenario().finished, true);
  assert.equal(finalOutputs()[0].filename, 'small.png');
  clearScenario();
});

test('a single photo gets the optional crop step, a batch does not', () => {
  clearScenario();
  startScenario({ id: 'photos', lang: 'ru', inputs: [images[0]] });
  assert.equal(activeScenario().steps[0].tool, 'crop-image');
  assert.equal(activeScenario().steps.length, 5);
  clearScenario();
});

test('document scenario chooses steps from the input kind and count', () => {
  clearScenario();
  startScenario({ id: 'documents', lang: 'en', inputs: pdf });
  assert.deepEqual(activeScenario().steps.map((step) => step.tool), [
    'organize-pdf', 'compress-pdf', 'sign-pdf',
  ]);
  clearScenario();
  startScenario({ id: 'documents', lang: 'en', inputs: [pdf[0], { ...pdf[0], filename: 'b.pdf' }] });
  assert.deepEqual(activeScenario().steps.map((step) => step.tool), [
    'merge-pdf', 'organize-pdf', 'compress-pdf', 'sign-pdf',
  ]);
  clearScenario();
  startScenario({ id: 'documents', lang: 'ru', inputs: images });
  assert.deepEqual(activeScenario().steps.map((step) => step.tool), [
    'photos-to-pdf', 'organize-pdf', 'compress-pdf', 'sign-pdf',
  ]);
  clearScenario();
});

test('going back removes derived outputs and clears the finished flag', () => {
  clearScenario();
  startScenario({ id: 'photos', lang: 'ru', inputs: [images[0]] });
  completeCurrentStep([{ ...images[0], filename: 'cropped.png' }]);
  completeCurrentStep([{ ...images[0], filename: 'resized.png' }]);
  assert.equal(currentStep().tool, 'image-converter');
  assert.equal(hasDerivedOutputs(), true);
  assert.equal(hasDerivedOutputs(true), true);
  assert.equal(hasDerivedOutputs(false), true);
  completeCurrentStep([{ ...images[0], filename: 'converted.png' }]);
  skipCurrentStep();
  completeCurrentStep([{ ...images[0], filename: 'small.png' }]);
  assert.equal(activeScenario().finished, true);
  backToPreviousStep();
  assert.equal(activeScenario().finished, false);
  assert.equal(currentStep().tool, 'compress');
  assert.equal(finalOutputs()[0].filename, 'converted.png');
  backToPreviousStep();
  assert.equal(currentStep().tool, 'remove-exif');
  assert.equal(finalOutputs()[0].filename, 'converted.png');
  backToPreviousStep();
  assert.equal(currentStep().tool, 'image-converter');
  assert.equal(finalOutputs()[0].filename, 'resized.png');
  backToPreviousStep();
  assert.equal(currentStep().tool, 'resize-image');
  assert.equal(finalOutputs()[0].filename, 'cropped.png');
  backToPreviousStep();
  assert.equal(currentStep().tool, 'crop-image');
  assert.equal(finalOutputs()[0].filename, 'a.png');
  clearScenario();
});

test('finishing early keeps the result that is already on screen', () => {
  clearScenario();
  startScenario({ id: 'photos', lang: 'ru', inputs: images });
  completeCurrentStep([{ ...images[0], filename: 'resized.png' }]);
  assert.equal(currentStep().tool, 'image-converter');
  finishWithOutputs([{ ...images[0], filename: 'live-convert.png' }]);
  assert.equal(activeScenario().finished, true);
  assert.equal(finalOutputs()[0].filename, 'live-convert.png');
  clearScenario();
});

test('scenario URLs preserve the Pages base path', () => {
  assert.equal(withSiteBase('/en/prepare-photos/', '/miniServices/'), '/miniServices/en/prepare-photos/');
  assert.equal(withSiteBase('/podgotovit-dokumenty/', '/'), '/podgotovit-dokumenty/');
  assert.equal(withSiteBase('/x/', '/miniServices'), '/miniServices/x/');
});

test('scenario pages contain the guided controls and both language routes', () => {
  for (const [route, lang, words] of [
    ['/podgotovit-fotografii/', 'ru', ['Начать сценарий', 'необязательный']],
    ['/en/prepare-photos/', 'en', ['Start scenario', 'optional']],
    ['/podgotovit-dokumenty/', 'ru', ['Начать сценарий', 'Собрать или объединить PDF']],
    ['/en/prepare-documents/', 'en', ['Start scenario', 'Build or merge a PDF']],
  ]) {
    const html = fs.readFileSync(`dist/${route.replace(/^\/|\/$/g, '')}/index.html`, 'utf8');
    assert.match(html, new RegExp(`<html lang="${lang}"`), route);
    for (const word of words) assert.ok(html.includes(word), `${route}: ${word}`);
    for (const id of ['fileInput', 'startBtn', 'resumeBtn', 'stepList', 'summary']) {
      assert.ok(html.includes(`id="${id}"`), `${route}: ${id}`);
    }
  }
});
