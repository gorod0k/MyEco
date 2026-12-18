import { formatSize, formatDate, naturalCompare, getExt } from './Formatters.js';

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'svg', 'avif', 'bmp', 'heic', 'heif']);

function folderSvg(isHidden, size = 20) {
  const color = isHidden ? '#6e7681' : '#eab308';
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${color}" style="display:block;flex-shrink:0"><path d="M10 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>`;
}

export class BrowserView {
  constructor({ rootEl, config, store, events, slots }) {
    this.rootEl = rootEl;
    this.config = config;
    this.store = store;
    this.events = events;
    this.slots = slots;

    this.fileHandlers = new Map();
    this.filters = [];
    this.enrichers = [];
  }

  registerFileHandler(extensions, handler) {
    for (const ext of extensions) {
      this.fileHandlers.set(ext.toLowerCase(), handler);
    }
  }

  registerFilter(fn) {
    this.filters.push(fn);
  }

  registerEnricher(fn) {
    this.enrichers.push(fn);
  }

  async openRoot(rootObj) {
    this.store.set({
      currentRoot: rootObj,
      currentPath: rootObj.path,
      page: 1,
      selection: new Set()
    });
    await this.loadDir(rootObj.path);
  }

  async loadDir(dirPath) {
    this.store.set({ currentPath: dirPath, loading: true, error: null, page: 1, selection: new Set() });
    this.render();
    try {
      const res = await window.Native.call('fs.listDir', { path: dirPath });
      const items = res.items.filter((item) => item.name !== '.' && item.name !== '..');

      for (const enrich of this.enrichers) {
        await enrich(items);
      }

      this.store.set({ rawItems: items, loading: false });
      this.recompute();
    } catch (err) {
      this.store.set({ rawItems: [], visibleItems: [], loading: false, error: err.message });
      this.render();
    }
  }

  recompute() {
    const st = this.store.get();
    let list = st.rawItems.filter((item) => this.filters.every((fn) => fn(item, st)));

    const dirSign = st.sortDir === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      let cmp = 0;
      if (st.sortBy === 'name') cmp = naturalCompare(a.name, b.name);
      else if (st.sortBy === 'size') cmp = (a.size - b.size) || naturalCompare(a.name, b.name);
      else if (st.sortBy === 'mtime') cmp = (a.mtime - b.mtime) || naturalCompare(a.name, b.name);
      return cmp * dirSign;
    });

    const totalPages = Math.max(1, Math.ceil(list.length / st.pageSize));
    const page = Math.min(Math.max(1, st.page), totalPages);
    this.store.set({ visibleItems: list, page });
    this.render();
  }

  getSortedOpenableFiles() {
    return this.store.get().visibleItems.filter((i) => !i.isDir && this.fileHandlers.has(getExt(i.name)));
  }

  navigateUp() {
    const st = this.store.get();
    if (!st.currentRoot || st.currentPath === st.currentRoot.path) return false;
    const parent = st.currentPath.replace(/\/[^/]+$/, '') || st.currentRoot.path;
    const target = parent.length < st.currentRoot.path.length ? st.currentRoot.path : parent;
    this.loadDir(target);
    return true;
  }

  openItem(item) {
    if (item.isDir) {
      this.loadDir(item.path);
      return;
    }
    const handler = this.fileHandlers.get(getExt(item.name));
    if (handler) {
      handler(item, {
        files: this.getSortedOpenableFiles(),
        browser: this
      });
    } else {
      window.Native.call('system.openExternal', { path: item.path });
    }
  }

  toggleSelect(path, checked) {
    const next = new Set(this.store.get().selection);
    if (checked) next.add(path);
    else next.delete(path);
    this.store.set({ selection: next });
    this.events.emit('selection:changed', { selection: next });
    this.renderBulkBar();
    this.syncSelectionDom();
  }

  clearSelection() {
    const next = new Set();
    this.store.set({ selection: next });
    this.events.emit('selection:changed', { selection: next });
    this.renderBulkBar();
    this.syncSelectionDom();
  }

  syncSelectionDom() {
    const sel = this.store.get().selection;
    this.rootEl.querySelectorAll('[data-item-path]').forEach((el) => {
      el.classList.toggle('selected', sel.has(el.dataset.itemPath));
    });
  }

  attachInteractions(el, item) {
    let pressTimer = null;
    let startX = 0;
    let startY = 0;
    let moved = false;
    let longPressed = false;

    const clearTimer = () => {
      if (pressTimer) {
        clearTimeout(pressTimer);
        pressTimer = null;
      }
    };

    el.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) {
        clearTimer();
        return;
      }
      const t = e.touches[0];
      startX = t.clientX;
      startY = t.clientY;
      moved = false;
      longPressed = false;

      if (!item.isDir) {
        clearTimer();
        pressTimer = setTimeout(() => {
          pressTimer = null;
          if (!moved) {
            longPressed = true;
            try { navigator.vibrate?.(20); } catch (_) {}
            const isSel = this.store.get().selection.has(item.path);
            this.toggleSelect(item.path, !isSel);
          }
        }, 420);
      }
    }, { passive: true });

    el.addEventListener('touchmove', (e) => {
      if (moved || e.touches.length !== 1) {
        clearTimer();
        return;
      }
      const t = e.touches[0];
      if (Math.hypot(t.clientX - startX, t.clientY - startY) > 10) {
        moved = true;
        clearTimer();
      }
    }, { passive: true });

    el.addEventListener('touchend', clearTimer, { passive: true });
    el.addEventListener('touchcancel', clearTimer, { passive: true });
    el.addEventListener('contextmenu', (e) => e.preventDefault());

    el.addEventListener('click', (e) => {
      if (longPressed) {
        longPressed = false;
        e.preventDefault();
        return;
      }
      const sel = this.store.get().selection;
      if (!item.isDir && sel.size > 0) {
        this.toggleSelect(item.path, !sel.has(item.path));
        return;
      }
      this.openItem(item);
    });
  }

  render() {
    const st = this.store.get();
    const roots = this.config.extra?.roots || [];

    this.rootEl.innerHTML = '';

    const header = document.createElement('header');
    header.className = 'app-header';

    const rootsBar = document.createElement('div');
    rootsBar.className = 'roots-bar';
    roots.forEach((r) => {
      const b = document.createElement('button');
      b.className = 'btn sm' + (st.currentRoot?.id === r.id ? ' active' : '');
      b.textContent = r.title || r.path;
      b.onclick = () => this.openRoot(r);
      rootsBar.appendChild(b);
    });
    const cfgBtn = document.createElement('button');
    cfgBtn.className = 'btn sm';
    cfgBtn.textContent = 'Папки/Конфиг';
    cfgBtn.onclick = () => window.Native.call('config.openEditor');
    rootsBar.appendChild(cfgBtn);
    header.appendChild(rootsBar);

    if (st.currentRoot) {
      const bc = document.createElement('div');
      bc.className = 'breadcrumbs';
      const rel = st.currentPath.slice(st.currentRoot.path.length).replace(/^\/+/, '');
      const parts = rel ? rel.split('/') : [];

      const rootCrumb = document.createElement('span');
      rootCrumb.className = 'crumb';
      rootCrumb.textContent = st.currentRoot.title || st.currentRoot.path;
      rootCrumb.onclick = () => this.loadDir(st.currentRoot.path);
      bc.appendChild(rootCrumb);

      let acc = st.currentRoot.path;
      parts.forEach((part) => {
        const sep = document.createElement('span');
        sep.textContent = '/';
        bc.appendChild(sep);

        acc += '/' + part;
        const targetPath = acc;
        const c = document.createElement('span');
        c.className = 'crumb';
        c.textContent = part;
        c.onclick = () => this.loadDir(targetPath);
        bc.appendChild(c);
      });
      header.appendChild(bc);
    }

    const ctrl = document.createElement('div');
    ctrl.className = 'controls-bar';

    const viewGroup = document.createElement('div');
    viewGroup.className = 'controls-group';
    [
      { id: 'table', label: 'Список', mode: 'table' },
      { id: 'g1', label: '1', mode: 'grid', cols: 1 },
      { id: 'g2', label: '2', mode: 'grid', cols: 2 },
      { id: 'g3', label: '3', mode: 'grid', cols: 3 },
      { id: 'g4', label: '4', mode: 'grid', cols: 4 }
    ].forEach((m) => {
      const active = m.mode === 'table'
        ? st.viewMode === 'table'
        : st.viewMode === 'grid' && st.gridCols === m.cols;
      const b = document.createElement('button');
      b.className = 'btn sm' + (active ? ' active' : '');
      b.textContent = m.label;
      b.onclick = () => {
        this.store.set({ viewMode: m.mode, gridCols: m.cols || st.gridCols });
        this.render();
      };
      viewGroup.appendChild(b);
    });
    ctrl.appendChild(viewGroup);

    const sortGroup = document.createElement('div');
    sortGroup.className = 'controls-group';
    [
      { key: 'name', label: 'Имя' },
      { key: 'size', label: 'Размер' },
      { key: 'mtime', label: 'Дата' }
    ].forEach((s) => {
      const active = st.sortBy === s.key;
      const arrow = active ? (st.sortDir === 'asc' ? ' ↑' : ' ↓') : '';
      const b = document.createElement('button');
      b.className = 'btn sm' + (active ? ' active' : '');
      b.textContent = s.label + arrow;
      b.onclick = () => {
        const nextDir = active ? (st.sortDir === 'asc' ? 'desc' : 'asc') : 'asc';
        this.store.set({ sortBy: s.key, sortDir: nextDir, page: 1 });
        this.recompute();
      };
      sortGroup.appendChild(b);
    });
    ctrl.appendChild(sortGroup);
    header.appendChild(ctrl);

    const slotToolbar = document.createElement('div');
    slotToolbar.className = 'slot-toolbar';
    this.slots.renderInto('browser:toolbar', slotToolbar, { browser: this, state: st });
    if (slotToolbar.childNodes.length > 0) header.appendChild(slotToolbar);

    this.rootEl.appendChild(header);

    const body = document.createElement('main');
    body.className = 'browser-body';

    if (st.loading) {
      body.innerHTML = '<div class="empty-state">Загрузка...</div>';
      this.rootEl.appendChild(body);
      return;
    }

    if (st.error) {
      body.innerHTML = `<div class="empty-state">Ошибка: ${this.esc(st.error)}</div>`;
      this.rootEl.appendChild(body);
      return;
    }

    if (st.visibleItems.length === 0) {
      body.innerHTML = '<div class="empty-state">Нет элементов</div>';
      this.rootEl.appendChild(body);
      return;
    }

    const total = st.visibleItems.length;
    const totalPages = Math.max(1, Math.ceil(total / st.pageSize));
    const start = (st.page - 1) * st.pageSize;
    const pageItems = st.visibleItems.slice(start, start + st.pageSize);

    if (st.viewMode === 'table') {
      body.appendChild(this.renderTable(pageItems, st));
    } else {
      body.appendChild(this.renderGrid(pageItems, st));
    }

    const pager = this.renderPagination(st.page, totalPages, total);
    if (pager) body.appendChild(pager);

    this.rootEl.appendChild(body);

    this.bulkContainer = document.createElement('div');
    this.rootEl.appendChild(this.bulkContainer);
    this.renderBulkBar();
  }

  renderTable(items, st) {
    const table = document.createElement('table');
    table.className = 'file-table';
    table.innerHTML = `
      <thead>
        <tr>
          <th>Имя</th>
          <th class="col-size">Размер</th>
          <th class="col-date">Дата</th>
        </tr>
      </thead>
      <tbody></tbody>
    `;
    const tbody = table.querySelector('tbody');

    items.forEach((item) => {
      const isHiddenDir = item.isDir && item.name.startsWith('.');
      const tr = document.createElement('tr');
      tr.className = 'row-item'
        + (st.selection.has(item.path) ? ' selected' : '')
        + (isHiddenDir ? ' is-hidden-dir' : '');
      tr.dataset.itemPath = item.path;

      const tdName = document.createElement('td');
      const wrap = document.createElement('div');
      wrap.className = 'name-cell';

      const icon = document.createElement('span');
      icon.className = 'row-icon';
      if (item.isDir) {
        icon.innerHTML = folderSvg(isHiddenDir, 18);
      } else {
        icon.textContent = IMAGE_EXTS.has(getExt(item.name)) ? '🖼️' : '📄';
      }

      const info = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'name-text';
      title.textContent = item.name;
      info.appendChild(title);

      if (!item.isDir) {
        const badges = document.createElement('div');
        badges.className = 'item-badges';
        this.slots.renderInto('browser:item-badges', badges, { item, mode: 'table' });
        if (badges.childNodes.length > 0) info.appendChild(badges);
      }
      wrap.append(icon, info);
      tdName.appendChild(wrap);

      const tdSize = document.createElement('td');
      tdSize.className = 'col-size';
      tdSize.textContent = formatSize(item.size, item.isDir);

      const tdDate = document.createElement('td');
      tdDate.className = 'col-date';
      tdDate.textContent = formatDate(item.mtime);

      tr.append(tdName, tdSize, tdDate);
      this.attachInteractions(tr, item);
      tbody.appendChild(tr);
    });

    return table;
  }

  renderGrid(items, st) {
    const grid = document.createElement('div');
    grid.className = `file-grid cols-${st.gridCols}`;

    items.forEach((item) => {
      const isHiddenDir = item.isDir && item.name.startsWith('.');
      const ext = getExt(item.name);
      const isImage = !item.isDir && IMAGE_EXTS.has(ext);

      const tile = document.createElement('div');
      tile.className = 'tile'
        + (st.selection.has(item.path) ? ' selected' : '')
        + (isHiddenDir ? ' is-hidden-dir' : '');
      tile.dataset.itemPath = item.path;

      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'tile-thumb-wrap';

      if (item.isDir) {
        const folderIcon = document.createElement('div');
        folderIcon.innerHTML = folderSvg(isHiddenDir, st.gridCols >= 4 ? 30 : 42);
        thumbWrap.appendChild(folderIcon);
      } else if (isImage) {
        const img = document.createElement('img');
        img.className = 'tile-thumb';
        img.loading = 'lazy';
        img.decoding = 'async';
        const thumbMax = (ext === 'heic' || ext === 'heif') ? 480 : 0;
        img.src = window.Native.mediaUrl(item.path, thumbMax);
        img.alt = item.name;
        thumbWrap.appendChild(img);
      } else {
        const ph = document.createElement('div');
        ph.className = 'tile-file-placeholder';
        const badge = document.createElement('div');
        badge.className = 'tile-file-ext-big';
        badge.textContent = ext || 'FILE';
        ph.appendChild(badge);
        thumbWrap.appendChild(ph);
      }

      const info = document.createElement('div');
      info.className = 'tile-info';

      const nameEl = document.createElement('div');
      nameEl.className = 'tile-name';
      nameEl.textContent = item.name;

      const metaRow = document.createElement('div');
      metaRow.className = 'tile-meta-row';

      const sizeSpan = document.createElement('span');
      sizeSpan.textContent = formatSize(item.size, item.isDir);
      metaRow.appendChild(sizeSpan);

      if (!item.isDir && ext) {
        const extSpan = document.createElement('span');
        extSpan.className = 'tile-ext';
        extSpan.textContent = ext;
        metaRow.appendChild(extSpan);
      }

      info.append(nameEl, metaRow);

      if (!item.isDir) {
        const badges = document.createElement('div');
        badges.className = 'item-badges';
        this.slots.renderInto('browser:item-badges', badges, { item, mode: 'grid', cols: st.gridCols });
        if (badges.childNodes.length > 0) info.appendChild(badges);
      }

      tile.append(thumbWrap, info);
      this.attachInteractions(tile, item);
      grid.appendChild(tile);
    });

    return grid;
  }

  renderPagination(page, totalPages, total) {
    if (totalPages <= 1) return null;

    const bar = document.createElement('div');
    bar.className = 'pagination';

    const prev = document.createElement('button');
    prev.className = 'btn sm';
    prev.textContent = '« Пред';
    prev.disabled = page <= 1;
    prev.onclick = () => {
      this.store.set({ page: page - 1 });
      this.render();
      window.scrollTo(0, 0);
    };

    const info = document.createElement('span');
    info.className = 'page-info';
    info.textContent = `Стр. ${page} / ${totalPages} (всего: ${total})`;

    const next = document.createElement('button');
    next.className = 'btn sm';
    next.textContent = 'След »';
    next.disabled = page >= totalPages;
    next.onclick = () => {
      this.store.set({ page: page + 1 });
      this.render();
      window.scrollTo(0, 0);
    };

    bar.append(prev, info, next);
    return bar;
  }

  renderBulkBar() {
    if (!this.bulkContainer) return;
    this.bulkContainer.innerHTML = '';
    const sel = this.store.get().selection;
    if (sel.size === 0) return;

    const bar = document.createElement('div');
    bar.className = 'bulk-bar';

    const left = document.createElement('div');
    left.textContent = `Выбрано: ${sel.size}`;

    const right = document.createElement('div');
    right.className = 'controls-group';
    this.slots.renderInto('browser:bulk-actions', right, {
      paths: Array.from(sel),
      browser: this
    });

    const clearBtn = document.createElement('button');
    clearBtn.className = 'btn sm';
    clearBtn.textContent = 'Снять';
    clearBtn.onclick = () => this.clearSelection();
    right.appendChild(clearBtn);

    bar.append(left, right);
    this.bulkContainer.appendChild(bar);
  }

  esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }
}
