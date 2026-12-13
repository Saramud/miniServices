/**
 * Local catalog search and category filter.
 * No query is written to the URL or sent anywhere; a reload restores the full
 * catalog. Only real cards present in the HTML can match.
 */

const STOP_WORDS = new Set([
  'в', 'во', 'на', 'и', 'или', 'для', 'с', 'со', 'по', 'из', 'к', 'the', 'a', 'an', 'to', 'for', 'of', 'and', 'or', 'in', 'on', 'with',
]);

export function normalizeSearch(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function tokens(text) {
  return normalizeSearch(text).split(' ').filter((token) => token && !STOP_WORDS.has(token));
}

function haystack(card) {
  return normalizeSearch(`${card.textContent} ${card.dataset.tags || ''}`);
}

export function initCatalog(root = document) {
  const search = root.getElementById('catalogSearch');
  const clear = root.getElementById('catalogSearchClear');
  const status = root.getElementById('catalogSearchStatus');
  const empty = root.getElementById('catalogEmpty');
  const reset = root.getElementById('catalogReset');
  const filters = [...root.querySelectorAll('.catalog-filters [data-category]')];
  const cards = [...root.querySelectorAll('.catalog-card')];
  const scenarios = root.getElementById('catalogScenarios');
  const ai = root.getElementById('catalogAi');
  if (!search || !cards.length) return null;

  let category = 'all';
  let query = '';

  const en = Boolean(document.documentElement.lang?.startsWith('en'));
  const emptyText = en ? 'No tools in this category.' : 'В этой категории нет инструментов.';

  function matches(card) {
    if (category !== 'all' && card.dataset.category !== category) return false;
    const wanted = tokens(query);
    if (!wanted.length) return true;
    const text = haystack(card);
    return wanted.every((token) => text.includes(token));
  }

  function apply() {
    let shown = 0;
    for (const card of cards) {
      const visible = matches(card);
      card.hidden = !visible;
      if (visible) shown += 1;
    }
    if (scenarios) scenarios.hidden = Boolean(query) || category !== 'all';
    if (ai) ai.hidden = Boolean(query) || category !== 'all';
    if (empty) empty.hidden = shown > 0;
    if (clear) clear.hidden = !query;
    for (const button of filters) {
      button.setAttribute('aria-pressed', String(button.dataset.category === category));
    }
    if (status) {
      status.textContent = en ? `${shown} tools shown` : `Показано инструментов: ${shown}`;
    }
    if (empty && shown === 0) {
      empty.querySelector('p').textContent = query
        ? (en ? `Nothing matches “${query}”.` : `По запросу «${query}» ничего нет.`)
        : emptyText;
      if (reset) reset.textContent = query
        ? (en ? 'Clear search' : 'Очистить поиск')
        : (en ? 'Reset filter' : 'Сбросить фильтр');
    }
  }

  search.addEventListener('input', () => {
    query = search.value;
    apply();
  });
  search.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && search.value) {
      search.value = '';
      query = '';
      apply();
      event.preventDefault();
    }
  });
  clear?.addEventListener('click', () => {
    search.value = '';
    query = '';
    apply();
    search.focus();
  });
  for (const button of filters) {
    button.addEventListener('click', () => {
      category = button.dataset.category;
      apply();
    });
  }
  reset?.addEventListener('click', () => {
    search.value = '';
    query = '';
    category = 'all';
    apply();
    search.focus();
  });

  apply();
  return { apply };
}

if (typeof document !== 'undefined' && document.getElementById('catalogSearch')) {
  initCatalog(document);
}
