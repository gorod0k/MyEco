import { EventBus } from './EventBus.js';
import { SlotManager } from './SlotManager.js';
import { Store } from './Store.js';
import * as Formatters from './Formatters.js';
import { BrowserView } from './BrowserView.js';
import { ScreenManager } from './ScreenManager.js';
import { createSettingsScreen } from './SettingsScreen.js';
import { createLogsScreen } from './LogsScreen.js';

const DEFAULT_ALLOWED_DIRS = [
  { id: 'dcim', title: 'Камера', path: '/sdcard/DCIM/Camera' },
  { id: 'pictures', title: 'Изображения', path: '/sdcard/Pictures' }
];

async function bootstrap() {
  const rootEl = document.getElementById('app');
  const config = await window.Native.call('config.get');

  const events = new EventBus();
  const slots = new SlotManager();
  const store = new Store({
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

  const settingsHelper = {
    async loadPluginConfig(pluginId, defaults) {
      const path = `${config.pluginsPath}/${pluginId}/settings.json`;
      try {
        const ex = await window.Native.call('fs.exists', { path });
        if (ex.exists) {
          const res = await window.Native.call('fs.readText', { path });
          return { ...defaults, ...JSON.parse(res.text || '{}') };
        }
      } catch (err) {
        console.warn(`Ошибка чтения ${path}:`, err);
      }
      try {
        await window.Native.call('fs.writeText', { path, text: JSON.stringify(defaults, null, 2) });
      } catch (err) {
        console.warn(`Не удалось создать ${path}:`, err);
      }
      return { ...defaults };
    },
    async savePluginConfig(pluginId, data) {
      const path = `${config.pluginsPath}/${pluginId}/settings.json`;
      await window.Native.call('fs.writeText', { path, text: JSON.stringify(data, null, 2) });
    }
  };

  // Настройки Галереи: вынесены из ядра в plugins/gallery/settings.json (allowed_sdcard_dirs)
  const initialDirs = Array.isArray(config.extra?.roots) && config.extra.roots.length > 0
    ? config.extra.roots
    : DEFAULT_ALLOWED_DIRS;
  let galleryCfg = await settingsHelper.loadPluginConfig('gallery', {
    allowed_sdcard_dirs: initialDirs
  });
  if (!Array.isArray(galleryCfg.allowed_sdcard_dirs)) {
    galleryCfg.allowed_sdcard_dirs = DEFAULT_ALLOWED_DIRS;
  }

  const screens = new ScreenManager(rootEl, window.Native);
  const browser = new BrowserView({
    rootEl,
    store,
    events,
    slots,
    getAllowedDirs: () => galleryCfg.allowed_sdcard_dirs || []
  });

  const api = {
    config,
    events,
    slots,
    store,
    format: Formatters,
    browser,
    screens,
    settings: settingsHelper,
    native: window.Native
  };

  const settingsScreen = createSettingsScreen(api);
  api.settings.registerSection = settingsScreen.registerSection;

  // Параграф настроек плагина Галерея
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
          const curRoot = store.get().currentRoot;
          const stillExists = cleaned.find((r) => r.path === curRoot?.path);
          if (!stillExists) await browser.openRoot(cleaned[0]);
        }
      };

      el.append(lbl, listEl, addBtn, saveBtn);
    }
  });

  const logsScreen = createLogsScreen(api);

  screens.register({
    id: 'browser',
    title: 'Галерея',
    icon: '🖼️',
    order: 10,
    mount: (host) => {
      browser.rootEl = host;
      if (store.get().currentPath) browser.render();
    }
  });

  screens.register({
    id: 'settings',
    title: 'Настройки',
    icon: '⚙️',
    order: 90,
    mount: settingsScreen.mount
  });

  screens.register({
    id: 'logs',
    title: 'Логи',
    icon: '🐞',
    order: 95,
    mount: logsScreen.mount,
    unmount: logsScreen.unmount
  });

  screens.registerMenuAction({
    title: 'Обновить UI',
    icon: '↻',
    onClick: () => window.Native.call('system.reload')
  });

  window.addEventListener('system:menu-toggle', () => {
    screens.toggleMenu();
  });

  // Загружаем плагины
  let pluginNames = Array.isArray(config.extra?.plugins) ? config.extra.plugins : null;
  if (!pluginNames || pluginNames.length === 0) {
    try {
      const dir = await window.Native.call('fs.listDir', { path: config.pluginsPath });
      pluginNames = dir.items
        .filter((i) => i.isDir && !i.name.startsWith('.') && i.name !== 'gallery')
        .map((i) => i.name);
    } catch (err) {
      console.warn('Не удалось просканировать папку плагинов:', err);
      pluginNames = [];
    }
  }

  for (const name of pluginNames) {
    try {
      const mod = await import(`https://app.local/plugins/${encodeURIComponent(name)}/index.js`);
      if (typeof mod.init === 'function') {
        await mod.init(api);
      }
    } catch (err) {
      console.error(`Ошибка загрузки плагина "${name}":`, err);
    }
  }

  // Системная кнопка "Назад" + выход по двойному "Назад"
  let lastExitBackAt = 0;
  window.addEventListener('system:back', (ev) => {
    const ctx = { handled: false };
    events.emit('system:back', ctx);
    if (ctx.handled) {
      ev.preventDefault();
      return;
    }
    if (screens.goBack()) {
      ev.preventDefault();
      return;
    }
    if (screens.activeId === 'browser' && browser.navigateUp()) {
      ev.preventDefault();
      return;
    }
    const now = Date.now();
    if (now - lastExitBackAt >= 2000) {
      lastExitBackAt = now;
      ev.preventDefault();
      window.Native.call('system.toast', { text: 'Нажмите Назад ещё раз для выхода' });
    }
  });

  screens.activate('browser', false);
  const dirs = galleryCfg.allowed_sdcard_dirs || [];
  if (dirs.length > 0) {
    await browser.openRoot(dirs[0]);
  } else {
    rootEl.innerHTML = `
      <div class="empty-state">
        <p>В настройках Галереи не заданы папки (<code>allowed_sdcard_dirs</code>).</p>
        <button class="btn primary" id="open-js-settings">Открыть настройки</button>
      </div>
    `;
    rootEl.querySelector('#open-js-settings')?.addEventListener('click', () => screens.activate('settings', true));
  }
}

bootstrap().catch((err) => {
  console.error('Fatal bootstrap error:', err);
});
