import { EventBus } from './EventBus.js';
import { SlotManager } from './SlotManager.js';
import { Store } from './Store.js';
import * as Formatters from './Formatters.js';
import { BrowserView } from './BrowserView.js';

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

  const browser = new BrowserView({ rootEl, config, store, events, slots });

  const api = {
    config,
    events,
    slots,
    store,
    format: Formatters,
    browser,
    native: window.Native
  };

  // Определяем список плагинов: из конфига или автосканом pluginsPath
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

  // Глобальная обработка системной кнопки "Назад" в Android
  window.addEventListener('system:back', (ev) => {
    const ctx = { handled: false };
    events.emit('system:back', ctx);
    if (ctx.handled) {
      ev.preventDefault();
      return;
    }
    if (browser.navigateUp()) {
      ev.preventDefault();
    }
  });

  const roots = config.extra?.roots || [];
  if (roots.length > 0) {
    await browser.openRoot(roots[0]);
  } else {
    rootEl.innerHTML = `
      <div class="empty-state">
        <p>В конфиге не заданы корневые папки (<code>extra.roots</code>).</p>
        <button class="btn primary" onclick="Native.call('config.openEditor')">Настроить конфиг</button>
      </div>
    `;
  }
}

bootstrap().catch((err) => {
  console.error('Fatal bootstrap error:', err);
});
