const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'svg', 'avif', 'bmp', 'heic', 'heif']);

const VIEW_CYCLE = [
  { mode: 'table', cols: 3 },
  { mode: 'grid', cols: 1 },
  { mode: 'grid', cols: 2 },
  { mode: 'grid', cols: 3 },
  { mode: 'grid', cols: 4 }
];

function folderSvg(isHidden, size = 20) {
  const color = isHidden ? '#6e7681' : '#eab308';
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${color}" style="display:block;flex-shrink:0"><path d="M10 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>`;
}

function homeSvg() {
  return `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" style="display:block"><path d="M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8z"/></svg>`;
}

function viewModeSvg(mode, cols) {
  if (mode === 'table') {
    return `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" style="display:block"><path d="M3 5h18v3H3V5zm0 5.5h18v3H3v-3zM3 16h18v3H3v-3z"/></svg>`;
  }
  if (cols === 1) {
    return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="display:block"><rect x="4" y="4" width="16" height="16" rx="2"/></svg>`;
  }
  if (cols === 2) {
    return `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" style="display:block"><rect x="3" y="4" width="8" height="16" rx="1.5"/><rect x="13" y="4" width="8" height="16" rx="1.5"/></svg>`;
  }
  if (cols === 3) {
    return `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" style="display:block"><rect x="2" y="4" width="5.5" height="7" rx="1"/><rect x="9.25" y="4" width="5.5" height="7" rx="1"/><rect x="16.5" y="4" width="5.5" height="7" rx="1"/><rect x="2" y="13" width="5.5" height="7" rx="1"/><rect x="9.25" y="13" width="5.5" height="7" rx="1"/><rect x="16.5" y="13" width="5.5" height="7" rx="1"/></svg>`;
  }
  return `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" style="display:block"><rect x="2" y="5" width="4" height="6" rx="0.8"/><rect x="7.3" y="5" width="4" height="6" rx="0.8"/><rect x="12.6" y="5" width="4" height="6" rx="0.8"/><rect x="18" y="5" width="4" height="6" rx="0.8"/><rect x="2" y="13" width="4" height="6" rx="0.8"/><rect x="7.3" y="13" width="4" height="6" rx="0.8"/><rect x="12.6" y="13" width="4" height="6" rx="0.8"/><rect x="18" y="13" width="4" height="6" rx="0.8"/></svg>`;
}

function starSvg(filled, size = 15) {
  if (filled) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="#f59e0b" stroke="#f59e0b" stroke-width="2" style="display:block;flex-shrink:0"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`;
  }
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" style="display:block;flex-shrink:0"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`;
}

function infoSvg() {
  return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><circle cx="12" cy="8" r="1.2" fill="currentColor" stroke="none"/></svg>`;
}

export class BrowserView {
  constructor({ rootEl, store, events, slots, format, getAllowedDirs, getFavoriteDirs, isFavoriteDir, toggleFavoriteDir, confirmFn, onFolderDeleted }) {
    this.rootEl = rootEl;
    this.store = store;
    this.events = events;
    this.slots = slots;
    this.format = format;
    this.getAllowedDirs = getAllowedDirs;
    this.getFavoriteDirs = getFavoriteDirs || (() => []);
    this.isFavoriteDir = isFavoriteDir || (() => false);
    this.toggleFavoriteDir = toggleFavoriteDir || (async () => false);
    this.confirmFn = confirmFn;
    this.onFolderDeleted = onFolderDeleted;

    this.fileHandlers = new Map();
    this.filters = [];
    this.enrichers = [];
    this.closeInfoModal = null;
    this.renderedFilePaths = [];
    this.dragRaf = null;
    this.extSelectActive = false;
    this._lastRenderedPath = null;
    this.navState = new Map();
    this._filterActive = false;
    this.listFilterState = null;
    this.closeListFilterModal = null;

    this.events.on('system:back', (ctx) => {
      if (!ctx.handled && this.closeListFilterModal) { this.closeListFilterModal(); ctx.handled = true; return; }
      if (!ctx.handled && this.listFilterState) { this.clearListFilter(); ctx.handled = true; return; }
      if (!ctx.handled && this.closeInfoModal) {
        this.closeInfoModal();
        ctx.handled = true;
        return;
      }
      if (!ctx.handled && this.store.get().selection.size > 0) {
        this.clearSelection();
        ctx.handled = true;
      }
    }, 60);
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

  saveNavState(explicitKey = null) {
    const st = this.store.get();
    const key = explicitKey !== null ? explicitKey : (st.currentRoot ? st.currentPath : '__ROOT__');
    if (!key) return;
    this.navState.set(key, {
      scrollY: window.scrollY || 0,
      page: st.page || 1
    });
  }

  captureScrollAnchor() {
    if (!this.rootEl) return null;
    const header = this.rootEl.querySelector('.app-header');
    const minTop = header ? header.getBoundingClientRect().bottom : 0;
    const items = this.rootEl.querySelectorAll('[data-item-path]');
    for (const el of items) {
      const r = el.getBoundingClientRect();
      if (r.bottom > minTop + 4) {
        return { path: el.dataset.itemPath, offset: r.top - minTop };
      }
    }
    return null;
  }

  restoreScrollAnchor(anchor) {
    if (!anchor || !this.rootEl) return false;
    const header = this.rootEl.querySelector('.app-header');
    const minTop = header ? header.getBoundingClientRect().bottom : 0;
    const items = this.rootEl.querySelectorAll('[data-item-path]');
    for (const el of items) {
      if (el.dataset.itemPath === anchor.path) {
        const r = el.getBoundingClientRect();
        window.scrollBy(0, r.top - minTop - anchor.offset);
        return true;
      }
    }
    return false;
  }

  openRootList(opts = {}) {
    this.extSelectActive = false;
    this._filterActive = false;
    if (!opts.restoreScroll) {
      this.navState.delete('__ROOT__');
    }
    const saved = opts.restoreScroll ? this.navState.get('__ROOT__') : null;
    this.store.set({
      currentRoot: null,
      currentPath: '',
      rawItems: [],
      visibleItems: [],
      page: 1,
      selection: new Set(),
      loading: false,
      error: null
    });
    this.render({
      resetScroll: !saved || !(saved.scrollY > 0),
      scrollY: saved?.scrollY || 0
    });
  }

  async openFavoriteDir(favPath) {
    this.saveNavState('__ROOT__');
    const cleanFav = String(favPath || '').replace(/\/+$/, '');
    this.navState.delete(cleanFav);
    const dirs = this.getAllowedDirs();
    const parentRoot = dirs
      .map((d) => String(d).replace(/\/+$/, ''))
      .find((d) => cleanFav === d || cleanFav.startsWith(d + '/'));

    if (parentRoot) {
      const title = parentRoot.split('/').pop() || parentRoot;
      this.store.set({ currentRoot: { path: parentRoot, title } });
      await this.loadDir(cleanFav, { reset: true });
    } else {
      await this.openRoot(cleanFav);
    }
  }

  async openRoot(path) {
    this.saveNavState('__ROOT__');
    const cleanPath = String(path || '').replace(/\/+$/, '');
    this.navState.delete(cleanPath);
    const title = cleanPath.split('/').pop() || cleanPath;
    const rootObj = { path: cleanPath, title };
    this.store.set({
      currentRoot: rootObj,
      currentPath: cleanPath,
      page: 1,
      selection: new Set()
    });
    await this.loadDir(cleanPath, { reset: true });
  }

  async loadDir(dirPath, opts = {}) {
    const st = this.store.get();
    const isSameDir = !opts.reset && !opts.restoreScroll && st.currentPath === dirPath && st.rawItems.length > 0;
    if (this.listFilterState && isSameDir) { await this.executeListFilter(this.listFilterState.params); return; }
    if (!isSameDir) this.listFilterState = null;
    const savedNav = opts.restoreScroll ? this.navState.get(dirPath) : null;
    const savedPage = isSameDir ? st.page : (savedNav?.page || 1);
    const savedScrollY = isSameDir ? window.scrollY : (savedNav?.scrollY || 0);

    if (!isSameDir) {
      this.extSelectActive = false;
      this._filterActive = false;
      this.store.set({ currentPath: dirPath, loading: true, error: null, page: 1, selection: new Set() });
      this.render({ resetScroll: true });
    } else {
      this.store.set({ error: null });
    }

    try {
      const res = await window.Native.call('fs.listDir', { path: dirPath });
      const items = res.items.filter((item) => item.name !== '.' && item.name !== '..');

      for (const enrich of this.enrichers) {
        await enrich(items);
      }

      this.store.set({ rawItems: items, loading: false, page: savedPage });
      this.recompute({
        resetScroll: !isSameDir && savedScrollY <= 0,
        scrollY: savedScrollY
      });
    } catch (err) {
      this.store.set({ rawItems: [], visibleItems: [], loading: false, error: err.message });
      this.render({ resetScroll: true });
    }
  }

  recompute(opts = {}) {
    const st = this.store.get();
    if (!st.currentRoot) {
      this.render({ resetScroll: true });
      return;
    }
    const { naturalCompare, getExt } = this.format;
    let list = st.rawItems.filter((item) => this.filters.every((fn) => fn(item, st)));

    let renderOpts = { ...opts };
    let targetPage = st.page;
    const isFiltered = st.rawItems.length > 0 && list.length < st.rawItems.length;

    if (!opts.resetScroll && opts.scrollY == null) {
      if (isFiltered && !this._filterActive) {
        this._filterActive = true;
        this.saveNavState();
        targetPage = 1;
        renderOpts = { resetScroll: true };
      } else if (!isFiltered && this._filterActive) {
        this._filterActive = false;
        const saved = this.navState.get(st.currentPath);
        if (saved) {
          targetPage = saved.page || 1;
          renderOpts = { resetScroll: !(saved.scrollY > 0), scrollY: saved.scrollY || 0 };
        }
      }
    } else if (!isFiltered) {
      this._filterActive = false;
    } else {
      this._filterActive = true;
    }

    const dirSign = st.sortDir === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      let cmp = 0;
      if (st.sortBy === 'name') cmp = naturalCompare(a.name, b.name);
      else if (st.sortBy === 'size') cmp = (a.size - b.size) || naturalCompare(a.name, b.name);
      else if (st.sortBy === 'mtime') cmp = (a.mtime - b.mtime) || naturalCompare(a.name, b.name);
      else if (st.sortBy === 'ext') cmp = naturalCompare(getExt(a.name), getExt(b.name)) || naturalCompare(a.name, b.name);
      return cmp * dirSign;
    });

    const totalPages = Math.max(1, Math.ceil(list.length / st.pageSize));
    const page = Math.min(Math.max(1, targetPage), totalPages);
    this.store.set({ visibleItems: list, page });
    this.render(renderOpts);
  }

  cycleViewMode() {
    const anchor = this.captureScrollAnchor();
    const st = this.store.get();
    let idx = VIEW_CYCLE.findIndex((v) =>
      v.mode === 'table' ? st.viewMode === 'table' : (st.viewMode === 'grid' && v.cols === st.gridCols)
    );
    const next = VIEW_CYCLE[(idx + 1) % VIEW_CYCLE.length];
    this.store.set({ viewMode: next.mode, gridCols: next.cols });
    this.render({ anchor });
  }

  getSortedOpenableFiles() {
    const { getExt } = this.format;
    return this.store.get().visibleItems.filter((i) => !i.isDir && this.fileHandlers.has(getExt(i.name)));
  }

  navigateUp() {
    const st = this.store.get();
    if (!st.currentRoot) return false;
    this.navState.delete(st.currentPath);
    if (st.currentPath === st.currentRoot.path) {
      this.openRootList({ restoreScroll: true });
      return true;
    }
    const parent = st.currentPath.replace(/\/[^/]+$/, '') || st.currentRoot.path;
    const target = parent.length < st.currentRoot.path.length ? st.currentRoot.path : parent;
    this.loadDir(target, { restoreScroll: true });
    return true;
  }

  openItem(item) {
    if (item.isDir) {
      this.saveNavState();
      this.navState.delete(item.path);
      this.loadDir(item.path, { reset: true });
      return;
    }
    const handler = this.fileHandlers.get(this.format.getExt(item.name));
    if (handler) {
      handler(item, {
        files: this.getSortedOpenableFiles(),
        browser: this
      });
    } else {
      window.Native.call('system.openExternal', { path: item.path });
    }
  }

  selectAllFiles() {
    this.extSelectActive = false;
    const next = new Set(this.store.get().visibleItems.filter((i) => !i.isDir).map((i) => i.path));
    this.store.set({ selection: next });
    this.events.emit('selection:changed', { selection: next });
    this.renderBulkBar();
    this.syncSelectionDom();
  }

  selectSameExtFiles() {
    this.extSelectActive = true;
    const st = this.store.get();
    const { getExt } = this.format;
    const exts = new Set();
    for (const p of st.selection) {
      exts.add(getExt(p.split('/').pop() || p));
    }
    const next = new Set(
      st.visibleItems
        .filter((i) => !i.isDir && exts.has(getExt(i.name)))
        .map((i) => i.path)
    );
    this.store.set({ selection: next });
    this.events.emit('selection:changed', { selection: next });
    this.renderBulkBar();
    this.syncSelectionDom();
  }

  toggleSelect(path, checked) {
    this.extSelectActive = false;
    const next = new Set(this.store.get().selection);
    if (checked) next.add(path);
    else next.delete(path);
    this.store.set({ selection: next });
    this.events.emit('selection:changed', { selection: next });
    this.renderBulkBar();
    this.syncSelectionDom();
  }

  clearSelection() {
    this.extSelectActive = false;
    const next = new Set();
    this.store.set({ selection: next });
    this.events.emit('selection:changed', { selection: next });
    this.renderBulkBar();
    this.syncSelectionDom();
  }

  syncSelectionDom() {
    const sel = this.store.get().selection;
    this.rootEl?.querySelectorAll('[data-item-path]').forEach((el) => {
      el.classList.toggle('selected', sel.has(el.dataset.itemPath));
    });
  }

  attachContainerInteractions(containerEl, items) {
    const itemsByPath = new Map(items.map((i) => [i.path, i]));

    let pressTimer = null;
    let startX = 0;
    let startY = 0;
    let lastX = 0;
    let lastY = 0;
    let moved = false;

    let dragSelecting = false;
    let anchorIdx = -1;
    let lastHitIdx = -1;
    let baseSelection = null;
    let dragActionSelect = true;
    let suppressNextClick = false;

    const clearTimer = () => {
      if (pressTimer) {
        clearTimeout(pressTimer);
        pressTimer = null;
      }
    };

    const stopAutoScroll = () => {
      if (this.dragRaf) {
        cancelAnimationFrame(this.dragRaf);
        this.dragRaf = null;
      }
    };

    const applyRange = (curIdx) => {
      if (curIdx < 0 || anchorIdx < 0 || curIdx === lastHitIdx) return;
      lastHitIdx = curIdx;
      const lo = Math.min(anchorIdx, curIdx);
      const hi = Math.max(anchorIdx, curIdx);
      const next = new Set(baseSelection);
      for (let i = lo; i <= hi; i++) {
        const p = this.renderedFilePaths[i];
        if (!p) continue;
        if (dragActionSelect) next.add(p);
        else next.delete(p);
      }
      this.store.set({ selection: next });
      this.syncSelectionDom();
      this.renderBulkBar();
    };

    const hitTestAndApply = () => {
      const el = document.elementFromPoint(lastX, lastY);
      const target = el?.closest?.('[data-file-idx]');
      if (target) {
        applyRange(Number(target.dataset.fileIdx));
      }
    };

    const autoScrollStep = () => {
      if (!dragSelecting) return;
      const topZone = 90;
      const bottomZone = window.innerHeight - 95;
      let delta = 0;
      if (lastY < topZone) {
        delta = -Math.max(4, Math.round((topZone - lastY) / 4));
      } else if (lastY > bottomZone) {
        delta = Math.max(4, Math.round((lastY - bottomZone) / 4));
      }
      if (delta !== 0) {
        window.scrollBy(0, delta);
        hitTestAndApply();
      }
      this.dragRaf = requestAnimationFrame(autoScrollStep);
    };

    containerEl.addEventListener('touchstart', (e) => {
      clearTimer();
      stopAutoScroll();
      if (e.touches.length !== 1) return;

      const t = e.touches[0];
      startX = lastX = t.clientX;
      startY = lastY = t.clientY;
      moved = false;
      dragSelecting = false;
      suppressNextClick = false;

      const row = e.target.closest('[data-file-idx]');
      if (!row) return;

      const idx = Number(row.dataset.fileIdx);
      const path = row.dataset.itemPath;

      pressTimer = setTimeout(() => {
        pressTimer = null;
        if (moved) return;
        this.extSelectActive = false;
        dragSelecting = true;
        suppressNextClick = true;
        anchorIdx = idx;
        lastHitIdx = -1;
        baseSelection = new Set(this.store.get().selection);
        dragActionSelect = !baseSelection.has(path);

        if (this.bulkContainer) this.bulkContainer.style.pointerEvents = 'none';
        try { navigator.vibrate?.(25); } catch (_) {}

        applyRange(idx);
        this.dragRaf = requestAnimationFrame(autoScrollStep);
      }, 400);
    }, { passive: true });

    containerEl.addEventListener('touchmove', (e) => {
      if (e.touches.length !== 1) {
        clearTimer();
        return;
      }
      const t = e.touches[0];
      lastX = t.clientX;
      lastY = t.clientY;

      if (!dragSelecting) {
        if (!moved && Math.hypot(lastX - startX, lastY - startY) > 10) {
          moved = true;
          clearTimer();
        }
        return;
      }

      if (e.cancelable) e.preventDefault();
      hitTestAndApply();
    }, { passive: false });

    const finishTouch = () => {
      clearTimer();
      stopAutoScroll();
      if (this.bulkContainer) this.bulkContainer.style.pointerEvents = '';
      if (dragSelecting) {
        dragSelecting = false;
        this.events.emit('selection:changed', { selection: this.store.get().selection });
        setTimeout(() => { suppressNextClick = false; }, 120);
      }
    };

    containerEl.addEventListener('touchend', finishTouch, { passive: true });
    containerEl.addEventListener('touchcancel', finishTouch, { passive: true });
    containerEl.addEventListener('contextmenu', (e) => e.preventDefault());

    containerEl.addEventListener('click', (e) => {
      if (suppressNextClick) {
        suppressNextClick = false;
        e.preventDefault();
        return;
      }
      const row = e.target.closest('[data-item-path]');
      if (!row) return;
      const item = itemsByPath.get(row.dataset.itemPath);
      if (!item) return;

      const sel = this.store.get().selection;
      if (!item.isDir && sel.size > 0) {
        this.toggleSelect(item.path, !sel.has(item.path));
        return;
      }
      this.openItem(item);
    });
  }

  async deleteCurrentEmptyFolder() {
    const st = this.store.get();
    if (!st.currentPath || !st.currentRoot) return;
    const ok = await this.confirmFn({
      title: 'Удалить пустую папку?',
      text: st.currentPath,
      okText: 'Удалить',
      danger: true
    });
    if (!ok) return;
    try {
      const check = await window.Native.call('fs.listDir', { path: st.currentPath });
      const real = (check.items || []).filter((i) => i.name !== '.' && i.name !== '..');
      if (real.length > 0) {
        await window.Native.call('system.toast', { text: 'Папка не пуста!' });
        await this.loadDir(st.currentPath);
        return;
      }
      await window.Native.call('fs.delete', { path: st.currentPath, recursive: false });
      await this.onFolderDeleted?.(st.currentPath);
      await window.Native.call('system.toast', { text: 'Папка удалена' });
      this.navigateUp();
    } catch (err) {
      await window.Native.call('system.toast', { text: 'Ошибка удаления: ' + err.message });
    }
  }

  openFolderInfoModal() {
    this.closeInfoModal?.();
    const { formatSize, getExt } = this.format;
    const st = this.store.get();
    const items = st.rawItems || [];
    const dirs = items.filter((i) => i.isDir);
    const hiddenDirs = dirs.filter((i) => i.name.startsWith('.'));
    const files = items.filter((i) => !i.isDir);
    const totalBytes = files.reduce((s, f) => s + (f.size || 0), 0);

    const extMap = new Map();
    files.forEach((f) => {
      const e = getExt(f.name) || 'без расш.';
      extMap.set(e, (extMap.get(e) || 0) + 1);
    });
    const topExts = Array.from(extMap.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([ext, cnt]) => `${ext}: ${cnt}`)
      .join(', ') || '—';

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const card = document.createElement('div');
    card.className = 'modal-card';
    card.innerHTML = `
      <div class="modal-header">
        <span>Информация о папке</span>
        <button class="btn sm" id="fi-close">✕</button>
      </div>
      <div class="modal-body">
        <table class="meta-table">
          <tr><td>Путь</td><td>${this.esc(st.currentPath)}</td></tr>
          <tr><td>Папок</td><td>${dirs.length} (скрытых: ${hiddenDirs.length})</td></tr>
          <tr><td>Файлов</td><td>${files.length}</td></tr>
          <tr><td>Размер файлов</td><td>${formatSize(totalBytes)} (${totalBytes} Б)</td></tr>
          <tr><td>Типы файлов</td><td>${this.esc(topExts)}</td></tr>
          <tr id="fi-rec-row" style="display:none"><td>С подпапками</td><td id="fi-rec-val">...</td></tr>
        </table>
        <div class="controls-group" style="margin-top:4px;justify-content:space-between">
          <button class="btn sm" id="fi-walk">Посчитать с подпапками</button>
          <button class="btn sm" id="fi-fav"></button>
        </div>
        <div class="controls-group" id="fi-slot-actions" style="display:none;margin-top:2px"></div>
      </div>
    `;
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    const close = () => {
      backdrop.remove();
      this.closeInfoModal = null;
    };
    this.closeInfoModal = close;

    const slotEl = card.querySelector('#fi-slot-actions');
    if (slotEl) {
      this.slots.renderInto('browser:folder-info-actions', slotEl, {
        path: st.currentPath,
        items: st.rawItems,
        close,
        browser: this
      });
      if (slotEl.childNodes.length > 0) slotEl.style.display = 'flex';
    }

    const favBtn = card.querySelector('#fi-fav');
    const syncFavBtn = (isFav) => {
      favBtn.className = 'btn sm' + (isFav ? ' active' : '');
      favBtn.innerHTML = `${starSvg(isFav, 14)} <span>${isFav ? 'В избранном' : 'В избранное'}</span>`;
    };
    syncFavBtn(this.isFavoriteDir(st.currentPath));
    favBtn.onclick = async () => {
      const nowFav = await this.toggleFavoriteDir(st.currentPath);
      syncFavBtn(nowFav);
      await window.Native.call('system.toast', { text: nowFav ? 'Папка добавлена в избранное' : 'Убрано из избранного' });
    };

    card.querySelector('#fi-close').onclick = close;
    backdrop.onclick = (e) => { if (e.target === backdrop) close(); };

    card.querySelector('#fi-walk').onclick = async () => {
      const btn = card.querySelector('#fi-walk');
      const row = card.querySelector('#fi-rec-row');
      const val = card.querySelector('#fi-rec-val');
      btn.disabled = true;
      btn.textContent = 'Подсчёт...';
      row.style.display = '';
      try {
        const res = await window.Native.call('fs.walk', {
          path: st.currentPath,
          includeHidden: true,
          includeDirs: true,
          maxItems: 50000
        });
        const all = res.items || [];
        const rDirs = all.filter((i) => i.isDir).length;
        const rFiles = all.filter((i) => !i.isDir);
        const rSize = rFiles.reduce((s, f) => s + (f.size || 0), 0);
        val.textContent = `${rFiles.length} файлов, ${rDirs} папок, ${formatSize(rSize)}${res.truncated ? ' (лимит)' : ''}`;
      } catch (err) {
        val.textContent = 'Ошибка: ' + err.message;
      } finally {
        btn.style.display = 'none';
      }
    };
  }

  renderRootListPage(dirs) {
    const header = document.createElement('header');
    header.className = 'app-header';
    header.innerHTML = `<div class="breadcrumbs" style="padding-top:4px;padding-bottom:4px">
      <span class="crumb current">${homeSvg()}<span>Папки хранилища</span></span>
    </div>`;
    this.rootEl.appendChild(header);

    const body = document.createElement('main');
    body.className = 'browser-body';
    if (this.listFilterState) { this.renderListFilterBody(body, st); this.rootEl.appendChild(body); return; }

    const favs = this.getFavoriteDirs();
    if (favs.length > 0) {
      const favTitle = document.createElement('div');
      favTitle.className = 'root-section-title';
      favTitle.textContent = 'Избранное';
      body.appendChild(favTitle);

      favs.forEach((favPath) => {
        const clean = String(favPath).replace(/\/+$/, '');
        const name = clean.split('/').pop() || clean;
        const row = document.createElement('div');
        row.className = 'root-list-item';
        row.innerHTML = `
          ${starSvg(true, 22)}
          <div style="min-width:0;flex:1">
            <div class="root-list-title">${this.esc(name)}</div>
            <div class="root-list-path">${this.esc(clean)}</div>
          </div>
          <button class="btn sm icon-btn" title="Убрать из избранного">✕</button>
        `;
        row.querySelector('button').onclick = async (e) => {
          e.stopPropagation();
          await this.toggleFavoriteDir(clean);
          this.render();
        };
        row.onclick = () => this.openFavoriteDir(clean);
        body.appendChild(row);
      });
    }

    if (favs.length > 0 && dirs.length > 0) {
      const rootTitle = document.createElement('div');
      rootTitle.className = 'root-section-title';
      rootTitle.textContent = 'Корневые папки';
      body.appendChild(rootTitle);
    }

    if (!dirs.length && !favs.length) {
      body.innerHTML = '<div class="empty-state">Нет папок в настройках Галереи (<code>allowed_sdcard_dirs</code>)</div>';
      this.rootEl.appendChild(body);
      return;
    }

    dirs.forEach((dirPath) => {
      const clean = String(dirPath).replace(/\/+$/, '');
      const name = clean.split('/').pop() || clean;
      const row = document.createElement('div');
      row.className = 'root-list-item';
      row.innerHTML = `
        ${folderSvg(name.startsWith('.'), 26)}
        <div style="min-width:0;flex:1">
          <div class="root-list-title">${this.esc(name)}</div>
          <div class="root-list-path">${this.esc(clean)}</div>
        </div>
      `;
      row.onclick = () => this.openRoot(clean);
      body.appendChild(row);
    });

    this.rootEl.appendChild(body);
  }

  render(opts = {}) {
    if (!this.rootEl) return;
    const st = this.store.get();
    const dirs = this.getAllowedDirs();
    const samePath = this._lastRenderedPath === st.currentPath;
    const hasExplicitScroll = opts.scrollY != null;
    const shouldResetScroll = Boolean(opts.resetScroll) || st.loading || (!samePath && !hasExplicitScroll);
    const savedY = hasExplicitScroll ? opts.scrollY : (shouldResetScroll ? 0 : window.scrollY);
    this._lastRenderedPath = st.currentPath;

    const applyScroll = (y) => {
      const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      window.scrollTo(0, Math.min(y, maxY));
    };

    this.rootEl.innerHTML = '';
    this.renderedFilePaths = [];

    if (!st.currentRoot) {
      this.renderRootListPage(dirs);
      if (shouldResetScroll) {
        window.scrollTo(0, 0);
      } else if (savedY > 0) {
        applyScroll(savedY);
        requestAnimationFrame(() => applyScroll(savedY));
      }
      return;
    }

    const header = document.createElement('header');
    header.className = 'app-header';

    const bc = document.createElement('div');
    bc.className = 'breadcrumbs';

    const homeCrumb = document.createElement('span');
    homeCrumb.className = 'crumb';
    homeCrumb.title = 'К списку папок';
    homeCrumb.innerHTML = homeSvg();
    homeCrumb.onclick = () => this.openRootList();
    bc.appendChild(homeCrumb);

    const sep0 = document.createElement('span');
    sep0.className = 'crumb-sep';
    sep0.textContent = '›';
    bc.appendChild(sep0);

    const rel = st.currentPath.slice(st.currentRoot.path.length).replace(/^\/+/, '');
    const parts = rel ? rel.split('/') : [];

    const rootCrumb = document.createElement('span');
    rootCrumb.className = 'crumb' + (parts.length === 0 ? ' current' : '');
    rootCrumb.innerHTML = `${folderSvg(false, 13)}<span>${this.esc(st.currentRoot.title)}</span>`;
    rootCrumb.onclick = () => {
      if (st.currentPath !== st.currentRoot.path) {
        this.loadDir(st.currentRoot.path, { restoreScroll: true });
      }
    };
    bc.appendChild(rootCrumb);

    let acc = st.currentRoot.path;
    parts.forEach((part, idx) => {
      const sep = document.createElement('span');
      sep.className = 'crumb-sep';
      sep.textContent = '›';
      bc.appendChild(sep);

      acc += '/' + part;
      const targetPath = acc;
      const c = document.createElement('span');
      c.className = 'crumb' + (idx === parts.length - 1 ? ' current' : '');
      c.textContent = part;
      c.onclick = () => {
        if (targetPath !== st.currentPath) {
          this.loadDir(targetPath, { restoreScroll: true });
        }
      };
      bc.appendChild(c);
    });

    if (this.listFilterState) {
      const lfP = this.listFilterState.params;
      const lfLabel = lfP.allFolders ? (lfP.folderMask ? `*${lfP.folderMask}*` : '*все папки*') : '*подпапки*';
      bc.querySelectorAll('.crumb.current').forEach(el => el.classList.remove('current'));
      const lSep = document.createElement('span'); lSep.className = 'crumb-sep'; lSep.textContent = '›';
      const lCr = document.createElement('span'); lCr.className = 'crumb current'; lCr.textContent = lfLabel; lCr.onclick = () => this.openListFilterModal();
      if (lfP.allFolders) { while (bc.childNodes.length > 2) bc.removeChild(bc.lastChild); }
      else { bc.appendChild(lSep); }
      bc.appendChild(lCr);
    }
    const infoBtn = document.createElement('button');
    infoBtn.className = 'btn sm icon-btn crumb-info-btn';
    infoBtn.title = 'Информация о папке';
    infoBtn.innerHTML = infoSvg();
    infoBtn.onclick = () => this.openFolderInfoModal();
    if (!this.listFilterState) bc.appendChild(infoBtn);

    header.appendChild(bc);

    const ctrl = document.createElement('div');
    ctrl.className = 'controls-bar';

    const sortGroup = document.createElement('div');
    sortGroup.className = 'controls-group';
    [
      { key: 'name', label: 'Имя' },
      { key: 'size', label: 'Размер' },
      { key: 'mtime', label: 'Дата' },
      { key: 'ext', label: 'Тип' }
    ].forEach((s) => {
      const active = st.sortBy === s.key;
      const arrow = active ? (st.sortDir === 'asc' ? ' ↑' : ' ↓') : '';
      const b = document.createElement('button');
      b.className = 'btn sm' + (active ? ' active' : '');
      b.textContent = s.label + arrow;
      b.onclick = () => {
        const nextDir = active ? (st.sortDir === 'asc' ? 'desc' : 'asc') : (s.key === 'mtime' ? 'desc' : 'asc');
        this.store.set({ sortBy: s.key, sortDir: nextDir, page: 1 });
        this.recompute({ resetScroll: true });
      };
      sortGroup.appendChild(b);
    });

    const rightControls = document.createElement('div');
    rightControls.className = 'controls-right';

    const rightSlot = document.createElement('div');
    rightSlot.className = 'controls-group';
    this.slots.renderInto('browser:right-controls', rightSlot, { browser: this, state: st });

    const viewBtn = document.createElement('button');
    viewBtn.className = 'btn sm icon-btn';
    viewBtn.title = st.viewMode === 'table' ? 'Вид: Список' : `Вид: Плитки (${st.gridCols})`;
    viewBtn.innerHTML = viewModeSvg(st.viewMode, st.gridCols);
    viewBtn.onclick = () => this.cycleViewMode();

    const lfBtn = document.createElement('button'); lfBtn.className = 'btn sm icon-btn' + (this.listFilterState ? ' active' : ''); lfBtn.title = 'Фильтр по списку'; lfBtn.innerHTML = this.filterBtnSvg(); lfBtn.onclick = () => this.openListFilterModal();
    rightControls.append(lfBtn, rightSlot, viewBtn);
    ctrl.append(sortGroup, rightControls);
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

    if (st.rawItems.length === 0) {
      const emptyBox = document.createElement('div');
      emptyBox.className = 'empty-folder-state';
      emptyBox.innerHTML = `
        ${folderSvg(true, 72)}
        <div style="font-size:15px">Папка пуста</div>
        <button class="btn danger" id="gal-del-empty-dir">Удалить папку</button>
      `;
      emptyBox.querySelector('#gal-del-empty-dir').onclick = () => this.deleteCurrentEmptyFolder();
      body.appendChild(emptyBox);
      this.rootEl.appendChild(body);
      return;
    }

    if (st.visibleItems.length === 0) {
      body.innerHTML = '<div class="empty-state">Нет совпадений по фильтру</div>';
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

    body.appendChild(this.renderFooterSummary(st.page, totalPages, total, st.visibleItems));
    this.rootEl.appendChild(body);

    this.bulkContainer = document.createElement('div');
    this.rootEl.appendChild(this.bulkContainer);
    this.renderBulkBar();

    if (opts.anchor) {
      this.restoreScrollAnchor(opts.anchor);
      requestAnimationFrame(() => this.restoreScrollAnchor(opts.anchor));
    } else if (shouldResetScroll) {
      window.scrollTo(0, 0);
    } else if (savedY > 0) {
      applyScroll(savedY);
      requestAnimationFrame(() => applyScroll(savedY));
    }
  }

  renderTable(items, st) {
    const { formatSize, formatDate, getExt } = this.format;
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
      if (!item.isDir) {
        tr.dataset.fileIdx = String(this.renderedFilePaths.length);
        this.renderedFilePaths.push(item.path);
      }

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

      let badges = null;
      if (!item.isDir) {
        badges = document.createElement('div');
        badges.className = 'item-badges item-badges-table';
        this.slots.renderInto('browser:item-badges', badges, { item, mode: 'table' });
        if (badges.childNodes.length === 0) badges = null;
      }
      if (badges) tr.classList.add('has-tags');

      wrap.append(icon, info);
      tdName.appendChild(wrap);

      const tdSize = document.createElement('td');
      tdSize.className = 'col-size';
      tdSize.textContent = formatSize(item.size, item.isDir);

      const tdDate = document.createElement('td');
      tdDate.className = 'col-date';
      tdDate.textContent = formatDate(item.mtime);

      tr.append(tdName, tdSize, tdDate);
      tbody.appendChild(tr);

      if (badges) {
        const trTags = document.createElement('tr');
        trTags.className = 'row-tags' + (st.selection.has(item.path) ? ' selected' : '');
        trTags.dataset.itemPath = item.path;
        if (tr.dataset.fileIdx !== undefined) {
          trTags.dataset.fileIdx = tr.dataset.fileIdx;
        }
        const tdTags = document.createElement('td');
        tdTags.colSpan = 3;
        tdTags.className = 'row-tags-cell';
        tdTags.appendChild(badges);
        trTags.appendChild(tdTags);
        tbody.appendChild(trTags);
      }
    });

    this.attachContainerInteractions(tbody, items);
    return table;
  }

  renderGrid(items, st) {
    const { formatSize, getExt } = this.format;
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
      if (!item.isDir) {
        tile.dataset.fileIdx = String(this.renderedFilePaths.length);
        this.renderedFilePaths.push(item.path);
      }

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
        const thumbMax = (ext === 'heic' || ext === 'heif' || ext === 'avif') ? (st.gridCols === 1 ? 960 : 480) : 0;
        img.src = window.Native.mediaUrl(item.path, thumbMax, `${item.size}_${item.mtime}`);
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
      grid.appendChild(tile);
    });

    this.attachContainerInteractions(grid, items);
    return grid;
  }

  buildPageTokens(cur, total) {
    if (total <= 7) {
      return Array.from({ length: total }, (_, i) => i + 1);
    }
    const set = new Set([1, cur - 1, cur, cur + 1, total]);
    const nums = Array.from(set).filter((n) => n >= 1 && n <= total).sort((a, b) => a - b);
    const out = [];
    for (let i = 0; i < nums.length; i++) {
      if (i > 0 && nums[i] - nums[i - 1] > 1) out.push('...');
      out.push(nums[i]);
    }
    return out;
  }

  renderFooterSummary(page, totalPages, total, visibleItems) {
    const wrap = document.createElement('div');
    wrap.className = 'footer-summary';

    if (totalPages > 1) {
      const bar = document.createElement('div');
      bar.className = 'pagination';
      bar.style.padding = '0';

      const goPage = (p) => {
        this.store.set({ page: p });
        this.render({ resetScroll: true });
      };

      if (page > 1) {
        const prev = document.createElement('button');
        prev.className = 'btn sm';
        prev.textContent = '« Пред';
        prev.onclick = () => goPage(page - 1);
        bar.appendChild(prev);
      }

      this.buildPageTokens(page, totalPages).forEach((tok) => {
        if (tok === '...') {
          const dots = document.createElement('span');
          dots.className = 'page-ellipsis';
          dots.textContent = '...';
          bar.appendChild(dots);
        } else {
          const pb = document.createElement('button');
          pb.className = 'btn sm' + (tok === page ? ' active' : '');
          pb.textContent = String(tok);
          pb.onclick = () => { if (tok !== page) goPage(tok); };
          bar.appendChild(pb);
        }
      });

      if (page < totalPages) {
        const next = document.createElement('button');
        next.className = 'btn sm';
        next.textContent = 'След »';
        next.onclick = () => goPage(page + 1);
        bar.appendChild(next);
      }

      wrap.appendChild(bar);
    }

    const lineEl = document.createElement('div');
    lineEl.className = 'footer-line';

    const totalEl = document.createElement('span');
    totalEl.className = 'footer-total-bold';
    totalEl.textContent = `Всего: ${total}`;
    lineEl.appendChild(totalEl);

    const { getExt } = this.format;
    let dirsCount = 0;
    const extCounts = new Map();
    for (const item of visibleItems) {
      if (item.isDir) {
        dirsCount++;
      } else {
        const ext = getExt(item.name) || 'без расш.';
        extCounts.set(ext, (extCounts.get(ext) || 0) + 1);
      }
    }

    if (!(dirsCount === 0 && extCounts.size <= 1)) {
      const parts = [];
      if (dirsCount > 0) parts.push(`папок: ${dirsCount}`);
      Array.from(extCounts.entries())
        .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))
        .forEach(([ext, cnt]) => parts.push(`${ext}: ${cnt}`));

      if (parts.length > 0) {
        const statsEl = document.createElement('span');
        statsEl.className = 'footer-stats';
        statsEl.textContent = parts.join(' / ');
        lineEl.appendChild(statsEl);
      }
    }

    wrap.appendChild(lineEl);

    return wrap;
  }

  renderBulkBar() {
    if (!this.bulkContainer) return;
    this.bulkContainer.innerHTML = '';
    const st = this.store.get();
    const sel = st.selection;
    document.body.classList.toggle('has-bulk-bar', sel.size > 0);
    if (sel.size === 0) return;

    const { getExt } = this.format;
    const exts = new Set();
    for (const p of sel) {
      exts.add(getExt(p.split('/').pop() || p));
    }
    const extLabel = exts.size === 1 ? `*.${Array.from(exts)[0] || 'без'}` : '*.ext';

    const allFiles = st.visibleItems.filter((i) => !i.isDir);
    const allSelected = allFiles.length > 0 && allFiles.every((f) => sel.has(f.path));
    const sameExtMatches = allFiles.filter((f) => exts.has(getExt(f.name)));
    const extBtnActive = this.extSelectActive || (sameExtMatches.length > 1 && sameExtMatches.every((f) => sel.has(f.path)) && !allSelected);

    const bar = document.createElement('div');
    bar.className = 'bulk-bar';

    const row1 = document.createElement('div');
    row1.className = 'bulk-row';

    const slotRow1 = document.createElement('div');
    slotRow1.className = 'controls-group';
    this.slots.renderInto('browser:bulk-row1', slotRow1, {
      paths: Array.from(sel),
      browser: this
    });

    const extBtn = document.createElement('button');
    extBtn.className = 'btn sm' + (extBtnActive ? ' active' : '');
    extBtn.textContent = extLabel;
    extBtn.onclick = () => this.selectSameExtFiles();

    const toggleAllBtn = document.createElement('button');
    toggleAllBtn.className = 'btn sm' + (allSelected ? ' active' : '');
    toggleAllBtn.textContent = allSelected ? 'Снять' : 'Все';
    toggleAllBtn.onclick = () => {
      if (allSelected) this.clearSelection();
      else this.selectAllFiles();
    };

    row1.append(slotRow1, extBtn, toggleAllBtn);

    const row2 = document.createElement('div');
    row2.className = 'bulk-row row-between';

    const slotRow2 = document.createElement('div');
    slotRow2.className = 'controls-group';
    this.slots.renderInto('browser:bulk-actions', slotRow2, {
      paths: Array.from(sel),
      browser: this
    });

    const countEl = document.createElement('div');
    countEl.className = 'bulk-count';
    countEl.textContent = `Выбрано ${sel.size}`;

    row2.append(slotRow2, countEl);
    bar.append(row1, row2);
    this.bulkContainer.appendChild(bar);
  }

  filterBtnSvg() {
    return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>`;
  }
  lfStripExt(n) { const s = String(n || '').trim(); const i = s.lastIndexOf('.'); return i > 0 ? s.slice(0, i) : s; }
  lfParseQueries(raw) {
    const t = String(raw || '').replace(/\r\n|\r/g, '\n').trim();
    if (!t) return [];
    const parts = t.includes('\n') ? t.split('\n') : t.split(/\s+/);
    const seen = new Set(), out = [];
    for (const p of parts) { const clean = p.trim(); if (!clean) continue; const stem = this.lfStripExt(clean).toLowerCase(); if (!stem || seen.has(stem)) continue; seen.add(stem); out.push({ raw: clean, stem }); }
    return out;
  }
  clearListFilter() {
    document.getElementById('__lf_spin')?.remove();
    const st = this.store.get();
    this.listFilterState = null;
    if (st.currentPath) this.loadDir(st.currentPath, { restoreScroll: true });
    else this.openRootList({ restoreScroll: true });
  }
  openListFilterModal() {
    this.closeListFilterModal?.();
    const bd = document.createElement('div'); bd.className = 'modal-backdrop';
    const card = document.createElement('div'); card.className = 'modal-card';
    card.innerHTML = `<div class="modal-header"><span>Фильтр по списку файлов</span><button class="btn sm" id="lf-x">✕</button></div><div class="modal-body"><label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer"><input type="checkbox" id="lf-all"><span>Во всех папках</span></label><div class="field-label">Маска папки (целая фраза)</div><input class="input lf-input-disabled" id="lf-mask" placeholder="например: отпуск 2024" disabled><div class="field-label">Список имён (строки или пробелы, без учёта расширений)</div><textarea class="input" id="lf-list" rows="7" placeholder="IMG_1234.jpg\nIMG_5678"></textarea><div class="controls-group" style="justify-content:flex-end;gap:8px;margin-top:4px"><button class="btn" id="lf-cancel">Отмена</button><button class="btn primary" id="lf-go">Найти</button></div></div>`;
    bd.appendChild(card); document.body.appendChild(bd);
    const close = () => { bd.remove(); this.closeListFilterModal = null; };
    this.closeListFilterModal = close;
    const allCb = card.querySelector('#lf-all'), maskIn = card.querySelector('#lf-mask'), listTa = card.querySelector('#lf-list');
    allCb.onchange = () => { maskIn.disabled = !allCb.checked; };
    card.querySelector('#lf-x').onclick = close;
    card.querySelector('#lf-cancel').onclick = close;
    bd.onclick = (e) => { if (e.target === bd) close(); };
    card.querySelector('#lf-go').onclick = async () => {
      const queries = this.lfParseQueries(listTa.value);
      if (!queries.length) { window.Native.call('system.toast', { text: 'Введите хотя бы одно имя файла' }); return; }
      const params = { allFolders: allCb.checked, folderMask: allCb.checked ? maskIn.value.trim().toLowerCase() : '', queries };
      close();
      await this.executeListFilter(params);
    };
    setTimeout(() => listTa.focus(), 50);
  }
  async executeListFilter(params) {
    const st = this.store.get(), api = window.__myEcoApi;
    this._lfCancel = false;
    this.listFilterState = { params, loading: true, groups: [], missing: [], liveCount: 0, delCount: 0 };
    this.store.set({ selection: new Set() }); this.render({ resetScroll: true });
    document.getElementById('__lf_spin')?.remove();
    if (!document.getElementById('__lf_spin_kf')) { const se = document.createElement('style'); se.id = '__lf_spin_kf'; se.textContent = '@keyframes lfSpin{to{transform:rotate(360deg)}}'; document.head.appendChild(se); }
    const _sp = document.createElement('div'); _sp.id = '__lf_spin';
    _sp.style.cssText = 'position:fixed;inset:0;z-index:1200;background:rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center';
    _sp.innerHTML = '<div style="background:#171a21;border:1px solid #2a303d;border-radius:12px;padding:18px 24px;display:flex;flex-direction:column;align-items:center;gap:10px;color:#e6edf3;font-size:13px;min-width:210px"><div style="width:30px;height:30px;border:3px solid #2a303d;border-top-color:#3b82f6;border-radius:50%;animation:lfSpin .8s linear infinite"></div><div id="__lf_spin_txt">Поиск в Vault...</div><button id="__lf_spin_cancel" class="btn sm">Отмена</button></div>';
    document.body.appendChild(_sp);
    _sp.querySelector('#__lf_spin_cancel').onclick = () => { this._lfCancel = true; };
    const setSpTxt = (t) => { const el = document.getElementById('__lf_spin_txt'); if (el) el.textContent = t; };
    await new Promise(r => requestAnimationFrame(() => setTimeout(r, 20)));
    try {
      const vaultRoot = (api?.vault?.getConfig?.()?.vaultDir || '').replace(/\/+$/, '');
      const curPath = st.currentPath || '';
      const inVault = Boolean(api?.vault && vaultRoot && api.vault.isInsideVault(curPath));
      const qMatchesLive = params.queries.map(() => []);
      const liveMatchedSet = new Map();
      const delMatches = []; const qMatchedDel = new Set(); const vaultTagsMap = new Map();
      const escLike = (v) => String(v).replace(/\^/g, '^^').replace(/%/g, '^%').replace(/_/g, '^_');
      if (api?.vault && vaultRoot && (params.allFolders || inVault)) {
        const curRel = inVault ? curPath.slice(vaultRoot.length).replace(/^\/+|\/+$/g, '') : '';
        try {
          await api.vault.openDb();
          const pats = [];
          for (const q of params.queries) {
            pats.push(escLike(q.stem) + '%');
            if (/[а-яё]/i.test(q.stem)) { pats.push(escLike(q.stem[0].toUpperCase() + q.stem.slice(1)) + '%'); pats.push(escLike(q.stem.toUpperCase()) + '%'); }
          }
          const uPats = Array.from(new Set(pats));
          const seenDb = new Set();
          for (let i = 0; i < uPats.length && !this._lfCancel; i += 25) {
            const ch = uPats.slice(i, i + 25);
            const conds = ch.map(() => "name LIKE ? ESCAPE '^'").join(' OR ');
            const dr = await window.Native.call('db.query', { alias: 'archivarius', sql: `SELECT name, path, size, changed, tags FROM archivarius WHERE ${conds}`, params: ch });
            for (const row of dr.rows || []) {
              const rel = String(row.path || '').replace(/^\/+|\/+$/g, '');
              if (!params.allFolders && curRel && rel !== curRel && !rel.startsWith(curRel + '/')) continue;
              const fullDir = rel ? `${vaultRoot}/${rel}` : vaultRoot;
              if (params.allFolders && params.folderMask && !fullDir.toLowerCase().includes(params.folderMask)) continue;
              const fp = `${fullDir}/${row.name}`; if (seenDb.has(fp)) continue; seenDb.add(fp);
              const tks = String(row.tags || '').split(/\s+/).map(x => x.trim()).filter(Boolean);
              const rs = this.lfStripExt(row.name).toLowerCase();
              const hitIdxs = []; for (let qi = 0; qi < params.queries.length; qi++) if (rs.startsWith(params.queries[qi].stem)) hitIdxs.push(qi);
              if (!hitIdxs.length) continue;
              if (tks.some(x => x.toLowerCase() === 'del')) { hitIdxs.forEach(qi => qMatchedDel.add(qi)); delMatches.push({ name: row.name, path: fp, dir: fullDir, size: Number(row.size) || 0, mtime: 0, isDir: false, isVirtual: true, virtKind: 'deleted', tags: tks }); }
              else { const fst = await window.Native.call('fs.stat', { path: fp }); if (fst.exists && !fst.isDir) { const it = { name: row.name, path: fp, dir: fullDir, size: Number(fst.size) || Number(row.size) || 0, mtime: Number(fst.mtime) || 0, isDir: false, tags: tks }; vaultTagsMap.set(fp, tks); hitIdxs.forEach(qi => qMatchesLive[qi].push(it)); if (!liveMatchedSet.has(fp)) liveMatchedSet.set(fp, it); } }
            }
          }
        } catch (_) {}
      }
      const missingIdxs = [];
      for (let qi = 0; qi < params.queries.length; qi++) if (!qMatchesLive[qi].length && !qMatchedDel.has(qi)) missingIdxs.push(qi);
      if (missingIdxs.length > 0 && !this._lfCancel) {
        const roots = [];
        if (params.allFolders) { for (const d of this.getAllowedDirs() || []) { const c = String(d).replace(/\/+$/, ''); if (c && c !== vaultRoot && !c.startsWith(vaultRoot + '/')) roots.push(c); } }
        else if (!inVault && curPath) roots.push(curPath);
        const dirSet = new Set();
        for (const root of roots) {
          if (this._lfCancel) break;
          dirSet.add(root);
          try { const dr = await window.Native.call('fs.walk', { path: root, onlyDirs: true, includeDirs: true, includeHidden: false, maxDepth: 12, maxItems: 5000 }); for (const d of dr.items || []) if (d.path) dirSet.add(d.path.replace(/\/+$/, '')); } catch (_) {}
        }
        const dirs = Array.from(dirSet).filter(d => !params.allFolders || !params.folderMask || d.toLowerCase().includes(params.folderMask));
        const leftSet = new Set(missingIdxs);
        for (let di = 0; di < dirs.length && !this._lfCancel && leftSet.size > 0; di++) {
          if (dirs.length > 2 && (di === 0 || di % 5 === 0 || di + 1 === dirs.length)) setSpTxt(`Вне Vault: ${di + 1}/${dirs.length}`);
          try {
            const ld = await window.Native.call('fs.listDir', { path: dirs[di] });
            for (const f of ld.items || []) {
              if (f.isDir) continue;
              const fs = this.lfStripExt(f.name).toLowerCase();
              for (const qi of Array.from(leftSet)) {
                if (fs.startsWith(params.queries[qi].stem)) { const it = { ...f, dir: dirs[di] }; qMatchesLive[qi].push(it); if (!liveMatchedSet.has(f.path)) liveMatchedSet.set(f.path, it); }
              }
            }
          } catch (_) {}
        }
      }
      const dupPaths = new Set(); for (const arr of qMatchesLive) if (arr.length > 1) for (const f of arr) dupPaths.add(f.path);
      const missing = params.queries.filter((_, qi) => !qMatchesLive[qi].length && !qMatchedDel.has(qi)).map(q => ({ name: q.raw, path: `__missing__:${q.stem}`, dir: '', size: 0, mtime: 0, isDir: false, isVirtual: true, virtKind: 'missing', queryName: q.raw }));
      const liveFinal = Array.from(liveMatchedSet.values()).map(f => ({ ...f, isDupMatch: dupPaths.has(f.path), isVirtual: false, tags: vaultTagsMap.get(f.path) || f.tags || [] }));
      const grpMap = new Map(); for (const it of [...liveFinal, ...delMatches]) { if (!grpMap.has(it.dir)) grpMap.set(it.dir, []); grpMap.get(it.dir).push(it); }
      const { naturalCompare } = this.format;
      const groups = Array.from(grpMap.entries()).sort((a, b) => naturalCompare(a[0], b[0])).map(([dir, items]) => ({ dir, items: items.sort((a, b) => naturalCompare(a.name, b.name)) }));
      this.store.set({ rawItems: liveFinal, visibleItems: liveFinal, page: 1 });
      this.listFilterState = { params, loading: false, groups, missing, liveCount: liveFinal.length, delCount: delMatches.length };
    } catch (err) {
      this.listFilterState = { params, loading: false, error: err.message, groups: [], missing: [], liveCount: 0, delCount: 0 };
    } finally {
      document.getElementById('__lf_spin')?.remove();
      this.render({ resetScroll: true });
    }
  }
  updateItemTagsInPlace(updatedMap) {
    if (!this.listFilterState || !updatedMap) return;
    for (const grp of this.listFilterState.groups) for (const it of grp.items) if (updatedMap.has(it.path)) it.tags = updatedMap.get(it.path);
    const st = this.store.get(), upd = (arr) => (arr || []).map(it => updatedMap.has(it.path) ? { ...it, tags: updatedMap.get(it.path) } : it);
    this.store.set({ rawItems: upd(st.rawItems), visibleItems: upd(st.visibleItems) });
    this.render({ scrollY: window.scrollY });
  }

  renderListFilterBody(body, st) {
    const lf = this.listFilterState;
    if (!lf.loading) document.getElementById('__lf_spin')?.remove();
    const bn = document.createElement('div'); bn.className = 'lf-banner';
    const txt = lf.loading ? 'Поиск по списку...' : (lf.error ? `Ошибка: ${lf.error}` : `Найдено: ${lf.liveCount} · Удалено: ${lf.delCount} · Не найдено: ${lf.missing.length}`);
    bn.innerHTML = `<span>${this.esc(txt)}</span><button class="btn sm" id="lf-reset">Сброс</button>`;
    bn.querySelector('#lf-reset').onclick = () => this.clearListFilter();
    body.appendChild(bn);
    if (lf.loading) { const sp = document.createElement('div'); sp.className = 'lf-loading'; sp.innerHTML = `<div class="lf-spinner"></div><div>Сканирование папок...</div>`; body.appendChild(sp); return; }
    if (lf.error) return;
    const { formatSize, getExt } = this.format;
    const liveAll = lf.groups.flatMap(g => g.items.filter(i => !i.isVirtual));
    const attachCopy = (el, qn) => { el.onclick = async (e) => { e.stopPropagation(); try { await navigator.clipboard.writeText(qn); } catch (_) {} window.Native.call('system.toast', { text: `Скопировано: ${qn}` }); }; };
    const makeTagsEl = (tags, extraCls) => { if (!tags || !tags.length) return null; const d = document.createElement('div'); d.className = 'item-badges' + (extraCls ? ' ' + extraCls : ''); tags.forEach(t => { const sp = document.createElement('span'); sp.className = 'tag-chip'; sp.textContent = t; d.appendChild(sp); }); return d; };
    const drawGroup = (title, items, isMiss) => {
      if (title) { const gh = document.createElement('div'); gh.className = 'lf-group-hdr' + (isMiss ? ' missing' : ''); gh.style.cssText = 'padding:7px 10px;background:#0f1115;border-bottom:1px solid #2a303d;font-size:12px;font-weight:700;word-break:break-all;color:' + (isMiss ? '#fbbf24' : '#93c5fd'); gh.textContent = title; body.appendChild(gh); }
      const lives = items.filter(i => !i.isVirtual);
      if (st.viewMode === 'table') {
        const tbl = document.createElement('table'); tbl.className = 'file-table'; tbl.innerHTML = `<tbody></tbody>`; const tb = tbl.querySelector('tbody');
        items.forEach(it => {
          const tagsEl = (!it.isVirtual || it.virtKind === 'deleted') ? makeTagsEl(it.tags, 'item-badges-table') : null;
          const tr = document.createElement('tr'); tr.className = 'row-item' + (tagsEl ? ' has-tags' : '') + (it.isVirtual ? ' is-virtual' : (st.selection.has(it.path) ? ' selected' : ''));
          if (!it.isVirtual) { tr.dataset.itemPath = it.path; tr.dataset.fileIdx = String(this.renderedFilePaths.length); this.renderedFilePaths.push(it.path); }
          const ic = it.virtKind === 'missing' ? '❓' : (it.virtKind === 'deleted' ? '��️' : (IMAGE_EXTS.has(getExt(it.name)) ? '��️' : '��'));
          const dp = it.isDupMatch ? ' <span title="Дубль" style="color:#fbbf24">⧉</span>' : '';
          const sz = it.virtKind === 'missing' ? 'Не найден' : (it.virtKind === 'deleted' ? 'Удалён' : formatSize(it.size, false));
          tr.innerHTML = `<td><div class="name-cell"><span class="row-icon">${ic}</span><div class="name-text">${this.esc(it.name)}${dp}</div></div></td><td class="col-size">${this.esc(sz)}</td>`;
          if (it.virtKind === 'missing') attachCopy(tr, it.queryName);
          tb.appendChild(tr);
          if (tagsEl) { const trT = document.createElement('tr'); trT.className = 'row-tags' + (!it.isVirtual && st.selection.has(it.path) ? ' selected' : ''); if (!it.isVirtual) { trT.dataset.itemPath = it.path; trT.dataset.fileIdx = tr.dataset.fileIdx; } const tdT = document.createElement('td'); tdT.colSpan = 2; tdT.className = 'row-tags-cell'; tdT.appendChild(tagsEl); trT.appendChild(tdT); tb.appendChild(trT); }
        });
        if (lives.length) this.attachContainerInteractions(tb, liveAll);
        body.appendChild(tbl);
      } else {
        const g = document.createElement('div'); g.className = `file-grid cols-${st.gridCols}`;
        items.forEach(it => {
          const ext = getExt(it.name); const tile = document.createElement('div');
          tile.className = 'tile' + (it.isVirtual ? ' is-virtual' : (st.selection.has(it.path) ? ' selected' : ''));
          if (!it.isVirtual) { tile.dataset.itemPath = it.path; tile.dataset.fileIdx = String(this.renderedFilePaths.length); this.renderedFilePaths.push(it.path); }
          const tw = document.createElement('div'); tw.className = 'tile-thumb-wrap';
          if (it.virtKind === 'missing') tw.innerHTML = `<div class="tile-virt-icon">?</div>`;
          else if (it.virtKind === 'deleted') tw.innerHTML = `<div class="tile-virt-icon del">��️</div>`;
          else if (IMAGE_EXTS.has(ext)) { const img = document.createElement('img'); img.className = 'tile-thumb'; img.loading = 'lazy'; img.src = window.Native.mediaUrl(it.path, (ext === 'heic' || ext === 'heif' || ext === 'avif') ? (st.gridCols === 1 ? 960 : 480) : 0, `${it.size}_${it.mtime}`); tw.appendChild(img); }
          else tw.innerHTML = `<div class="tile-file-ext-big">${this.esc(ext || 'FILE')}</div>`;
          if (it.isDupMatch) { const db = document.createElement('span'); db.className = 'tile-dup-badge'; db.textContent = '⧉'; tw.appendChild(db); }
          const sub = it.virtKind === 'missing' ? 'Не найден' : (it.virtKind === 'deleted' ? 'Удалён (DB)' : formatSize(it.size, false));
          const inf = document.createElement('div'); inf.className = 'tile-info'; inf.innerHTML = `<div class="tile-name">${this.esc(it.name)}</div><div class="tile-meta-row"><span>${this.esc(sub)}</span></div>`;
          const tagsEl = makeTagsEl(it.tags, ''); if (tagsEl) inf.appendChild(tagsEl);
          tile.append(tw, inf);
          if (it.virtKind === 'missing') attachCopy(tile, it.queryName);
          g.appendChild(tile);
        });
        if (lives.length) this.attachContainerInteractions(g, liveAll);
        body.appendChild(g);
      }
    };
    for (const grp of lf.groups) drawGroup(grp.dir || st.currentPath || '/', grp.items, false);
    if (lf.missing.length) drawGroup(`Не найдено (${lf.missing.length})`, lf.missing, true);
    this.bulkContainer = document.createElement('div'); this.rootEl.appendChild(this.bulkContainer); this.renderBulkBar();
  }

  esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }
}
