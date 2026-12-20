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
    allowed_sdcard_dirs: DEFAULT_ALLOWED_DIRS
  });
  galleryCfg.allowed_sdcard_dirs = normalizeDirs(galleryCfg.allowed_sdcard_dirs);

  api.store.set({
    currentRoot: null,
    currentPath: '',
    rawItems: [],
    visibleItems: [],
    viewMode: 'table',
    gridCols: 3,
    sortBy: 'name',
    sortDir: 'desc',
    page: 1,
    pageSize: 48,
    selection: new Set(),
    loading: false,
    error: null
  });

  const browser = new BrowserView({
    rootEl: null,
    store: api.store,
    events: api.events,
    slots: api.slots,
    format: api.format,
    getAllowedDirs: () => galleryCfg.allowed_sdcard_dirs || []
  });

  api.browser = browser;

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

      const saveBtn = document.createElement('button');
      saveBtn.className = 'btn primary btn-save-center';
      saveBtn.textContent = 'Сохранить настройки Галереи';
      saveBtn.onclick = async () => {
        const cleaned = normalizeDirs(dirs);
        const next = { ...galleryCfg, allowed_sdcard_dirs: cleaned };
        await api.settings.savePluginConfig('gallery', next);
        galleryCfg = next;
        await api.native.call('system.toast', { text: 'Настройки Галереи сохранены' });
        if (api.screens.activeId === 'browser') {
          browser.render();
        }
      };

      el.append(lbl, listEl, addBtn, saveBtn);
    }
  });

  api.screens.register({
    id: 'browser',
    title: 'Галерея',
    icon: '🖼️',
    order: 30,
    mount: async (host) => {
      browser.rootEl = host;
      if (api.store.get().currentPath) {
        browser.render();
      } else {
        browser.openRootList();
      }
    },
    unmount: () => {
      browser.rootEl = null;
    }
  });

  api.events.on('system:back', (ctx) => {
    if (!ctx.handled && api.screens.activeId === 'browser' && browser.navigateUp()) {
      ctx.handled = true;
    }
  }, 10);
}
