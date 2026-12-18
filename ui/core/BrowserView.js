import { formatSize, formatDate, naturalCompare, getExt } from './Formatters.js';

export class BrowserView {
  constructor({ rootEl, config, store, events, slots }) {
    this.rootEl = rootEl;
    this.config = config;
    this.store = store;
    this.events = events;
    this.slots = slots;

    this.fileHandlers = new Map(); // ext -> fn(file, context)
    this.filters = [];             // fn(item, state) => boolean
    this.enrichers = [];           // async fn(items)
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
      const items = res.items.filter((item) => {
        if (item.name.startsWith('.')) return false;
        if (item.isDir) return true;
        return this.fileHandlers.has(getExt(item.name));
      });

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
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1; // папки всегда сверху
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
    return this.store.get().visibleItems.filter((i) => !i.isDir);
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
      const p = el.dataset.itemPath;
      const checked = sel.has(p);
      el.classList.toggle('selected', checked);
      const cb = el.querySelector('input[type="checkbox"]');
      if (cb) cb.checked = checked;
    });
  }

  render() {
    const st = this.store.get();
    const roots = this.config.extra?.roots || [];

    this.rootEl.innerHTML = '';

    // Header
    const header = document.createElement('header');
    header.className = 'app-header';

    // 1. Roots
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

    // 2. Breadcrumbs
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

    // 3. View & Sort Controls
    const ctrl = document.createElement('div');
    ctrl.className = 'controls-bar';

    const viewGroup = document.createElement('div');
    viewGroup.className = 'controls-group';
    const modes = [
      { id: 'table', label: 'Список', mode: 'table' },
      { id: 'g1', label: '1', mode: 'grid', cols: 1 },
      { id: 'g2', label: '2', mode: 'grid', cols: 2 },
      { id: 'g3', label: '3', mode: 'grid', cols: 3 },
      { id: 'g4', label: '4', mode: 'grid', cols: 4 }
    ];
    modes.forEach((m) => {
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

    // 4. Slot: browser:toolbar
    const slotToolbar = document.createElement('div');
    slotToolbar.className = 'slot-toolbar';
    this.slots.renderInto('browser:toolbar', slotToolbar, { browser: this, state: st });
    if (slotToolbar.childNodes.length > 0) header.appendChild(slotToolbar);

    this.rootEl.appendChild(header);

    // Body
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

    body.appendChild(this.renderPagination(st.page, totalPages, total));
    this.rootEl.appendChild(body);

    // Bulk bar container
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
          <th class="col-check"></th>
          <th>Имя</th>
          <th class="col-size">Размер</th>
          <th class="col-date">Дата</th>
        </tr>
      </thead>
      <tbody></tbody>
    `;
    const tbody = table.querySelector('tbody');

    items.forEach((item) => {
      const tr = document.createElement('tr');
      tr.className = 'row-item' + (st.selection.has(item.path) ? ' selected' : '');
      tr.dataset.itemPath = item.path;

      const tdCheck = document.createElement('td');
      tdCheck.className = 'col-check';
      if (!item.isDir) {
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = st.selection.has(item.path);
        cb.onclick = (e) => e.stopPropagation();
        cb.onchange = (e) => this.toggleSelect(item.path, e.target.checked);
        tdCheck.appendChild(cb);
      }

      const tdName = document.createElement('td');
      const wrap = document.createElement('div');
      wrap.className = 'name-cell';
      const icon = document.createElement('span');
      icon.textContent = item.isDir ? '📁' : '🖼️';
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

      tr.append(tdCheck, tdName, tdSize, tdDate);
      tr.onclick = () => this.openItem(item);
      tbody.appendChild(tr);
    });

    return table;
  }

  renderGrid(items, st) {
    const grid = document.createElement('div');
    grid.className = `file-grid cols-${st.gridCols}`;

    items.forEach((item) => {
      const tile = document.createElement('div');
      tile.className = 'tile' + (st.selection.has(item.path) ? ' selected' : '');
      tile.dataset.itemPath = item.path;

      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'tile-thumb-wrap';

      if (!item.isDir) {
        const checkWrap = document.createElement('label');
        checkWrap.className = 'tile-check-wrap';
        checkWrap.onclick = (e) => e.stopPropagation();
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = st.selection.has(item.path);
        cb.onchange = (e) => this.toggleSelect(item.path, e.target.checked);
        checkWrap.appendChild(cb);
        thumbWrap.appendChild(checkWrap);

        const img = document.createElement('img');
        img.className = 'tile-thumb';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.src = window.Native.mediaUrl(item.path);
        img.alt = item.name;
        thumbWrap.appendChild(img);
      } else {
        const folderIcon = document.createElement('div');
        folderIcon.className = 'tile-folder-icon';
        folderIcon.textContent = '📁';
        thumbWrap.appendChild(folderIcon);
      }

      const info = document.createElement('div');
      info.className = 'tile-info';
      const nameEl = document.createElement('div');
      nameEl.className = 'tile-name';
      nameEl.textContent = item.name;
      const metaEl = document.createElement('div');
      metaEl.className = 'tile-meta';
      metaEl.textContent = formatSize(item.size, item.isDir);
      info.append(nameEl, metaEl);

      if (!item.isDir) {
        const badges = document.createElement('div');
        badges.className = 'item-badges';
        this.slots.renderInto('browser:item-badges', badges, { item, mode: 'grid', cols: st.gridCols });
        if (badges.childNodes.length > 0) info.appendChild(badges);
      }

      tile.append(thumbWrap, info);
      tile.onclick = () => this.openItem(item);
      grid.appendChild(tile);
    });

    return grid;
  }

  renderPagination(page, totalPages, total) {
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
