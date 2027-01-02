import { createTagInput } from './TagInput.js';

export const order = 15;
const DB_ALIAS = 'archivarius';

function TAG_SVG() {
  return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="display:block"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>`;
}

function splitTags(str) {
  return String(str || '').split(/\s+/).map((s) => s.trim()).filter(Boolean);
}

function normalizeUserTag(raw) {
  return String(raw || '')
    .replace(/[^\p{L}\p{N}_]/gu, '')
    .trim()
    .toLowerCase();
}

function formatSqlDate(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export async function init(api) {
  if (!api.browser || !api.vault) return;

  let tagPanelOpen = false;
  let searchQuery = '';
  const selectedFilterTags = new Set();
  let allTagsCache = [];
  let cacheLoaded = false;
  let modalCloseFn = null;
  let hasUpdAtCol = null;

  function isVaultCurrent() {
    const p = api.store.get().currentPath;
    return Boolean(p && api.vault.isInsideVault(p));
  }

  function relDirForFile(filePath) {
    const vRoot = api.vault.getConfig().vaultDir.replace(/\/+$/, '');
    const rel = filePath.slice(vRoot.length).replace(/^\/+/, '');
    const parts = rel.split('/');
    const fileName = parts.pop();
    return { relDir: parts.join('/'), fileName };
  }

  function relDirForFolder(dirPath) {
    const vRoot = api.vault.getConfig().vaultDir.replace(/\/+$/, '');
    return dirPath.slice(vRoot.length).replace(/^\/+|\/+$/g, '');
  }

  async function ensureCols() {
    if (hasUpdAtCol !== null) return;
    const cols = await api.vault.openDb();
    hasUpdAtCol = cols.has('upd_at');
  }

  async function refreshAllTags(force = false) {
    if (cacheLoaded && !force) return allTagsCache;
    try {
      await api.vault.openDb();
      const res = await api.native.call('db.query', {
        alias: DB_ALIAS,
        sql: "SELECT DISTINCT tags FROM archivarius WHERE tags != ''"
      });
      const set = new Set();
      for (const r of res.rows || []) {
        splitTags(r.tags).forEach((t) => set.add(t));
      }
      allTagsCache = Array.from(set)
        .sort((a, b) => a.localeCompare(b, 'ru'))
        .map((t) => ({ id: t, name: t }));
      cacheLoaded = true;
    } catch (err) {
      console.warn('Tags cache load error:', err);
    }
    return allTagsCache;
  }

  async function updateFilesTags(paths, mutateFn) {
    await ensureCols();
    const updStr = formatSqlDate(Date.now());
    let updatedCount = 0;
    const updatedTags = new Map();

    for (const p of paths) {
      if (!api.vault.isInsideVault(p)) continue;
      const { relDir, fileName } = relDirForFile(p);
      const cands = api.vault.getPathCandidates(relDir);
      const ph = cands.map(() => '?').join(',');
      const res = await api.native.call('db.query', {
        alias: DB_ALIAS,
        sql: `SELECT id, tags FROM archivarius WHERE name = ? AND path IN (${ph}) LIMIT 1`,
        params: [fileName, ...cands]
      });
      const row = res.rows?.[0];
      if (!row) continue;

      const curList = splitTags(row.tags);
      const nextList = mutateFn(curList);
      const nextStr = Array.from(new Set(nextList)).join(' ');

      if (hasUpdAtCol) {
        await api.native.call('db.execute', {
          alias: DB_ALIAS,
          sql: 'UPDATE archivarius SET tags = ?, upd_at = ? WHERE id = ?',
          params: [nextStr, updStr, row.id]
        });
      } else {
        await api.native.call('db.execute', {
          alias: DB_ALIAS,
          sql: 'UPDATE archivarius SET tags = ? WHERE id = ?',
          params: [nextStr, row.id]
        });
      }
      updatedCount++;
      updatedTags.set(p, Array.from(new Set(nextList)));
    }

    if (updatedCount === 0) {
      api.native.call('system.toast', { text: 'Запись файла не найдена в archivarius.db' });
    }
    const known = new Set(allTagsCache.map(x => x.id));
    for (const arr of updatedTags.values()) for (const t of arr) if (!known.has(t)) { known.add(t); allTagsCache.push({ id: t, name: t }); }
    allTagsCache.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    return { updatedCount, updatedTags };
  }

  // Подгружаем теги из archivarius.db только для папок внутри Vault
  api.browser.registerEnricher(async (items) => {
    if (!isVaultCurrent()) {
      tagPanelOpen = false;
      searchQuery = '';
      selectedFilterTags.clear();
      return;
    }

    const curDir = api.store.get().currentPath;
    const relDir = relDirForFolder(curDir);
    const cands = api.vault.getPathCandidates(relDir);
    const ph = cands.map(() => '?').join(',');

    try {
      await ensureCols();
      const res = await api.native.call('db.query', {
        alias: DB_ALIAS,
        sql: `SELECT id, name, tags FROM archivarius WHERE path IN (${ph})`,
        params: cands
      });
      const map = new Map();
      for (const r of res.rows || []) {
        map.set(r.name, splitTags(r.tags));
      }
      items.forEach((item) => {
        if (!item.isDir) {
          item.tags = map.get(item.name) || [];
        }
      });
      refreshAllTags(false);
    } catch (err) {
      console.warn('Tags enrich error:', err);
    }
  });

  api.browser.registerFilter((item) => {
    if (!isVaultCurrent()) return true;
    const hasFilter = searchQuery.trim().length > 0 || selectedFilterTags.size > 0;
    if (!hasFilter) return true;
    if (item.isDir) return false;

    const tags = item.tags || [];
    for (const t of selectedFilterTags) {
      if (!tags.includes(t)) return false;
    }
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      return tags.some((t) => t.toLowerCase().includes(q));
    }
    return true;
  });

  // Кнопка фильтра тегов (только внутри Vault)
  api.slots.register('browser:right-controls', () => {
    if (!isVaultCurrent()) return null;
    const hasFilter = searchQuery.trim().length > 0 || selectedFilterTags.size > 0;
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

  // Панель фильтра тегов (только внутри Vault)
  api.slots.register('browser:toolbar', () => {
    if (!isVaultCurrent() || !tagPanelOpen) return null;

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

    if (searchQuery || selectedFilterTags.size > 0) {
      const reset = document.createElement('button');
      reset.className = 'btn sm';
      reset.textContent = 'Сброс';
      reset.onclick = () => {
        searchQuery = '';
        selectedFilterTags.clear();
        api.browser.recompute();
      };
      row.appendChild(reset);
    }
    wrap.appendChild(row);

    // Теги файлов текущей папки (плюс активные выбранные)
    const folderTags = new Set(selectedFilterTags);
    api.store.get().rawItems.forEach((i) => {
      if (!i.isDir) (i.tags || []).forEach((t) => folderTags.add(t));
    });
    const chipList = Array.from(folderTags).sort((a, b) => a.localeCompare(b, 'ru'));

    if (chipList.length > 0) {
      const chips = document.createElement('div');
      chips.className = 'tag-chips-scroll';
      chipList.forEach((t) => {
        const c = document.createElement('span');
        c.className = 'tag-chip clickable' + (selectedFilterTags.has(t) ? ' active' : '');
        c.textContent = t;
        c.onclick = () => {
          if (selectedFilterTags.has(t)) selectedFilterTags.delete(t);
          else selectedFilterTags.add(t);
          api.browser.recompute();
        };
        chips.appendChild(c);
      });
      wrap.appendChild(chips);
    }

    return wrap;
  }, 20);

  // Бейджи тегов на файлах (только внутри Vault)
  api.slots.register('browser:item-badges', ({ item }) => {
    if (!isVaultCurrent()) return null;
    const tags = item.tags || [];
    if (!tags.length) return null;
    const frag = document.createDocumentFragment();
    tags.forEach((t) => {
      const s = document.createElement('span');
      s.className = 'tag-chip';
      s.textContent = t;
      frag.appendChild(s);
    });
    return frag;
  });

  // Панель тегов в оверлее photo-viewer (только для файлов внутри Vault)
  api.slots.register('viewer:overlay-bottom', ({ file }) => {
    if (!file || !api.vault.isInsideVault(file.path)) return null;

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
        chip.textContent = t;

        const rm = document.createElement('span');
        rm.className = 'tag-remove';
        rm.textContent = '×';
        rm.onclick = async () => {
          const { updatedCount: ok } = await updateFilesTags([file.path], (list) => list.filter((x) => x !== t));
          if (ok > 0) {
            file.tags = (file.tags || []).filter((x) => x !== t);
            renderChips();
            api.browser.recompute();
          }
        };
        chip.appendChild(rm);
        chipsRow.appendChild(chip);
      });
    }

    renderChips();

    const tagInput = createTagInput({
      allTagsProvider: () => refreshAllTags(false),
      excludeIds: new Set(file.tags || []),
      dropDown: false,
      placeholder: 'Добавить тег...',
      onPick: async (rawName) => {
        const clean = normalizeUserTag(rawName);
        if (!clean) return;
        const { updatedCount: ok } = await updateFilesTags([file.path], (list) => (list.includes(clean) ? list : [...list, clean]));
        if (ok > 0) {
          if (!file.tags) file.tags = [];
          if (!file.tags.includes(clean)) file.tags.push(clean);
          renderChips();
          api.browser.recompute();
        }
      }
    });

    container.append(chipsRow, tagInput);
    return container;
  });

  // Кнопка массового тегирования в первой строке (только внутри Vault)
  api.slots.register('browser:bulk-row1', ({ paths }) => {
    if (!isVaultCurrent()) return null;
    const btn = document.createElement('button');
    btn.className = 'btn sm icon-btn';
    btn.title = 'Теги';
    btn.innerHTML = TAG_SVG();
    btn.onclick = () => openBulkModal(paths);
    return btn;
  }, 10);

  async function openBulkModal(paths) {
    const rawMap = new Map(api.store.get().rawItems.map((i) => [i.path, i]));
    const counts = new Map();
    paths.forEach((p) => {
      const item = rawMap.get(p);
      (item?.tags || []).forEach((t) => {
        counts.set(t, (counts.get(t) || 0) + 1);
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
      allTagsProvider: () => refreshAllTags(false),
      dropDown: true,
      placeholder: 'Создать или выбрать тег для всех...',
      onPick: async (rawName) => {
        const clean = normalizeUserTag(rawName);
        if (!clean) return;
        const r = await updateFilesTags(paths, (list) => (list.includes(clean) ? list : [...list, clean]));
        close();
        await reloadCurrentItemsTags(r.updatedTags);
      }
    });
    body.appendChild(inputWidget);

    if (counts.size > 0) {
      const label = document.createElement('div');
      label.style.fontSize = '12px';
      label.style.color = 'var(--muted)';
      label.textContent = 'Нажмите × чтобы снять тег со всех выделенных файлов:';
      body.appendChild(label);

      const list = document.createElement('div');
      list.style.display = 'flex';
      list.style.flexWrap = 'wrap';
      list.style.gap = '6px';

      for (const [tag, cnt] of counts.entries()) {
        const chip = document.createElement('span');
        chip.className = 'tag-chip';
        chip.textContent = cnt < paths.length ? `${tag} (${cnt}/${paths.length})` : tag;

        const rm = document.createElement('span');
        rm.className = 'tag-remove';
        rm.textContent = '×';
        rm.onclick = async () => {
          const r = await updateFilesTags(paths, (arr) => arr.filter((x) => x !== tag));
          close();
          await reloadCurrentItemsTags(r.updatedTags);
        };
        chip.appendChild(rm);
        list.appendChild(chip);
      }
      body.appendChild(list);
    }
  }

  async function reloadCurrentItemsTags(updatedTags) {
    if (api.browser.listFilterState && updatedTags && typeof api.browser.updateItemTagsInPlace === 'function') { api.browser.updateItemTagsInPlace(updatedTags); return; }
    const curDir = api.store.get().currentPath;
    if (curDir) await api.browser.loadDir(curDir);
  }

  api.events.on('screen:changed', ({ to }) => {
    if (to !== 'browser') modalCloseFn?.();
  });

  api.events.on('system:back', (ctx) => {
    if (!ctx.handled && modalCloseFn) {
      modalCloseFn();
      ctx.handled = true;
    }
  }, 90);
}
