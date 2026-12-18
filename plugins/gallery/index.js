import { BrowserView } from './BrowserView.js';

export const order = 1;

const DEFAULT_ALLOWED_DIRS = [
  { id: 'dcim', title: 'Камера', path: '/sdcard/DCIM/Camera' },
  { id: 'pictures', title: 'Изображения', path: '/sdcard/Pictures' }
];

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

  const initialDirs = Array.isArray(api.config.extra?.roots) && api.config.extra.roots.length > 0
    ? api.config.extra.roots
    : DEFAULT_ALLOWED_DIRS;

  let galleryCfg = await api.settings.loadPluginConfig('gallery', {
    allowed_sdcard_dirs: initialDirs
  });
  if (!Array.isArray(galleryCfg.allowed_sdcard_dirs)) {
    galleryCfg.allowed_sdcard_dirs = DEFAULT_ALLOWED_DIRS;
  }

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
      let dirs = (galleryCfg.allowed_sdcard_dirs || []).map((d) => ({ ...d }));

      const listEl = document.createElement('div');
      listEl.style.display = 'flex';
      listEl.style.flexDirection = 'column';
      listEl.style.gap = '6px';

      const lbl = document.createElement('div');
      lbl.className = 'field-label';
      lbl.textContent = 'Разрешенные папки (allowed_sdcard_dirs)';

      function drawRows() {
        listEl.innerHTML = '';
        dirs.forEach((d, idx) => {
          const row = document.createElement('div');
          row.className = 'dir-row';

          const titleIn = document.createElement('input');
          titleIn.className = 'input';
          titleIn.style.flex = '0.9';
          titleIn.placeholder = 'Название';
          titleIn.value = d.title || '';
          titleIn.oninput = (e) => { dirs[idx].title = e.target.value; };

          const pathIn = document.createElement('input');
          pathIn.className = 'input';
          pathIn.style.flex = '1.6';
          pathIn.placeholder = '/sdcard/...';
          pathIn.value = d.path || '';
          pathIn.oninput = (e) => { dirs[idx].path = e.target.value; };

          const delBtn = document.createElement('button');
          delBtn.className = 'btn sm';
          delBtn.textContent = '✕';
          delBtn.onclick = () => {
            dirs.splice(idx, 1);
            drawRows();
          };

          row.append(titleIn, pathIn, delBtn);
          listEl.appendChild(row);
        });
      }

      drawRows();

      const addBtn = document.createElement('button');
      addBtn.className = 'btn sm';
      addBtn.textContent = '+ Добавить папку';
      addBtn.onclick = () => {
        dirs.push({ id: 'dir_' + Date.now(), title: '', path: '/sdcard/' });
        drawRows();
      };

      const saveBtn = document.createElement('button');
      saveBtn.className = 'btn primary btn-save-center';
      saveBtn.textContent = 'Сохранить настройки Галереи';
      saveBtn.onclick = async () => {
        const cleaned = dirs
          .map((d, i) => ({
            id: d.id || `dir_${i}`,
            title: (d.title || '').trim() || (d.path || '').split('/').pop() || `Папка ${i + 1}`,
            path: (d.path || '').trim().replace(/\/+$/, '')
          }))
          .filter((d) => d.path.length > 0);
        const next = { ...galleryCfg, allowed_sdcard_dirs: cleaned };
        await api.settings.savePluginConfig('gallery', next);
        galleryCfg = next;
        await api.native.call('system.toast', { text: 'Настройки Галереи сохранены' });
        if (cleaned.length > 0) {
          const curRoot = api.store.get().currentRoot;
          if (!cleaned.find((r) => r.path === curRoot?.path)) {
            await browser.openRoot(cleaned[0]);
          }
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
      const dirs = galleryCfg.allowed_sdcard_dirs || [];
      if (api.store.get().currentPath) {
        browser.render();
      } else if (dirs.length > 0) {
        await browser.openRoot(dirs[0]);
      } else {
        host.innerHTML = `
          <div class="empty-state">
            <p>В настройках Галереи не заданы папки (<code>allowed_sdcard_dirs</code>).</p>
          </div>
        `;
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
  });
}
