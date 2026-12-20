export const order = 15;
import { TagDb } from './TagDb.js';
import { createTagInput } from './TagInput.js';

function TAG_SVG() {
  return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="display:block"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>`;
}

export async function init(api) {
  if (!api.browser) return;
  const defaultDb = api.config.extra?.databases?.main || '/sdcard/MyEco/data/main.db';
  let tagCfg = await api.settings.loadPluginConfig('tags', { dbPath: defaultDb });

  const db = new TagDb(api.native, tagCfg.dbPath || defaultDb);
  await db.init();

  let allTagsCache = await db.getAllTags();
  const refreshAllTags = async () => {
    allTagsCache = await db.getAllTags();
    return allTagsCache;
  };

  let tagPanelOpen = false;
  let searchQuery = '';
  const selectedFilterIds = new Set();
  let modalCloseFn = null;

  api.settings.registerSection({
    id: 'tags',
    title: 'Плагин Теги',
    order: 15,
    render: (el) => {
      el.innerHTML = `
        <div class="field-label">Путь к базе тегов (SQLite)</div>
        <input class="input" id="tags-db-path" value="${String(tagCfg.dbPath || defaultDb).replace(/"/g, '&quot;')}">
        <button class="btn primary btn-save-center" id="tags-save">Сохранить настройки Тегов</button>
      `;
      el.querySelector('#tags-save').onclick = async () => {
        const next = { dbPath: el.querySelector('#tags-db-path').value.trim() || defaultDb };
        await api.settings.savePluginConfig('tags', next);
        tagCfg = next;
        await api.native.call('system.toast', { text: 'Сохранено. Перезагрузите UI для смены БД.' });
      };
    }
  });

  api.browser.registerEnricher(async (items) => {
    const files = items.filter((i) => !i.isDir);
    const map = await db.getTagsForFiles(files.map((f) => f.path));
    files.forEach((f) => {
      f.tags = map.get(f.path) || [];
    });
  });

  api.browser.registerFilter((item) => {
    const hasFilter = searchQuery.trim().length > 0 || selectedFilterIds.size > 0;
    if (!hasFilter) return true;
    if (item.isDir) return false;

    const tags = item.tags || [];
    for (const id of selectedFilterIds) {
      if (!tags.some((t) => t.id === id)) return false;
    }
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      return tags.some((t) => t.name.toLowerCase().includes(q));
    }
    return true;
  });

  // Кнопка тегов справа в ряду сортировки (слева от кнопки вида)
  api.slots.register('browser:right-controls', () => {
    const hasFilter = searchQuery.trim().length > 0 || selectedFilterIds.size > 0;
    const btn = document.createElement('button');
    btn.className = 'btn sm icon-btn' + (tagPanelOpen || hasFilter ? ' active' : '');
    btn.title = 'Фильтр по тегам';
    btn.innerHTML = TAG_SVG();
    btn.onclick = () => {
      tagPanelOpen = !tagPanelOpen;
      api.browser.render();
    };
    return btn;
  }, 10);

  // Панель тегов (показывается между кнопками и списком/плитками только при нажатой кнопке тегов)
  api.slots.register('browser:toolbar', () => {
    if (!tagPanelOpen) return null;

    const wrap = document.createElement('div');
    wrap.className = 'tag-filter-bar';

    const row = document.createElement('div');
    row.className = 'tag-filter-row';

    const input = document.createElement('input');
    input.className = 'input';
    input.style.flex = '1';
    input.placeholder = 'Живой поиск по тегам...';
    input.value = searchQuery;
    input.oninput = (e) => {
      searchQuery = e.target.value;
      api.browser.recompute();
    };

    row.appendChild(input);

    if (searchQuery || selectedFilterIds.size > 0) {
      const reset = document.createElement('button');
      reset.className = 'btn sm';
      reset.textContent = 'Сброс';
      reset.onclick = () => {
        searchQuery = '';
        selectedFilterIds.clear();
        api.browser.recompute();
      };
      row.appendChild(reset);
    }

    wrap.appendChild(row);

    if (allTagsCache.length > 0) {
      const chips = document.createElement('div');
      chips.className = 'tag-chips-scroll';
      allTagsCache.forEach((t) => {
        const c = document.createElement('span');
        c.className = 'tag-chip clickable' + (selectedFilterIds.has(t.id) ? ' active' : '');
        c.textContent = t.name;
        c.onclick = () => {
          if (selectedFilterIds.has(t.id)) selectedFilterIds.delete(t.id);
          else selectedFilterIds.add(t.id);
          api.browser.recompute();
        };
        chips.appendChild(c);
      });
      wrap.appendChild(chips);
    }

    return wrap;
  }, 20);

  api.slots.register('browser:item-badges', ({ item, mode, cols }) => {
    const tags = item.tags || [];
    if (!tags.length) return null;
    const frag = document.createDocumentFragment();
    const limit = mode === 'grid' && cols >= 4 ? 2 : 5;
    tags.slice(0, limit).forEach((t) => {
      const s = document.createElement('span');
      s.className = 'tag-chip';
      s.textContent = t.name;
      frag.appendChild(s);
    });
    if (tags.length > limit) {
      const more = document.createElement('span');
      more.className = 'tag-chip';
      more.textContent = `+${tags.length - limit}`;
      frag.appendChild(more);
    }
    return frag;
  });

  api.slots.register('viewer:overlay-bottom', ({ file }) => {
    const container = document.createElement('div');
    container.style.display = 'flex';
    container.style.flexDirection = 'column';
    container.style.gap = '6px';

    const chipsRow = document.createElement('div');
    chipsRow.className = 'tag-chips-scroll';

    function renderChips() {
      chipsRow.innerHTML = '';
      (file.tags || []).forEach((t) => {
        const chip = document.createElement('span');
        chip.className = 'tag-chip';
        chip.textContent = t.name;

        const rm = document.createElement('span');
        rm.className = 'tag-remove';
        rm.textContent = '×';
        rm.onclick = async () => {
          await db.removeTagFromFiles([file.path], t.id);
          file.tags = (file.tags || []).filter((x) => x.id !== t.id);
          renderChips();
          api.browser.recompute();
        };
        chip.appendChild(rm);
        chipsRow.appendChild(chip);
      });
    }

    renderChips();

    const tagInput = createTagInput({
      allTagsProvider: refreshAllTags,
      excludeIds: new Set((file.tags || []).map((t) => t.id)),
      dropDown: false,
      placeholder: 'Добавить тег...',
      onPick: async (name) => {
        const tag = await db.addTagToFiles([file.path], name);
        await refreshAllTags();
        if (!file.tags) file.tags = [];
        if (!file.tags.some((t) => t.id === tag.id)) file.tags.push(tag);
        renderChips();
        api.browser.recompute();
      }
    });

    container.append(chipsRow, tagInput);
    return container;
  });

  api.slots.register('browser:bulk-row1', ({ paths }) => {
    const btn = document.createElement('button');
    btn.className = 'btn sm icon-btn';
    btn.title = 'Теги';
    btn.innerHTML = TAG_SVG();
    btn.onclick = () => openBulkModal(paths);
    return btn;
  });

  async function openBulkModal(paths) {
    const map = await db.getTagsForFiles(paths);
    const counts = new Map();
    const tagObjs = new Map();
    paths.forEach((p) => {
      (map.get(p) || []).forEach((t) => {
        counts.set(t.id, (counts.get(t.id) || 0) + 1);
        tagObjs.set(t.id, t);
      });
    });

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';

    const card = document.createElement('div');
    card.className = 'modal-card';
    card.innerHTML = `
      <div class="modal-header">
        <span>Теги для ${paths.length} файлов</span>
        <button class="btn sm" id="bulk-close">✕</button>
      </div>
      <div class="modal-body" id="bulk-body"></div>
    `;
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    const close = () => {
      backdrop.remove();
      modalCloseFn = null;
    };
    modalCloseFn = close;
    card.querySelector('#bulk-close').onclick = close;
    backdrop.onclick = (e) => { if (e.target === backdrop) close(); };

    const body = card.querySelector('#bulk-body');

    const inputWidget = createTagInput({
      allTagsProvider: refreshAllTags,
      dropDown: true,
      placeholder: 'Создать или выбрать тег для всех...',
      onPick: async (name) => {
        await db.addTagToFiles(paths, name);
        await refreshAllTags();
        close();
        await reloadCurrentItemsTags();
      }
    });
    body.appendChild(inputWidget);

    if (tagObjs.size > 0) {
      const label = document.createElement('div');
      label.style.fontSize = '12px';
      label.style.color = 'var(--muted)';
      label.textContent = 'Нажмите × чтобы снять тег со всех выделенных файлов:';
      body.appendChild(label);

      const list = document.createElement('div');
      list.style.display = 'flex';
      list.style.flexWrap = 'wrap';
      list.style.gap = '6px';

      for (const [id, tag] of tagObjs.entries()) {
        const cnt = counts.get(id);
        const chip = document.createElement('span');
        chip.className = 'tag-chip';
        chip.textContent = cnt < paths.length ? `${tag.name} (${cnt}/${paths.length})` : tag.name;

        const rm = document.createElement('span');
        rm.className = 'tag-remove';
        rm.textContent = '×';
        rm.onclick = async () => {
          await db.removeTagFromFiles(paths, id);
          close();
          await reloadCurrentItemsTags();
        };
        chip.appendChild(rm);
        list.appendChild(chip);
      }
      body.appendChild(list);
    }
  }

  async function reloadCurrentItemsTags() {
    const items = api.store.get().rawItems;
    const files = items.filter((i) => !i.isDir);
    const map = await db.getTagsForFiles(files.map((f) => f.path));
    files.forEach((f) => { f.tags = map.get(f.path) || []; });
    api.browser.recompute();
  }

  api.events.on('system:back', (ctx) => {
    if (!ctx.handled && modalCloseFn) {
      modalCloseFn();
      ctx.handled = true;
    }
  });
}
