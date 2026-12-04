/**
 * Guided scenario state. This module is shared by the scenario launcher and
 * every tool page that can be a step. It lives in the current document only;
 * a hard reload intentionally clears the chain.
 */

import { routeFor, toolById } from './tool-registry.js';

const LABELS = {
  'resize-image': ['Изменить размер', 'Resize'],
  'crop-image': ['Обрезать', 'Crop'],
  'image-converter': ['Конвертировать', 'Convert'],
  'remove-exif': ['Удалить метаданные', 'Remove metadata'],
  compress: ['Сжать до веса', 'Compress to a limit'],
  'photos-to-pdf': ['Собрать PDF', 'Build a PDF'],
  'merge-pdf': ['Объединить PDF', 'Merge PDF'],
  'organize-pdf': ['Проверить страницы', 'Check pages'],
  'compress-pdf': ['Сжать PDF', 'Compress PDF'],
  'sign-pdf': ['Подписать', 'Sign'],
};

function step(tool, optional = false) {
  return {
    tool,
    optional,
    ru: LABELS[tool]?.[0] || tool,
    en: LABELS[tool]?.[1] || tool,
  };
}

export const SCENARIO_PAGES = Object.freeze({
  photos: { ru: '/podgotovit-fotografii/', en: '/en/prepare-photos/' },
  documents: { ru: '/podgotovit-dokumenty/', en: '/en/prepare-documents/' },
});

let active = null;

export function startScenario({ id, lang = 'ru', inputs, page = null }) {
  if (!['photos', 'documents'].includes(id)) throw new Error('scenario');
  if (!Array.isArray(inputs) || !inputs.length) throw new Error('inputs');
  const kinds = new Set(inputs.map((input) => input.kind));
  let steps;
  if (id === 'photos') {
    steps = [
      ...(inputs.length === 1 ? [step('crop-image', true)] : []),
      step('resize-image', true),
      step('image-converter', true),
      step('remove-exif', true),
      step('compress', false),
    ];
  } else if (kinds.has('pdf')) {
    steps = inputs.length > 1
      ? [step('merge-pdf', false), step('organize-pdf', true), step('compress-pdf', true), step('sign-pdf', true)]
      : [step('organize-pdf', false), step('compress-pdf', true), step('sign-pdf', true)];
  } else {
    steps = [
      step('photos-to-pdf', false),
      step('organize-pdf', true),
      step('compress-pdf', true),
      step('sign-pdf', true),
    ];
  }
  active = {
    id,
    lang: String(lang).startsWith('en') ? 'en' : 'ru',
    page: page || SCENARIO_PAGES[id],
    steps,
    index: 0,
    inputs: [inputs],
    outputs: new Array(steps.length).fill(null),
    finished: false,
    startedAt: Date.now(),
  };
  return active;
}

export function activeScenario() {
  return active;
}

export function currentStep() {
  return active && !active.finished ? active.steps[active.index] || null : null;
}

export function currentInputs() {
  return active ? active.inputs[active.index] || [] : [];
}

export function completeCurrentStep(outputs) {
  if (!active || active.finished || !outputs?.length) return null;
  active.outputs[active.index] = outputs;
  if (active.index + 1 < active.steps.length) {
    active.inputs[active.index + 1] = outputs;
    active.index += 1;
  } else {
    active.index = active.steps.length;
    active.finished = true;
  }
  return active;
}

export function skipCurrentStep() {
  if (!active || active.finished) return null;
  const stepInfo = active.steps[active.index];
  if (!stepInfo?.optional) return null;
  active.outputs[active.index] = null;
  if (active.index + 1 < active.steps.length) {
    active.inputs[active.index + 1] = active.inputs[active.index];
    active.index += 1;
  } else {
    active.index = active.steps.length;
    active.finished = true;
  }
  return active;
}

export function hasDerivedOutputs(extra = false) {
  if (!active) return false;
  if (extra) return true;
  const target = Math.max(0, active.index - 1);
  return active.outputs.some((output, index) => index >= target && output);
}

export function backToPreviousStep() {
  if (!active || active.index <= 0) return null;
  const target = active.index - 1;
  for (let index = target; index < active.steps.length; index += 1) {
    active.outputs[index] = null;
    if (index + 1 < active.steps.length) active.inputs[index + 1] = null;
  }
  active.index = target;
  active.finished = false;
  return active;
}

export function finishEarly() {
  if (!active) return null;
  active.finished = true;
  active.index = active.steps.length;
  return active;
}

/** Finish now, but keep the result that is currently ready on screen. */
export function finishWithOutputs(outputs) {
  if (!active) return null;
  if (!active.finished && outputs?.length) {
    active.outputs[active.index] = outputs;
  }
  return finishEarly();
}

export function finalOutputs() {
  if (!active) return [];
  for (let index = active.outputs.length - 1; index >= 0; index -= 1) {
    if (active.outputs[index]?.length) return active.outputs[index];
  }
  return active.inputs[0] || [];
}

export function scenarioStepStatus(index) {
  if (!active) return 'pending';
  if (active.outputs[index]?.length) return 'done';
  if (active.index > index) return 'skipped';
  if (!active.finished && active.index === index) return 'current';
  return 'pending';
}

export function clearScenario() {
  active = null;
}

/** Adds the site base path, which is /miniServices/ on GitHub Pages. */
export function withSiteBase(route, basePath = '/') {
  const base = String(basePath || '/').replace(/\/+$/, '');
  const clean = String(route || '/').replace(/^\/+/, '');
  return `${base}/${clean}`.replace(/\/{2,}/g, '/');
}

function currentSiteBase() {
  if (typeof document === 'undefined') return '/';
  const icon = document.querySelector('link[rel="icon"]');
  if (!icon) return '/';
  try {
    const path = new URL(icon.href, location.href).pathname;
    return path.slice(0, path.lastIndexOf('/') + 1) || '/';
  } catch {
    return '/';
  }
}

export async function navigateToCurrentStep() {
  if (!active || active.finished) return false;
  const stepInfo = currentStep();
  const tool = toolById(stepInfo.tool);
  if (!tool) return false;
  const { navigate } = await import('./nav.js');
  return navigate(new URL(withSiteBase(routeFor(tool, active.lang), currentSiteBase()), location.origin), {
    outputs: currentInputs(),
    sourceTool: 'scenario',
  });
}

export async function navigateToScenarioPage() {
  if (!active) return false;
  const { navigate } = await import('./nav.js');
  return navigate(new URL(withSiteBase(active.page[active.lang], currentSiteBase()), location.origin));
}

export function stepLabel(stepInfo, lang = 'ru') {
  return lang === 'en' ? stepInfo.en : stepInfo.ru;
}
