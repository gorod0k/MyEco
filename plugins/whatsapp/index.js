export const order = 42;

const WA_URL = 'https://web.whatsapp.com';

const WA_ONE_COL_CSS = `
@media (max-width: 760px) {
  #app, #app > div, #app > div > div { min-width: 0 !important; max-width: 100vw !important; }
  #side { width: 100vw !important; max-width: 100vw !important; min-width: 0 !important; flex: 1 1 100% !important; }
  body.wa-chat-open #side { display: none !important; }
  body:not(.wa-chat-open) #main { display: none !important; }
  body.wa-chat-open #main { width: 100vw !important; max-width: 100vw !important; min-width: 0 !important; flex: 1 1 100% !important; }
}`;

const DEFAULTS = {
  oneColumnCss: false,
  enableWaLog: false,
  waLogPath: '/sdcard/MyEco/tmp/WA.log'
};

function esc(v) {
  return String(v || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function normalizeLogPath(p) {
  const clean = String(p || DEFAULTS.waLogPath).trim();
  return clean.startsWith('/tmp/') ? `/sdcard/MyEco${clean}` : clean;
}

export async function init(api) {
  let cfg = await api.settings.loadPluginConfig('whatsapp', DEFAULTS);
  cfg.waLogPath = normalizeLogPath(cfg.waLogPath);

  function buildWebViewOptions() {
    return {
      external: false,
      desktopUa: true,
      wideViewport: true,
      injectCss: cfg.oneColumnCss ? WA_ONE_COL_CSS : '',
      logFilePath: cfg.enableWaLog ? normalizeLogPath(cfg.waLogPath) : ''
    };
  }

  api.settings.registerSection({
    id: 'whatsapp',
    title: 'Плагин WhatsApp',
    order: 40,
    render: (el) => {
      el.innerHTML = `
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer">
          <input type="checkbox" id="wa-1col" ${cfg.oneColumnCss ? 'checked' : ''}>
          1-колоночный мобильный CSS (список чатов ↔ чат)
        </label>
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;margin-top:6px;cursor:pointer">
          <input type="checkbox" id="wa-log-chk" ${cfg.enableWaLog ? 'checked' : ''}>
          Лог отладки (/sdcard/MyEco/tmp/WA.log)
        </label>
        <button class="btn primary btn-save-center" id="wa-save">Сохранить настройки WhatsApp</button>
        <button class="btn sm" id="wa-clear-log" style="align-self:flex-start">Очистить WA.log</button>
      `;

      el.querySelector('#wa-save').onclick = async () => {
        const next = {
          oneColumnCss: el.querySelector('#wa-1col').checked,
          enableWaLog: el.querySelector('#wa-log-chk').checked,
          waLogPath: DEFAULTS.waLogPath
        };
        await api.settings.savePluginConfig('whatsapp', next);
        cfg = next;
        api.screens.updateScreenOptions('wa', {
          desktopUa: true,
          webviewOptions: buildWebViewOptions()
        });
        await api.native.call('system.toast', { text: 'Настройки WhatsApp сохранены' });
      };

      el.querySelector('#wa-clear-log').onclick = async () => {
        await api.native.call('fs.delete', { path: normalizeLogPath(cfg.waLogPath), recursive: false });
        await api.native.call('system.toast', { text: 'WA.log очищен' });
      };
    }
  });

  api.screens.register({
    id: 'wa',
    title: 'WhatsApp',
    icon: '��',
    order: 42,
    kind: 'webview',
    url: WA_URL,
    desktopUa: true,
    webviewOptions: buildWebViewOptions()
  });
}
