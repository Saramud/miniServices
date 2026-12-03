/**
 * Scenario metadata and a small, testable flow model.
 *
 * The catalog uses the metadata to describe only chains that exist today.
 * `ScenarioFlow` is deliberately independent of the DOM: a later wizard can
 * reuse it to mark derived results stale when an earlier step changes.
 */

export const SCENARIOS = Object.freeze([
  Object.freeze({
    id: 'documents',
    ru: 'Подготовить документы',
    en: 'Prepare documents',
    start: 'photos-to-pdf',
    steps: Object.freeze(['photos-to-pdf', 'merge-pdf', 'organize-pdf']),
  }),
  Object.freeze({
    id: 'photos',
    ru: 'Отправить фотографии',
    en: 'Send photos',
    start: 'resize-image',
    steps: Object.freeze(['resize-image', 'image-converter', 'compress']),
  }),
  Object.freeze({
    id: 'pdf',
    ru: 'Подготовить PDF',
    en: 'Prepare a PDF',
    start: 'merge-pdf',
    steps: Object.freeze(['merge-pdf', 'organize-pdf', 'split-pdf']),
  }),
  Object.freeze({
    id: 'poster',
    ru: 'Распечатать постер',
    en: 'Print a poster',
    start: 'print',
    steps: Object.freeze(['print']),
  }),
]);

export function scenarioById(id) {
  return SCENARIOS.find((scenario) => scenario.id === id) || null;
}

export class ScenarioFlow {
  constructor(scenario) {
    if (!scenario || !scenario.steps?.length) throw new Error('scenario');
    this.scenario = scenario;
    this.index = 0;
    this.outputs = new Map();
  }

  get current() {
    return this.scenario.steps[this.index] || null;
  }

  get done() {
    return this.index >= this.scenario.steps.length;
  }

  canGoBack() {
    return this.index > 0;
  }

  complete(output) {
    if (this.done) return this.current;
    this.outputs.set(this.current, output);
    this.index += 1;
    return this.current;
  }

  skip() {
    if (this.done) return this.current;
    this.index += 1;
    return this.current;
  }

  back() {
    if (!this.canGoBack()) return this.current;
    this.index -= 1;
    this.invalidateFrom(this.index);
    return this.current;
  }

  /** Editing step N keeps earlier outputs and drops every derived output. */
  invalidateFrom(index) {
    const steps = this.scenario.steps;
    for (let position = index; position < steps.length; position += 1) {
      this.outputs.delete(steps[position]);
    }
  }

  outputFor(stepId) {
    return this.outputs.get(stepId) || null;
  }

  remaining() {
    return this.scenario.steps.slice(this.index);
  }
}
