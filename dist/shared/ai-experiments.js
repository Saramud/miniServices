import { TOOL_REGISTRY } from './tool-registry.js';
import { isActiveView } from './nav-guard.js';
import { createAIBox, element, renderText, appendTextDownload, safeBase } from './ai-ui.js';
import { readHiddenToolIds } from './hidden-tools.js';

export function mountImageDescription(container, { en, getImages }) {
  const t = (ru, english) => en ? english : ru;
  const title = t('Описание изображения', 'Image description');
  const details = element('details', '', 'advanced');
  details.append(element('summary', title));
  container.append(details);
  const box = createAIBox(details, { en, experimental: true, title });
  box.root.querySelector('h3').remove();
  const label = element('label', t('Изображение', 'Image'));
  const select = element('select'); label.append(select); box.controls.append(label);
  box.controls.append(element('p', t('Краткий ALT-текст на английском. Выберите одно изображение из списка.', 'Concise English alt text. Choose one image from the list.'), 'ai-note'));
  const button = box.button(t('Создать описание', 'Create description'));
  let images = [], signature = '';
  function refresh() { box.available(button, 'describe', {}, images.length > 0); }
  function update() {
    const next = getImages();
    if (next.length === images.length && next.every((item, index) => item.blob === images[index].blob)) return;
    images = [...next]; signature = ''; box.invalidate();
    select.replaceChildren(); images.forEach((image, index) => {
      const option = element('option', image.name); option.value = String(index); select.append(option);
    }); refresh();
  }
  select.addEventListener('change', () => { signature = ''; box.invalidate(); refresh(); });
  box.root.addEventListener('ai-refresh', refresh);
  button.addEventListener('click', () => {
    const image = images[Number(select.value)]; if (!image) return;
    signature = image.name;
    box.run((runtime) => box.adapter.describe(image.blob, runtime), (text, output) => {
      renderText(output, text, 'en'); appendTextDownload(output, text, `${safeBase(signature)}-alt.txt`, en);
    });
  });
  refresh(); return { update, root: details };
}

if (typeof document !== 'undefined' && isActiveView(import.meta.url) && document.getElementById('aiPlanner')) {
  const en = document.documentElement.lang === 'en';
  const t = (ru, english) => en ? english : ru;
  const box = createAIBox(document.getElementById('aiPlanner'), { en, experimental: true, title: t('Подобрать инструменты для задачи', 'Find tools for a task') });
  const source = box.language(t('Язык запроса', 'Request language'), en ? 'en' : 'ru');
  const label = element('label', t('Что нужно сделать с файлами?', 'What do you need to do with your files?'));
  const request = element('textarea', '', 'ai-input'); request.maxLength = 2000;
  request.placeholder = t('Например: уменьшить фотографии и собрать их в PDF', 'For example: compress photos and combine them into a PDF');
  label.append(request); box.controls.after(label);
  const button = box.button(t('Подобрать шаги', 'Suggest steps'));
  const cards = [...document.querySelectorAll('.catalog-card')];
  // Only routes that actually appear in the visible static catalog are exposed.
  const tools = TOOL_REGISTRY.flatMap((tool) => {
    const card = cards.find((card) => new URL(card.href).pathname.endsWith(tool[en ? 'en' : 'ru']));
    return card ? [{ ...tool, title: card.querySelector('.catalog-card__label').textContent, href: card.href }] : [];
  });
  function refresh() { box.available(button, 'plan', { sourceLanguage: source.value }, Boolean(request.value.trim())); }
  for (const control of [request, source]) control.addEventListener(control === request ? 'input' : 'change', () => { box.invalidate(); refresh(); });
  box.root.addEventListener('ai-refresh', refresh);
  button.addEventListener('click', () => {
    const text = request.value;
    const hidden = new Set(readHiddenToolIds());
    const available = tools.filter((tool) => !hidden.has(tool.id));
    box.run((runtime) => box.adapter.plan(text, available.map(({ id, accepts, produces }) => ({ id, accepts, produces })), { ...runtime, sourceLanguage: source.value }), (steps, output) => {
      if (!steps.length) { output.append(element('p', t('Для этой задачи подходящих инструментов нет. Попробуйте уточнить запрос.', 'No tools fit this task. Try a more specific request.'))); return; }
      output.append(element('p', t('Предложенный план. Открывайте шаги по очереди; выполнение запускаете вы.', 'Suggested plan. Open steps in order; you start each operation.')));
      const list = element('ol');
      for (const id of steps) {
        const tool = available.find((tool) => tool.id === id);
        const item = element('li'); const link = element('a', tool.title); link.href = tool.href;
        item.append(link); list.append(item);
      }
      output.append(list);
    });
  });
  refresh();
}
