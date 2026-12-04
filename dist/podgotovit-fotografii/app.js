import { isActiveView } from '../shared/nav-guard.js';
import { initScenarioPage } from '../shared/scenario-page.js';

if (isActiveView(import.meta.url)) {
  const en = String(document.documentElement.lang || '').toLowerCase().startsWith('en');
  initScenarioPage({
    id: 'photos',
    allowsPdf: false,
    plan: [
      { ru: 'Обрезать', en: 'Crop', optional: true },
      { ru: 'Изменить размер', en: 'Resize', optional: true },
      { ru: 'Конвертировать формат', en: 'Convert format', optional: true },
      { ru: 'Удалить метаданные', en: 'Remove metadata', optional: true },
      { ru: 'Сжать до нужного веса', en: 'Compress to a size limit', optional: false },
    ],
    limits: en
      ? 'JPG, PNG or WebP. Up to 50 photos, each up to 25 MiB and 40 MP.'
      : 'JPG, PNG или WebP. До 50 фото, каждое до 25 МиБ и 40 Мп.',
  });
}
