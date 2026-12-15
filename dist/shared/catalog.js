/**
 * Local catalog search, category filter and the local "hidden tools" list.
 * No query is written to the URL or sent anywhere; a reload restores the full
 * catalog except for tools the user chose to hide. Only real cards present in
 * the HTML can match.
 */

import { TOOL_REGISTRY } from './tool-registry.js';
import {
  readHiddenToolIds,
  writeHiddenToolIds,
  onHiddenToolIdsChange,
} from './hidden-tools.js';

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

function cardSlug(card) {
  try {
    const href = card.getAttribute('href') || '';
    const path = new URL(href, document.baseURI).pathname.replace(/\/+$/, '');
    return path.split('/').filter(Boolean).pop() || '';
  } catch {
    return '';
  }
}

/**
 * Cards are matched to registry ids by the last path segment, so the same
 * hidden tool stays hidden on both the Russian and English catalog.
 */
function idsByCard(cards) {
  const idBySlug = new Map();
  for (const tool of TOOL_REGISTRY) {
    for (const route of [tool.ru, tool.en]) {
      const slug = String(route).replace(/\/+$/, '').split('/').filter(Boolean).pop();
      if (slug) idBySlug.set(slug, tool.id);
    }
  }
  return new Map(cards.map((card) => {
    const slug = cardSlug(card);
    return [card, idBySlug.get(slug) || slug];
  }));
}

export function initCatalog(root = document) {
  const search = root.getElementById('catalogSearch');
  const clear = root.getElementById('catalogSearchClear');
  const status = root.getElementById('catalogSearchStatus');
  const empty = root.getElementById('catalogEmpty');
  const reset = root.getElementById('catalogReset');
  const filters = [...root.querySelectorAll('.catalog-filters [data-category]')];
  const cards = [...root.querySelectorAll('.catalog-card')];
  const grid = root.querySelector('.catalog-grid');
  const editButton = root.getElementById('catalogEdit');
  const editLabel = root.getElementById('catalogEditLabel');
  const editHint = root.getElementById('catalogEditHint');
  const ai = root.getElementById('catalogAi');
  if (!search || !cards.length) return null;

  let category = 'all';
  let query = '';
  let editing = false;
  let previousFilters;
  let emptyAction = 'filter';

  const en = Boolean(document.documentElement.lang?.startsWith('en'));
  const emptyText = en ? 'No tools in this category.' : 'В этой категории нет инструментов.';
  const cardIds = idsByCard(cards);
  const knownIds = new Set(cardIds.values());
  let hidden = new Set(readHiddenToolIds().filter((id) => knownIds.has(id)));

  // In edit mode every card shows its action: crossed eye hides, open eye restores.
  const SVG_NS = 'http://www.w3.org/2000/svg';
  for (const card of cards) {
    const sprite = card.querySelector('.catalog-card__icon use')?.getAttribute('href')?.split('#')[0]
      || './catalog-icons.svg';
    const eye = document.createElement('span');
    eye.className = 'catalog-card__eye';
    eye.setAttribute('aria-hidden', 'true');
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const use = document.createElementNS(SVG_NS, 'use');
    use.dataset.sprite = sprite;
    use.setAttribute('href', `${sprite}#icon-eye-off`);
    svg.append(use);
    eye.append(svg);
    card.append(eye);
  }

  function cardTitle(card) {
    return card.querySelector('.catalog-card__label')?.textContent.trim() || card.textContent.trim();
  }

  function matches(card) {
    const userHidden = hidden.has(cardIds.get(card));
    if (!editing && userHidden) return false;
    if (category !== 'all' && card.dataset.category !== category) return false;
    const wanted = tokens(query);
    if (!wanted.length) return true;
    const text = haystack(card);
    return wanted.every((token) => text.includes(token));
  }

  function updateEditButton() {
    if (!editButton) return;
    editButton.setAttribute('aria-pressed', String(editing));
    if (editHint) editHint.hidden = !editing;
    if (editLabel) {
      if (editing) editLabel.textContent = en ? 'Done' : 'Готово';
      else if (hidden.size) editLabel.textContent = en ? `Hidden: ${hidden.size}` : `Скрытые: ${hidden.size}`;
      else editLabel.textContent = en ? 'Hide' : 'Скрыть';
    }
    editButton.setAttribute(
      'aria-label',
      editing
        ? (en ? 'Finish editing the tool list' : 'Закончить настройку списка')
        : (en ? 'Hide unneeded tools or bring them back' : 'Скрыть ненужные сервисы или вернуть их'),
    );
    editButton.title = editing
      ? (en ? 'Finish' : 'Закончить')
      : hidden.size
        ? (en ? 'Bring hidden tools back' : 'Вернуть скрытые сервисы')
        : (en ? 'Hide tools you do not use' : 'Скрыть ненужные сервисы');
  }

  function categoryIsFullyHidden() {
    const scoped = category === 'all' ? cards : cards.filter((card) => card.dataset.category === category);
    return scoped.length > 0 && scoped.every((card) => hidden.has(cardIds.get(card)));
  }

  function apply() {
    let shown = 0;
    if (grid) grid.dataset.editing = String(editing);
    for (const card of cards) {
      const id = cardIds.get(card);
      const userHidden = hidden.has(id);
      card.classList.toggle('is-user-hidden', editing && userHidden);
      const eyeUse = card.querySelector('.catalog-card__eye use');
      if (eyeUse) {
        const sprite = eyeUse.dataset.sprite || './catalog-icons.svg';
        eyeUse.setAttribute('href', `${sprite}#${userHidden ? 'icon-eye' : 'icon-eye-off'}`);
      }
      if (editing) {
        card.setAttribute('role', 'button');
        card.setAttribute('aria-pressed', String(userHidden));
        const title = cardTitle(card);
        const action = userHidden ? (en ? 'Bring back' : 'Вернуть') : (en ? 'Hide' : 'Скрыть');
        card.setAttribute('aria-label', en ? `${action} “${title}”` : `${action} «${title}»`);
      } else {
        card.removeAttribute('role');
        card.removeAttribute('aria-pressed');
        card.removeAttribute('aria-label');
      }
      const visible = matches(card);
      card.hidden = !visible;
      if (visible) shown += 1;
    }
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
      const fullyHidden = !query && categoryIsFullyHidden();
      if (query) {
        emptyAction = 'filter';
        empty.querySelector('p').textContent = en
          ? `Nothing matches “${query}”.`
          : `По запросу «${query}» ничего нет.`;
        if (reset) reset.textContent = en ? 'Clear search' : 'Очистить поиск';
      } else if (fullyHidden) {
        emptyAction = 'edit';
        empty.querySelector('p').textContent = en
          ? 'All tools here are hidden. Open the list to bring them back.'
          : 'Все инструменты здесь скрыты. Откройте список, чтобы вернуть их.';
        if (reset) reset.textContent = en ? 'Show tools' : 'Показать инструменты';
      } else {
        emptyAction = 'filter';
        empty.querySelector('p').textContent = emptyText;
        if (reset) reset.textContent = en ? 'Reset filter' : 'Сбросить фильтр';
      }
    }
    updateEditButton();
  }

  function setEditing(next) {
    if (editing === next) return;
    editing = next;
    if (editing) {
      previousFilters = { category, query };
      category = 'all';
      query = '';
    } else {
      ({ category, query } = previousFilters);
      search.blur();
    }
    search.value = query;
    apply();
  }

  function toggleCard(card) {
    if (!editing) return;
    const id = cardIds.get(card);
    if (hidden.has(id)) hidden.delete(id);
    else hidden.add(id);
    writeHiddenToolIds([...hidden]);
    apply();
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
    if (emptyAction === 'edit') {
      setEditing(true);
      return;
    }
    search.value = '';
    query = '';
    category = 'all';
    apply();
    search.focus();
  });

  editButton?.addEventListener('click', () => {
    setEditing(!editing);
  });

  for (const card of cards) {
    card.addEventListener('click', (event) => {
      if (!editing) return;
      event.preventDefault();
      toggleCard(card);
    });
    card.addEventListener('keydown', (event) => {
      if (!editing) return;
      if (event.key === ' ' || event.key === 'Spacebar') {
        event.preventDefault();
        toggleCard(card);
      }
    });
  }

  root.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && editing) {
      setEditing(false);
      editButton?.focus();
    }
  });

  onHiddenToolIdsChange((ids) => {
    hidden = new Set(ids.filter((id) => knownIds.has(id)));
    apply();
  });

  apply();
  return { apply };
}

if (typeof document !== 'undefined' && document.getElementById('catalogSearch')) {
  initCatalog(document);
}
