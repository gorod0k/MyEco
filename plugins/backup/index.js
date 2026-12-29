export const order = 50;

const DEFAULTS = {
  dataDir: '/sdcard/MyEco/data',
  backupDir: '/sdcard/MyEco/backups',
  keepCount: 7,
  includePluginSettings: true,
  includeCoreConfig: true,
  extraFiles: ['/sdcard/MyEco/data/dup_deleted.log'],
  extraDirs: ['/sdcard/MyEco/data/fin_attach'],
  scheduleEnabled: false,
  scheduleHour: 3,
  scheduleMinute: 0,
  tgEnabled: false,
  tgBotToken: '',
  tgChatId: '',
  tgPassword: ''
};

function ensureCss() {
  const id = 'myeco-backup-css';
  if (document.getElementById(id)) return;
  const link = document.createElement('link');
  link.id = id;
  link.rel = 'stylesheet';
  link.href = 'https://app.local/plugins/backup/backup.css';
  document.head.appendChild(link);
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function formatTimeInput(h, m) {
  return `${pad(Number(h) || 0)}:${pad(Number(m) || 0)}`;
}

export async function init(api) {
  ensureCss();

  let cfg = await api.settings.loadPluginConfig('backup', DEFAULTS);
  cfg.keepCount = Math.min(100, Math.max(1, Number(cfg.keepCount) || 7));
  cfg.scheduleHour = Math.min(23, Math.max(0, Number(cfg.scheduleHour ?? 3)));
  cfg.scheduleMinute = Math.min(59, Math.max(0, Number(cfg.scheduleMinute ?? 0)));

  let hostEl = null;
  let historyState = { items: [], pendingUploads: 0 };

  async function syncNativeConfig(forceReschedule = false) {
    try {
      await api.native.call('backup.saveConfig', {
        config: cfg,
        forceReschedule
      });
    } catch (err) {
      console.warn('backup.saveConfig error:', err);
    }
  }

  async function refreshHistory() {
    try {
      historyState = await api.native.call('backup.getHistory');
    } catch (_) {
      historyState = { items: [], pendingUploads: 0 };
    }
    if (hostEl) renderScreen();
  }

  function formatTgStatus(st) {
    if (!st || st === 'disabled') return 'TG: выкл';
    if (st === 'sent') return 'TG: ✓ отправлено';
    if (st.startsWith('pending')) return 'TG: ⏳ ожидает сеть';
    if (st === 'skipped') return 'TG: пропущено';
    return `TG: ✕ ${st.replace(/^error:\s*/i, '')}`;
  }

  function renderScreen() {
    if (!hostEl) return;
    hostEl.innerHTML = '';

    const page = document.createElement('div');
    page.className = 'screen-page';

    const top = document.createElement('div');
    top.className = 'bk-topbar';
    top.innerHTML = `
      <div class="screen-title-bar" style="padding-right:0">Бэкап БД</div>
      <button class="btn sm primary" id="bk-run-now">💾 Бэкап сейчас</button>
    `;
    top.querySelector('#bk-run-now').onclick = async () => {
      try {
        const perm = await api.native.call('notify.hasPermission');
        if (!perm.granted) await api.native.call('notify.requestPermission');
      } catch (_) {}
      await syncNativeConfig(false);
      await api.native.call('backup.runNow');
      api.native.call('system.toast', { text: 'Бэкап запущен в фоне...' });
    };
    page.appendChild(top);

    // Очередь отложенной отправки в Telegram
    if ((historyState.pendingUploads || 0) > 0) {
      const pendCard = document.createElement('div');
      pendCard.className = 'bk-card';
      pendCard.style.borderColor = '#f59e0b';
      pendCard.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
          <span style="font-size:13px;color:#fde68a">⏳ Ожидают сети для Telegram: <b>${historyState.pendingUploads}</b></span>
          <button class="btn sm" id="bk-retry-tg">Отправить сейчас</button>
        </div>
      `;
      pendCard.querySelector('#bk-retry-tg').onclick = async () => {
        await api.native.call('backup.retryUploads');
        api.native.call('system.toast', { text: 'Запущена повторная отправка в Telegram...' });
      };
      page.appendChild(pendCard);
    }

    // Блок настроек прямо на экране
    const cfgCard = document.createElement('div');
    cfgCard.className = 'bk-card';
    cfgCard.innerHTML = `
      <div class="bk-card-title">Расписание и параметры</div>
      <div class="bk-row" style="justify-content:space-between">
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer">
          <input type="checkbox" id="bk-sched-on" ${cfg.scheduleEnabled ? 'checked' : ''}>
          <span>Автобэкап раз в сутки</span>
        </label>
        <input class="input" id="bk-sched-time" type="time" style="width:auto" value="${formatTimeInput(cfg.scheduleHour, cfg.scheduleMinute)}">
      </div>
      <div class="field-label">Папка с базами (.db / .sqlite)</div>
      <input class="input" id="bk-data-dir" value="${esc(cfg.dataDir)}">
      <div class="bk-row">
        <div style="flex:2">
          <div class="field-label">Папка локальных бэкапов</div>
          <input class="input" id="bk-out-dir" value="${esc(cfg.backupDir)}">
        </div>
        <div style="flex:1">
          <div class="field-label">Хранить копий</div>
          <input class="input" id="bk-keep" type="number" min="1" max="100" value="${cfg.keepCount}">
        </div>
      </div>
      <div class="field-label">Доп. файлы (по одному пути в строке)</div>
      <textarea class="input" id="bk-extra-files" rows="2">${esc((cfg.extraFiles || []).join('\n'))}</textarea>
      <div class="field-label">Доп. папки (по одному пути в строке)</div>
      <textarea class="input" id="bk-extra-dirs" rows="2">${esc((cfg.extraDirs || []).join('\n'))}</textarea>
      <div class="bk-row" style="flex-wrap:wrap;gap:12px">
        <label style="display:flex;align-items:center;gap:6px;font-size:12.5px;cursor:pointer">
          <input type="checkbox" id="bk-inc-plug" ${cfg.includePluginSettings !== false ? 'checked' : ''}>
          <span>settings.json плагинов</span>
        </label>
        <label style="display:flex;align-items:center;gap:6px;font-size:12.5px;cursor:pointer">
          <input type="checkbox" id="bk-inc-core" ${cfg.includeCoreConfig !== false ? 'checked' : ''}>
          <span>Конфиг ядра</span>
        </label>
      </div>

      <div class="bk-card-title" style="margin-top:6px">Telegram-бот (ZIP AES-256)</div>
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer">
        <input type="checkbox" id="bk-tg-on" ${cfg.tgEnabled ? 'checked' : ''}>
        <span>Отправлять архив в Telegram-бота</span>
      </label>
      <div class="field-label">Bot Token</div>
      <input class="input" id="bk-tg-token" value="${esc(cfg.tgBotToken || '')}" placeholder="123456:ABC-DEF...">
      <div class="field-label">Chat ID</div>
      <input class="input" id="bk-tg-chat" value="${esc(cfg.tgChatId || '')}" placeholder="123456789">
      <div class="field-label">Пароль архива AES-256</div>
      <div class="bk-row">
        <input class="input" id="bk-tg-pass" type="password" value="${esc(cfg.tgPassword || '')}" placeholder="Пароль для архива TG...">
        <button class="btn sm" id="bk-tg-eye" type="button">👁️</button>
      </div>

      <button class="btn primary btn-save-center" id="bk-save">Сохранить настройки</button>
    `;

    const passIn = cfgCard.querySelector('#bk-tg-pass');
    cfgCard.querySelector('#bk-tg-eye').onclick = () => {
      passIn.type = passIn.type === 'password' ? 'text' : 'password';
    };

    cfgCard.querySelector('#bk-save').onclick = async () => {
      const tVal = cfgCard.querySelector('#bk-sched-time').value || '03:00';
      const [hh, mm] = tVal.split(':').map((x) => parseInt(x, 10) || 0);
      const parseLines = (v) => String(v || '').split('\n').map((s) => s.trim()).filter(Boolean);

      cfg = {
        dataDir: cfgCard.querySelector('#bk-data-dir').value.trim().replace(/\/+$/, '') || DEFAULTS.dataDir,
        backupDir: cfgCard.querySelector('#bk-out-dir').value.trim().replace(/\/+$/, '') || DEFAULTS.backupDir,
        keepCount: Math.min(100, Math.max(1, Number(cfgCard.querySelector('#bk-keep').value) || 7)),
        includePluginSettings: cfgCard.querySelector('#bk-inc-plug').checked,
        includeCoreConfig: cfgCard.querySelector('#bk-inc-core').checked,
        extraFiles: parseLines(cfgCard.querySelector('#bk-extra-files').value),
        extraDirs: parseLines(cfgCard.querySelector('#bk-extra-dirs').value),
        scheduleEnabled: cfgCard.querySelector('#bk-sched-on').checked,
        scheduleHour: Math.min(23, Math.max(0, hh)),
        scheduleMinute: Math.min(59, Math.max(0, mm)),
        tgEnabled: cfgCard.querySelector('#bk-tg-on').checked,
        tgBotToken: cfgCard.querySelector('#bk-tg-token').value.trim(),
        tgChatId: cfgCard.querySelector('#bk-tg-chat').value.trim(),
        tgPassword: passIn.value
      };

      await api.settings.savePluginConfig('backup', cfg);
      await syncNativeConfig(true);
      api.native.call('system.toast', { text: 'Настройки бэкапа сохранены' });
    };

    page.appendChild(cfgCard);

    // История последних бэкапов
    const histHeader = document.createElement('div');
    histHeader.style.cssText = 'display:flex;justify-content:space-between;align-items:center;padding:4px 2px';
    histHeader.innerHTML = `
      <span style="font-size:14px;font-weight:700">История бэкапов (${(historyState.items || []).length})</span>
      <button class="btn sm" id="bk-clear-hist">Очистить</button>
    `;
    histHeader.querySelector('#bk-clear-hist').onclick = async () => {
      await api.native.call('backup.clearHistory');
      await refreshHistory();
    };
    page.appendChild(histHeader);

    const items = historyState.items || [];
    if (items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = 'Бэкапов пока не было';
      page.appendChild(empty);
    } else {
      for (const it of items) {
        const tgSt = it.tgStatus || 'disabled';
        const isErr = !it.localOk || tgSt.startsWith('error:');
        const isPend = tgSt.startsWith('pending');

        const card = document.createElement('div');
        card.className = 'bk-hist-item' + (isErr ? ' err' : (isPend ? ' pending' : ''));

        const dtStr = api.format.formatDate(it.createdAt);
        const locStr = it.localOk
          ? `Локально: ✓ ${api.format.formatSize(it.localSize)} (БД: ${it.dbCount ?? '?'})`
          : `Локально: ✕ ${it.error || 'ошибка'}`;
        const tgStr = it.tgSize > 0
          ? `${formatTgStatus(tgSt)} (${api.format.formatSize(it.tgSize)})`
          : formatTgStatus(tgSt);

        card.innerHTML = `
          <div class="bk-hist-title">${esc(it.fileName)}</div>
          <div class="bk-hist-meta">${esc(dtStr)} · ${esc(locStr)}</div>
          <div class="bk-hist-meta">${esc(tgStr)}</div>
        `;
        page.appendChild(card);
      }
    }

    hostEl.appendChild(page);
  }

  api.screens.register({
    id: 'backup',
    title: 'Бэкап',
    icon: '💾',
    order: 50,
    mount: async (host) => {
      hostEl = host;
      await refreshHistory();
    },
    unmount: () => {
      hostEl = null;
    }
  });

  window.addEventListener('backup:updated', (ev) => {
    historyState = ev.detail || historyState;
    if (hostEl) renderScreen();
  });

  window.addEventListener('app:resume', () => {
    if (hostEl) refreshHistory();
  });

  // Синхронизируем конфиг с нативным BackupManager при инициализации (без сброса уже активного таймера)
  await syncNativeConfig(false);
}

function esc(v) {
  return String(v || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}
