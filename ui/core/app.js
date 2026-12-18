import { EventBus } from './EventBus.js';
import { SlotManager } from './SlotManager.js';
import { Store } from './Store.js';
import * as Formatters from './Formatters.js';
import { BrowserView } from './BrowserView.js';
import { ScreenManager } from './ScreenManager.js';
import { createSettingsScreen } from './SettingsScreen.js';
import { createLogsScreen } from './LogsScreen.js';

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
    viewMode: 'grid',
    gridCols: 3,
    sortBy: 'name',
    sortDir: 'asc',
    page: 1,
    pageSize: 48,
    selection: new Set(),
    loading: false,
    error: null
  });

  const screens = new ScreenManager(rootEl, window.Native);
  const browser = new BrowserView({ rootEl, config, store, events, slots });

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
      pluginNames = dir.items.filter((i) => i.isDir && !i.name.startsWith('.')).map((i) => i.name);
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
  const roots = config.extra?.roots || [];
  if (roots.length > 0) {
    await browser.openRoot(roots[0]);
  } else {
    rootEl.innerHTML = `
      <div class="empty-state">
        <p>В конфиге не заданы корневые папки (<code>extra.roots</code>).</p>
        <button class="btn primary" id="open-js-settings">Открыть настройки</button>
      </div>
    `;
    rootEl.querySelector('#open-js-settings')?.addEventListener('click', () => screens.activate('settings', true));
  }
}

bootstrap().catch((err) => {
  console.error('Fatal bootstrap error:', err);
});
