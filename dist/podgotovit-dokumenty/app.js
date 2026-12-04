import { isActiveView } from '../shared/nav-guard.js';
import { initScenarioPage } from '../shared/scenario-page.js';

if (isActiveView(import.meta.url)) {
  const en = String(document.documentElement.lang || '').toLowerCase().startsWith('en');
  initScenarioPage({
    id: 'documents',
    allowsPdf: true,
    plan: [
      { ru: 'Собрать или объединить PDF', en: 'Build or merge a PDF', optional: false },
      { ru: 'Проверить страницы', en: 'Check pages', optional: true },
      { ru: 'Сжать PDF', en: 'Compress PDF', optional: true },
      { ru: 'Подписать', en: 'Sign', optional: true },
    ],
    limits: en
      ? 'Up to 50 photos or 10 PDFs; PDFs up to 100 MiB and 200 pages.'
      : 'Фото до 50 файлов или PDF до 10 файлов, 100 МиБ и 200 страниц.',
  });
}
