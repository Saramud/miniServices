/**
 * Local catalog search, category filter and the local "hidden tools" list.
 * No query is written to the URL or sent anywhere; a reload restores the full
 * catalog except for tools the user chose to hide. Only real cards present in
 * the HTML can match.
 */

import { TOOL_REGISTRY } from './tool-registry.js';
import { compatibleTools, detectFileKind } from './file-router.js';
import { currentSiteBase } from './site-path.js';
import {
  readHiddenToolIds,
  writeHiddenToolIds,
  onHiddenToolIdsChange,
} from './hidden-tools.js';
import { getActiveJobs, subscribe as subscribeJobs } from './jobs.js';
import { AIAdapter } from './ai-adapter.js';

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
  const fileInput = root.getElementById('catalogFileInput');
  const fileButton = root.getElementById('catalogFileButton');
  const fileStatus = root.getElementById('catalogFileStatus');
  const fileRoute = root.getElementById('catalogFileRoute');
  const fileRouteTitle = root.getElementById('catalogFileRouteTitle');
  const fileRouteFile = root.getElementById('catalogFileRouteFile');
  const fileRouteNote = root.getElementById('catalogFileRouteNote');
  const fileRouteMessage = root.getElementById('catalogFileRouteMessage');
  const fileRouteList = root.getElementById('catalogFileRouteList');
  const fileRouteClear = root.getElementById('catalogFileRouteClear');
  if (!search || !cards.length) return null;

  let category = 'all';
  let query = '';
  let editing = false;
  let previousFilters;
  let emptyAction = 'filter';
  // Stays hidden until availability is known, so an unsupported browser never
  // flashes the planner after load or after search/filter reset.
  let aiPlanAvailable = null;

  const en = Boolean(document.documentElement.lang?.startsWith('en'));
  const emptyText = en ? 'No tools in this category.' : 'В этой категории нет инструментов.';
  const cardIds = idsByCard(cards);
  const knownIds = new Set(cardIds.values());
  let hidden = new Set(readHiddenToolIds().filter((id) => knownIds.has(id)));
  const cardStatuses = new Map();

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

    const status = document.createElement('span');
    status.className = 'catalog-card__status';
    status.hidden = true;
    const dot = document.createElement('span');
    dot.className = 'catalog-card__status-dot';
    dot.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span');
    text.className = 'catalog-card__status-text';
    status.append(dot, text);
    (card.querySelector('.catalog-card__text') || card).append(status);
    cardStatuses.set(card, { status, text });
  }

  function renderRunningJobs() {
    const running = new Map();
    for (const job of getActiveJobs()) {
      if (job?.status !== 'running') continue;
      const id = job.page?.id || job.tool;
      if (!id || !knownIds.has(id)) continue;
      const percent = typeof job.progress === 'number' && job.progress > 0 && job.progress <= 1
        ? Math.round(job.progress * 100)
        : null;
      const previous = running.get(id);
      if (!previous || (previous.percent === null && percent !== null)) {
        running.set(id, { percent });
      }
    }
    for (const card of cards) {
      const info = cardStatuses.get(card);
      if (!info) continue;
      const job = running.get(cardIds.get(card));
      card.classList.toggle('is-running', Boolean(job));
      if (job) {
        card.dataset.running = job.percent === null ? 'true' : String(job.percent);
        info.status.hidden = false;
        info.text.textContent = en
          ? `Running${job.percent === null ? '…' : ` · ${job.percent}%`}`
          : `Выполняется${job.percent === null ? '…' : ` · ${job.percent}%`}`;
      } else {
        delete card.dataset.running;
        info.status.hidden = true;
        info.text.textContent = '';
      }
    }
  }

  function cardTitle(card) {
    return card.querySelector('.catalog-card__label')?.textContent.trim() || card.textContent.trim();
  }

  let fileRouteToken = 0;
  let selectedFile = null;
  let selectedFileKind = '';
  const iconSprite =
    root.querySelector('.catalog-search__field use')?.getAttribute('href')?.split('#')[0] ||
    (en ? '../catalog-icons.svg' : './catalog-icons.svg');

  function mimeForKind(kind) {
    const map = {
      pdf: 'application/pdf',
      heif: 'image/heic',
      image: 'image/jpeg',
      video: 'video/mp4',
      audio: 'audio/mpeg',
      text: 'text/plain',
    };
    return map[kind] || '';
  }

  function clearFileRoute({ focus = false } = {}) {
    fileRouteToken += 1;
    selectedFile = null;
    selectedFileKind = '';
    if (fileInput) fileInput.value = '';
    if (fileRoute) fileRoute.hidden = true;
    if (fileRouteList) fileRouteList.replaceChildren();
    fileRoute?.querySelector('.catalog-file-route__more')?.remove();
    if (fileRouteNote) {
      fileRouteNote.hidden = true;
      fileRouteNote.textContent = '';
    }
    if (fileRouteMessage) {
      fileRouteMessage.hidden = true;
      fileRouteMessage.textContent = '';
    }
    if (fileRouteFile) fileRouteFile.textContent = '';
    if (fileStatus) fileStatus.textContent = '';
    if (focus) fileButton?.focus();
  }

  function renderFileRoute(file, kind) {
    if (!fileRoute || !fileRouteList) return;
    fileRouteList.replaceChildren();
    fileRoute.querySelector('.catalog-file-route__more')?.remove();
    fileRoute.hidden = false;
    if (fileRouteFile) fileRouteFile.textContent = file.name;
    if (fileRouteNote) {
      fileRouteNote.hidden = true;
      fileRouteNote.textContent = '';
    }
    if (fileRouteMessage) {
      fileRouteMessage.hidden = true;
      fileRouteMessage.textContent = '';
    }
    const tools = compatibleTools(kind, {
      lang: en ? 'en' : 'ru',
      basePath: currentSiteBase(),
    });
    if (!tools.length) {
      if (fileRouteMessage) {
        fileRouteMessage.hidden = false;
        fileRouteMessage.textContent = kind
          ? en
            ? 'There is no matching tool for this file type yet.'
            : 'Для этого типа файла пока нет подходящего инструмента.'
          : en
            ? 'Could not recognise the file format. Choose a PDF, image, video, audio or subtitle file.'
            : 'Не удалось распознать формат файла. Выберите PDF, изображение, видео, аудио или субтитры.';
      }
      if (fileStatus) {
        fileStatus.textContent = en
          ? 'No matching tools.'
          : 'Подходящие инструменты не найдены.';
      }
      fileRouteTitle?.focus();
      return;
    }

    if (fileRouteNote) {
      fileRouteNote.hidden = false;
      fileRouteNote.textContent = en
        ? 'Your file is already selected — it will open in the chosen tool. No need to pick it again.'
        : 'Файл уже выбран — откроется в выбранном сервисе. Выбирать заново не нужно.';
    }

    const FILE_ROUTE_LIMIT = 4;
    for (const [index, tool] of tools.entries()) {
      const toolPath = new URL(tool.href, location.href).pathname;
      const card = cards.find((candidate) => {
        try {
          return new URL(candidate.getAttribute('href') || '', location.href).pathname === toolPath;
        } catch {
          return false;
        }
      });
      const link = document.createElement('a');
      link.className = 'catalog-file-route__item';
      link.href = tool.href;
      link.dataset.toolId = tool.id;

      const icon = document.createElement('span');
      icon.className = 'catalog-file-route__icon';
      icon.setAttribute('aria-hidden', 'true');
      const svg = document.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      svg.setAttribute('focusable', 'false');
      const use = document.createElementNS(SVG_NS, 'use');
      use.setAttribute(
        'href',
        card?.querySelector('.catalog-card__icon use')?.getAttribute('href') ||
          `${iconSprite}#${tool.icon}`,
      );
      svg.append(use);
      icon.append(svg);

      const text = document.createElement('span');
      text.className = 'catalog-file-route__text';
      const title = document.createElement('strong');
      title.textContent =
        card?.querySelector('.catalog-card__label')?.textContent.trim() || tool.title;
      text.append(title);
      const description = card
        ?.querySelector('.catalog-card__desc')
        ?.textContent.trim();
      if (description) {
        const small = document.createElement('span');
        small.textContent = description;
        text.append(small);
      }
      link.append(icon, text);
      if (index >= FILE_ROUTE_LIMIT) link.hidden = true;
      fileRouteList.append(link);
    }

    if (tools.length > FILE_ROUTE_LIMIT) {
      const extra = tools.length - FILE_ROUTE_LIMIT;
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'catalog-file-route__more';
      more.setAttribute('aria-expanded', 'false');
      more.setAttribute('aria-controls', 'catalogFileRouteList');
      const moreLabel = () => (en
        ? `Show ${extra} more tools ▾`
        : `Показать ещё ${extra} инструментов ▾`);
      const lessLabel = () => (en ? 'Show fewer ▴' : 'Свернуть ▴');
      more.textContent = moreLabel();
      more.addEventListener('click', () => {
        const expanded = more.getAttribute('aria-expanded') === 'true';
        const items = fileRouteList.querySelectorAll('.catalog-file-route__item');
        for (const [itemIndex, item] of items.entries()) {
          if (itemIndex >= FILE_ROUTE_LIMIT) item.hidden = expanded;
        }
        more.setAttribute('aria-expanded', String(!expanded));
        more.textContent = expanded ? moreLabel() : lessLabel();
      });
      fileRoute.append(more);
    }

    if (fileStatus) {
      fileStatus.textContent = en
        ? `${tools.length} matching tools`
        : `Подходящих инструментов: ${tools.length}`;
    }
    fileRouteTitle?.focus();
  }

  fileButton?.addEventListener('click', () => fileInput?.click());
  fileInput?.addEventListener('change', async () => {
    const file = fileInput.files?.[0] || null;
    fileInput.value = '';
    if (!file) return;
    const token = ++fileRouteToken;
    selectedFile = file;
    selectedFileKind = '';
    if (fileStatus) {
      fileStatus.textContent = en
        ? 'Checking the file…'
        : 'Определяем тип файла…';
    }
    let kind = '';
    try {
      kind = await detectFileKind(file);
    } catch {
      kind = '';
    }
    if (token !== fileRouteToken) return;
    selectedFileKind = kind;
    renderFileRoute(file, kind);
  });
  fileRouteClear?.addEventListener('click', () => clearFileRoute({ focus: true }));
  fileRouteList?.addEventListener('click', async (event) => {
    const link = event.target.closest('a.catalog-file-route__item');
    if (!link || !selectedFile || !selectedFileKind) return;
    if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const { navigate } = await import('./nav.js');
    if (!link.isConnected || !selectedFile) return;
    const opened = await navigate(new URL(link.href), {
      outputs: [
        {
          blob: selectedFile,
          filename: selectedFile.name,
          kind: selectedFileKind,
          mime: selectedFile.type || mimeForKind(selectedFileKind),
        },
      ],
    });
    if (!opened && link.isConnected && fileRouteMessage) {
      fileRouteMessage.hidden = false;
      fileRouteMessage.textContent = en
        ? 'Could not open the tool. Your file is still here — try the link again.'
        : 'Не удалось открыть инструмент. Файл остался здесь — попробуйте ссылку ещё раз.';
    }
  });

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
      else editLabel.textContent = en ? 'Customize list' : 'Настроить список';
    }
    editButton.setAttribute(
      'aria-label',
      editing
        ? (en ? 'Finish editing the tool list' : 'Закончить настройку списка')
        : hidden.size
          ? (en ? `Hidden: ${hidden.size} — customize the tool list` : `Скрытые: ${hidden.size} — настроить список инструментов`)
          : (en ? 'Customize the tool list' : 'Настроить список инструментов'),
    );
    editButton.title = editing
      ? (en ? 'Finish' : 'Закончить')
      : hidden.size
        ? (en ? 'Bring hidden tools back' : 'Вернуть скрытые сервисы')
        : (en ? 'Customize the tool list' : 'Настроить список инструментов');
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
    if (ai) ai.hidden = aiPlanAvailable !== true || Boolean(query) || category !== 'all';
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
    } else if (event.key === 'Escape' && fileRoute && !fileRoute.hidden) {
      clearFileRoute({ focus: true });
    }
  });

  onHiddenToolIdsChange((ids) => {
    hidden = new Set(ids.filter((id) => knownIds.has(id)));
    apply();
  });

  subscribeJobs(() => renderRunningJobs());

  if (ai) {
    new AIAdapter().availability('plan').then((status) => {
      aiPlanAvailable = status !== 'unavailable';
      document.documentElement.dataset.aiPlan = aiPlanAvailable ? 'available' : 'unavailable';
      if (!aiPlanAvailable) ai.open = false;
      apply();
    }).catch(() => {
      aiPlanAvailable = false;
      document.documentElement.dataset.aiPlan = 'unavailable';
      ai.open = false;
      apply();
    });
  }

  apply();
  renderRunningJobs();
  return { apply };
}

if (typeof document !== 'undefined' && document.getElementById('catalogSearch')) {
  initCatalog(document);
}
