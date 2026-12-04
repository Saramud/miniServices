/** Scenario step controls embedded on a real tool page. */

import {
  activeScenario,
  backToPreviousStep,
  completeCurrentStep,
  currentStep,
  finishWithOutputs,
  hasDerivedOutputs,
  navigateToCurrentStep,
  navigateToScenarioPage,
  skipCurrentStep,
  stepLabel,
} from './scenario-context.js';

const SCENARIO_NAMES = {
  photos: ['Отправить фотографии', 'Send photos'],
  documents: ['Подготовить документы', 'Prepare documents'],
};

export function bindScenarioBar(body, { toolId, getOutputs }) {
  if (!body) return null;
  let bar = null;
  let observer = null;

  const en = () => document.documentElement.lang?.startsWith('en');
  const t = (ru, english) => (en() ? english : ru);
  const matches = () => {
    const scenario = activeScenario();
    return Boolean(scenario && !scenario.finished && currentStep()?.tool === toolId);
  };

  function build() {
    const section = document.createElement('section');
    section.className = 'scenario-bar';
    section.setAttribute('aria-label', t('Шаг сценария', 'Scenario step'));

    const meta = document.createElement('div');
    meta.className = 'scenario-bar__meta';
    const name = document.createElement('strong');
    const step = document.createElement('span');
    meta.append(name, step);

    const actions = document.createElement('div');
    actions.className = 'scenario-bar__actions';
    const back = button('scenarioBarBack', t('Назад', 'Back'));
    const skip = button('scenarioBarSkip', t('Пропустить шаг', 'Skip step'));
    const finish = button('scenarioBarFinish', t('Завершить сценарий', 'Finish scenario'));
    const next = button('scenarioBarContinue', t('Продолжить', 'Continue'));
    next.className = 'button button--primary button--small';
    for (const control of [back, skip, finish, next]) actions.append(control);

    const status = document.createElement('p');
    status.className = 'scenario-bar__status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');

    section.append(meta, actions, status);
    back.addEventListener('click', onBack);
    skip.addEventListener('click', onSkip);
    finish.addEventListener('click', onFinish);
    next.addEventListener('click', onContinue);
    return { section, meta, name, step, back, skip, finish, next, status };
  }

  function button(id, label) {
    const element = document.createElement('button');
    element.type = 'button';
    element.id = id;
    element.className = 'button button--ghost button--small';
    element.textContent = label;
    return element;
  }

  function update() {
    observer?.disconnect();
    try {
      if (document.body !== body) return;
      if (!matches()) {
        bar?.section.remove();
        bar = null;
        return;
      }
      if (!bar) {
        bar = build();
        const main = body.querySelector('.tool-main');
        if (!main) return;
        main.prepend(bar.section);
      }
      const scenario = activeScenario();
      const stepInfo = currentStep();
      const index = scenario.index;
      const processing = body.dataset.toolState === 'processing';
      bar.name.textContent = en() ? SCENARIO_NAMES[scenario.id][1] : SCENARIO_NAMES[scenario.id][0];
      bar.step.textContent = t(
        `Шаг ${index + 1} из ${scenario.steps.length}${stepInfo.optional ? ' · необязательный' : ''}`,
        `Step ${index + 1} of ${scenario.steps.length}${stepInfo.optional ? ' · optional' : ''}`,
      );
      bar.status.textContent = processing
        ? t('Дождитесь завершения текущего шага.', 'Wait for the current step to finish.')
        : t('Файлы передаются между шагами без скачивания.', 'Files move between steps without a download.');
      const outputs = getOutputs();
      const ready = Array.isArray(outputs) && outputs.length > 0;
      bar.back.disabled = processing || index <= 0;
      bar.skip.hidden = !stepInfo.optional;
      bar.skip.disabled = processing;
      bar.finish.disabled = processing;
      bar.next.hidden = !ready;
      bar.next.disabled = processing;
      bar.next.textContent = index === scenario.steps.length - 1
        ? t('Завершить и скачать', 'Finish and download')
        : t('Продолжить', 'Continue');
    } finally {
      observer?.observe(body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['hidden', 'data-tool-state'],
      });
    }
  }

  async function onContinue() {
    const scenario = activeScenario();
    if (!scenario || scenario.finished) return;
    const outputs = getOutputs();
    if (!outputs?.length) return;
    completeCurrentStep(outputs);
    if (activeScenario().finished) await navigateToScenarioPage();
    else await navigateToCurrentStep();
  }

  async function onSkip() {
    const scenario = activeScenario();
    if (!scenario || !currentStep()?.optional) return;
    skipCurrentStep();
    if (activeScenario().finished) await navigateToScenarioPage();
    else await navigateToCurrentStep();
  }

  async function onBack() {
    const scenario = activeScenario();
    if (!scenario || scenario.index <= 0) return;
    if (hasDerivedOutputs(getOutputs().length > 0)) {
      const ok = window.confirm(t(
        'Вернуться к предыдущему шагу? Последующие результаты будут удалены, их придётся создать заново.',
        'Go back to the previous step? Later results will be removed and must be created again.',
      ));
      if (!ok) return;
    }
    backToPreviousStep();
    await navigateToCurrentStep();
  }

  async function onFinish() {
    if (!activeScenario()) return;
    finishWithOutputs(getOutputs());
    await navigateToScenarioPage();
  }

  observer = new MutationObserver(() => queueMicrotask(update));
  observer.observe(body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['hidden', 'data-tool-state'],
  });
  document.addEventListener('miniservices:navigated', update);
  queueMicrotask(update);
  return { update, destroy: () => observer?.disconnect() };
}
