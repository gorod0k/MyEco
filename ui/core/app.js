import { EventBus } from './EventBus.js';
import { SlotManager } from './SlotManager.js';
import { Store } from './Store.js';
import * as Formatters from './Formatters.js';
import { ScreenManager } from './ScreenManager.js';
import { createSettingsScreen } from './SettingsScreen.js';
import { createLogsScreen } from './LogsScreen.js';

async function bootstrap() {
  const rootEl = document.getElementById('app');
  const config = await window.Native.call('config.get');

  const events = new EventBus();
  const slots = new SlotManager();
  const store = new Store({});
  const screens = new ScreenManager(rootEl, window.Native);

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
    screens,
    settings: settingsHelper,
    native: window.Native
  };

  const settingsScreen = createSettingsScreen(api);
  api.settings.registerSection = settingsScreen.registerSection;

  const logsScreen = createLogsScreen(api);

  // Системные экраны ядра: Логи (10) -> Настройки (20)
  screens.register({
    id: 'logs',
    title: 'Логи',
    icon: '🐞',
    order: 10,
    mount: logsScreen.mount,
    unmount: logsScreen.unmount
  });

  screens.register({
    id: 'settings',
    title: 'Настройки',
    icon: '⚙️',
    order: 20,
    mount: settingsScreen.mount
  });

  screens.registerMenuAction({
    id: 'reload_ui',
    title: 'Reload UI',
    icon: '↻',
    order: 100,
    onClick: () => window.Native.call('system.reload')
  });

  // Загружаем плагины и сортируем по mod.order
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

  const loadedModules = [];
  for (const name of pluginNames) {
    try {
      const mod = await import(`https://app.local/plugins/${encodeURIComponent(name)}/index.js`);
      loadedModules.push({ name, mod, order: typeof mod.order === 'number' ? mod.order : 50 });
    } catch (err) {
      console.error(`Ошибка импорта плагина "${name}":`, err);
    }
  }
  loadedModules.sort((a, b) => a.order - b.order);

  for (const { name, mod } of loadedModules) {
    try {
      if (typeof mod.init === 'function') {
        await mod.init(api);
      }
    } catch (err) {
      console.error(`Ошибка инициализации плагина "${name}":`, err);
    }
  }

  screens.syncMenu();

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
    const now = Date.now();
    if (now - lastExitBackAt >= 2000) {
      lastExitBackAt = now;
      ev.preventDefault();
      window.Native.call('system.toast', { text: 'Нажмите Назад ещё раз для выхода' });
    }
  });

  // Активируем стартовый экран (если подключена Галерея — открываем её, иначе Настройки)
  const startId = screens.screens.has('browser') ? 'browser' : 'settings';
  screens.activate(startId, false);
}

bootstrap().catch((err) => {
  console.error('Fatal bootstrap error:', err);
});
