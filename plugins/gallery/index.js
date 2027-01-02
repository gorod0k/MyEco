import { BrowserView } from './BrowserView.js';

export const order = 1;

const DEFAULT_ALLOWED_DIRS = [
  '/sdcard/DCIM/Camera',
  '/sdcard/Pictures'
];

function normalizeDirs(raw) {
  if (!Array.isArray(raw)) return [...DEFAULT_ALLOWED_DIRS];
  return raw
    .map((d) => (typeof d === 'string' ? d : d?.path || ''))
    .map((p) => p.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

function ensureCss() {
  const id = 'myeco-gallery-css';
  if (document.getElementById(id)) return;
  const link = document.createElement('link');
  link.id = id;
  link.rel = 'stylesheet';
  link.href = 'https://app.local/plugins/gallery/gallery.css';
  document.head.appendChild(link);
}

export async function init(api) {
  ensureCss();

  let galleryCfg = await api.settings.loadPluginConfig('gallery', {
    allowed_sdcard_dirs: DEFAULT_ALLOWED_DIRS,
    favorite_dirs: [],
    pageSize: 48
  });
  galleryCfg.allowed_sdcard_dirs = normalizeDirs(galleryCfg.allowed_sdcard_dirs);
  galleryCfg.favorite_dirs = normalizeDirs(galleryCfg.favorite_dirs || []);
  galleryCfg.pageSize = Math.min(1000, Math.max(10, Number(galleryCfg.pageSize) || 48));

  api.store.set({
    currentRoot: null,
    currentPath: '',
    rawItems: [],
    visibleItems: [],
    viewMode: 'table',
    gridCols: 3,
    sortBy: 'name',
    sortDir: 'asc',
    page: 1,
    pageSize: galleryCfg.pageSize,
    selection: new Set(),
    loading: false,
    error: null
  });

  const isFavoriteDir = (p) => {
    const clean = String(p || '').replace(/\/+$/, '');
    return (galleryCfg.favorite_dirs || []).includes(clean);
  };

  const toggleFavoriteDir = async (p) => {
    const clean = String(p || '').replace(/\/+$/, '');
    if (!clean) return false;
    const cur = galleryCfg.favorite_dirs || [];
    const exists = cur.includes(clean);
    const nextFavs = exists ? cur.filter((x) => x !== clean) : [...cur, clean];
    galleryCfg = { ...galleryCfg, favorite_dirs: nextFavs };
    await api.settings.savePluginConfig('gallery', galleryCfg);
    return !exists;
  };

  const removeFavoriteDir = async (p) => {
    const clean = String(p || '').replace(/\/+$/, '');
    const cur = galleryCfg.favorite_dirs || [];
    if (!cur.includes(clean)) return;
    galleryCfg = { ...galleryCfg, favorite_dirs: cur.filter((x) => x !== clean) };
    await api.settings.savePluginConfig('gallery', galleryCfg);
  };

  const browser = new BrowserView({
    rootEl: null,
    store: api.store,
    events: api.events,
    slots: api.slots,
    format: api.format,
    getAllowedDirs: () => galleryCfg.allowed_sdcard_dirs || [],
    getFavoriteDirs: () => galleryCfg.favorite_dirs || [],
    isFavoriteDir,
    toggleFavoriteDir,
    confirmFn: (opts) => api.ui.confirm(opts),
    onFolderDeleted: async (deletedPath) => {
      await removeFavoriteDir(deletedPath);
      if (api.vault?.isInsideVault(deletedPath)) {
        const vRoot = api.vault.getConfig().vaultDir.replace(/\/+$/, '');
        const rel = deletedPath.slice(vRoot.length).replace(/^\/+|\/+$/g, '');
        if (rel) await api.dirTree?.removePathFromCache(vRoot, rel);
      }
    }
  });

  window.__myEcoApi = api;
  api.browser = browser;
  api.slots.register('browser:bulk-actions', ({ paths }) => {
    if (!paths || paths.length === 0) return null;
    const b = document.createElement('button');
    b.className = 'btn sm';
    b.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg><span>Поделиться</span>`;
    b.onclick = () => api.native.call('system.share', { paths });
    return b;
  }, 50);


  api.settings.registerSection({
    id: 'gallery',
    title: 'Плагин Галерея',
    order: 10,
    render: (el) => {
      let dirs = [...(galleryCfg.allowed_sdcard_dirs || [])];

      const listEl = document.createElement('div');
      listEl.style.display = 'flex';
      listEl.style.flexDirection = 'column';
      listEl.style.gap = '6px';

      const lbl = document.createElement('div');
      lbl.className = 'field-label';
      lbl.textContent = 'Разрешенные папки (allowed_sdcard_dirs)';

      function drawRows() {
        listEl.innerHTML = '';
        dirs.forEach((p, idx) => {
          const row = document.createElement('div');
          row.className = 'dir-row';

          const pathIn = document.createElement('input');
          pathIn.className = 'input';
          pathIn.placeholder = '/sdcard/...';
          pathIn.value = p;
          pathIn.oninput = (e) => { dirs[idx] = e.target.value; };

          const delBtn = document.createElement('button');
          delBtn.className = 'btn sm';
          delBtn.textContent = '✕';
          delBtn.onclick = () => {
            dirs.splice(idx, 1);
            drawRows();
          };

          row.append(pathIn, delBtn);
          listEl.appendChild(row);
        });
      }

      drawRows();

      const addBtn = document.createElement('button');
      addBtn.className = 'btn sm';
      addBtn.textContent = '+ Добавить папку';
      addBtn.onclick = () => {
        dirs.push('/sdcard/');
        drawRows();
      };

      const psLbl = document.createElement('div');
      psLbl.className = 'field-label';
      psLbl.textContent = 'Файлов на странице (от 10 до 1000)';

      const psInput = document.createElement('input');
      psInput.className = 'input';
      psInput.type = 'number';
      psInput.min = '10';
      psInput.max = '1000';
      psInput.value = String(galleryCfg.pageSize || 48);

      const saveBtn = document.createElement('button');
      saveBtn.className = 'btn primary btn-save-center';
      saveBtn.textContent = 'Сохранить настройки Галереи';
      saveBtn.onclick = async () => {
        const cleaned = normalizeDirs(dirs);
        const ps = Math.min(1000, Math.max(10, Number(psInput.value) || 48));
        psInput.value = String(ps);
        const next = { ...galleryCfg, allowed_sdcard_dirs: cleaned, pageSize: ps };
        await api.settings.savePluginConfig('gallery', next);
        galleryCfg = next;
        api.store.set({ pageSize: ps, page: 1 });
        await api.native.call('system.toast', { text: 'Настройки Галереи сохранены' });
        if (api.screens.activeId === 'browser') {
          browser.recompute();
        }
      };

      el.append(lbl, listEl, addBtn, psLbl, psInput, saveBtn);
    }
  });

  api.screens.register({
    id: 'browser',
    title: 'Галерея',
    icon: '🖼️',
    order: 30,
    mount: async (host) => {
      browser.rootEl = host;
      const curPath = api.store.get().currentPath;
      if (curPath) {
        const saved = browser.navState.get(curPath);
        browser.render({
          resetScroll: !saved || !(saved.scrollY > 0),
          scrollY: saved?.scrollY || 0
        });
      } else {
        browser.openRootList({ restoreScroll: true });
      }
    },
    unmount: () => {
      browser.saveNavState();
      document.body.classList.remove('has-bulk-bar');
      browser.rootEl = null;
    }
  });

  api.events.on('system:back', (ctx) => {
    if (!ctx.handled && api.screens.activeId === 'browser' && browser.navigateUp()) {
      ctx.handled = true;
    }
  }, 10);
}
