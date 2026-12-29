export const order = 42;

const WA_URL = 'https://web.whatsapp.com';
const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'heic', 'heif', 'avif', 'bmp']);
const VIDEO_EXTS = new Set(['mp4', 'mov', 'mkv', '3gp', 'webm', 'avi', 'm4v']);
const IGNORE_EXTS = new Set(['webp', 'gif', 'nomedia']);
const SUBDIRS = ['WhatsApp Images', 'WhatsApp Video', 'WhatsApp Documents'];

const WA_ONE_COL_CSS = `
@media (max-width: 760px) {
  #app, #app > div, #app > div > div { min-width: 0 !important; max-width: 100vw !important; }
  #side { width: 100vw !important; max-width: 100vw !important; min-width: 0 !important; flex: 1 1 100% !important; }
  body.wa-chat-open #side { display: none !important; }
  body:not(.wa-chat-open) #main { display: none !important; }
  body.wa-chat-open #main { width: 100vw !important; max-width: 100vw !important; min-width: 0 !important; flex: 1 1 100% !important; }
}
`;

const DESKTOP_SPOOF_JS = `
  (function() {
    // 1. Подменяем User-Agent для JS
    Object.defineProperty(navigator, 'userAgent', { get: () => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36' });
    Object.defineProperty(navigator, 'platform', { get: () => 'Win32' });
    Object.defineProperty(navigator, 'maxTouchPoints', { get: () => 0 });
    
    // 2. Блокируем редирект на /mobile, если он вдруг происходит
    if (window.location.pathname.startsWith('/mobile')) {
      console.log('[WA-SPOOF] Блокируем мобильный редирект, возвращаем на /');
      window.history.replaceState({}, '', '/');
      window.location.reload();
    }
    
    // 3. Сообщаем в лог, какой UA видит страница
    console.log('[WA-SPOOF] Активный UA:', navigator.userAgent);
  })();
`;

const DEFAULTS = {
  waMediaDir: '/storage/emulated/0/Android/media/com.whatsapp/WhatsApp/Media',
  minFileSizeKb: 15,
  oneColumnCss: false,
  enableWaLog: false,
  waLogPath: '/sdcard/MyEco/tmp/WA.log'
};

function esc(v) {
  return String(v || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function getExt(name) {
  const idx = name.lastIndexOf('.');
  return idx > 0 ? name.slice(idx + 1).toLowerCase() : '';
}

function normalizeLogPath(p) {
  const clean = String(p || DEFAULTS.waLogPath).trim();
  return clean.startsWith('/tmp/') ? `/sdcard/MyEco${clean}` : clean;
}

export async function init(api) {
  let cfg = await api.settings.loadPluginConfig('whatsapp', DEFAULTS);
  cfg.minFileSizeKb = Math.max(0, Number(cfg.minFileSizeKb) || 15);
  cfg.waLogPath = normalizeLogPath(cfg.waLogPath);

  let mediaItems = [];
  let activeFilter = 'all';
  let isScanning = false;
  let activeHost = null;

  async function waLog(msg) {
    if (!cfg.enableWaLog) return;
    try {
      const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
      await api.native.call('fs.appendText', {
        path: normalizeLogPath(cfg.waLogPath),
        text: `[${ts}][JS] ${msg}\n`
      });
    } catch (_) {}
  }

  function buildWebViewOptions() {
    return {
      external: false,
      desktopUa: true, // <-- Теперь это будет обработано нативным кодом!
      wideViewport: true,
      injectJs: DESKTOP_SPOOF_JS,
      injectCss: cfg.oneColumnCss ? WA_ONE_COL_CSS : '',
      logFilePath: cfg.enableWaLog ? normalizeLogPath(cfg.waLogPath) : ''
    };
  }

  async function scanWaMedia() {
    if (isScanning) return;
    isScanning = true;
    renderMediaList();

    const baseDir = (cfg.waMediaDir || DEFAULTS.waMediaDir).replace(/\/+$/, '');
    const minBytes = (Number(cfg.minFileSizeKb) || 0) * 1024;
    const found = [];
    let skippedCount = 0;

    try {
      for (const sub of SUBDIRS) {
        const subPath = `${baseDir}/${sub}`;
        const st = await api.native.call('fs.stat', { path: subPath });
        if (!st.exists || !st.isDir) continue;

        const res = await api.native.call('fs.walk', {
          path: subPath,
          includeHidden: false,
          includeDirs: false,
          maxDepth: 5,
          maxItems: 10000
        });

        for (const item of res.items || []) {
          const rel = item.path.slice(subPath.length).replace(/^\/+/, '');
          const segs = rel.split('/');
          if (segs.some((s) => s.toLowerCase() === 'sent' || s.startsWith('.'))) {
            skippedCount++;
            continue;
          }

          const ext = getExt(item.name);
          if (IGNORE_EXTS.has(ext) || item.size < minBytes) {
            skippedCount++;
            continue;
          }

          let kind = 'doc';
          if (IMAGE_EXTS.has(ext)) kind = 'image';
          else if (VIDEO_EXTS.has(ext)) kind = 'video';

          const isPrivate = segs.some((s) => s.toLowerCase() === 'private');
          const shortSub = sub.replace('WhatsApp ', '') + (isPrivate ? '/Private' : '');

          found.push({ ...item, ext, kind, shortSub, isPrivate });
        }
      }

      found.sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
      mediaItems = found;
      await waLog(`WA Media scan: found=${found.length}, skipped=${skippedCount}`);
    } catch (err) {
      await waLog(`WA Media scan ERR: ${err.message}`);
      api.native.call('system.toast', { text: 'Ошибка скана WA: ' + err.message });
    } finally {
      isScanning = false;
      renderMediaList();
    }
  }

  function renderMediaList() {
    if (!activeHost) return;
    const listEl = activeHost.querySelector('#wa-media-list');
    const countEl = activeHost.querySelector('#wa-media-count');
    if (!listEl) return;

    activeHost.querySelectorAll('[data-wa-filter]').forEach((b) => {
      b.classList.toggle('active', b.dataset.waFilter === activeFilter);
    });

    if (isScanning && mediaItems.length === 0) {
      listEl.innerHTML = `<div class="empty-state">Сканирование WA Media...</div>`;
      if (countEl) countEl.textContent = '';
      return;
    }

    const visible = activeFilter === 'all' ? mediaItems : mediaItems.filter((x) => x.kind === activeFilter);
    if (countEl) countEl.textContent = `Найдено: ${visible.length}`;
    if (visible.length === 0) {
      listEl.innerHTML = `<div class="empty-state">Файлов нет</div>`;
      return;
    }

    const imageList = visible.filter((x) => x.kind === 'image');
    listEl.innerHTML = '';
    visible.slice(0, 500).forEach((item) => {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;border-bottom:1px solid var(--border);background:var(--surface);cursor:pointer';

      const icon = item.kind === 'image' ? '🖼️' : (item.kind === 'video' ? '🎬' : '📄');
      const left = document.createElement('div');
      left.style.cssText = 'min-width:0;flex:1;display:flex;flex-direction:column;gap:3px';
      left.innerHTML = `
        <div style="font-size:13px;word-break:break-all;color:#93c5fd">${icon} ${esc(item.name)}</div>
        <div style="font-size:11px;color:var(--muted)">${esc(item.shortSub)} · ${api.format.formatSize(item.size)} · ${api.format.formatDate(item.mtime)}</div>
      `;

      const copyBtn = document.createElement('button');
      copyBtn.className = 'btn sm icon-btn';
      copyBtn.title = 'Скопировать путь на sdcard';
      copyBtn.textContent = '📋';
      copyBtn.onclick = async (e) => {
        e.stopPropagation();
        try { await navigator.clipboard.writeText(item.path); } catch (_) {}
        api.native.call('system.toast', { text: 'Путь скопирован' });
      };

      row.append(left, copyBtn);
      row.onclick = () => {
        if (item.kind === 'image' && api.viewer) {
          api.viewer.open(item, imageList);
        } else {
          api.native.call('system.openExternal', { path: item.path });
        }
      };
      listEl.appendChild(row);
    });
  }

  api.settings.registerSection({
    id: 'whatsapp',
    title: 'Плагин WhatsApp',
    order: 40,
    render: (el) => {
      el.innerHTML = `
        <div class="field-label">Папка WhatsApp Media</div>
        <input class="input" id="wa-dir" value="${esc(cfg.waMediaDir)}">
        <div class="field-label">Мин. размер файла (КБ)</div>
        <input class="input" id="wa-min-kb" type="number" min="0" value="${Number(cfg.minFileSizeKb) || 15}">
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;margin-top:4px;cursor:pointer">
          <input type="checkbox" id="wa-1col" ${cfg.oneColumnCss ? 'checked' : ''}>
          1-колоночный мобильный CSS (список чатов ↔ чат)
        </label>
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer">
          <input type="checkbox" id="wa-log-chk" ${cfg.enableWaLog ? 'checked' : ''}>
          Лог отладки (/sdcard/MyEco/tmp/WA.log)
        </label>
        <button class="btn primary btn-save-center" id="wa-save">Сохранить настройки WhatsApp</button>
        <button class="btn sm" id="wa-clear-log" style="align-self:flex-start">Очистить WA.log</button>
      `;

      el.querySelector('#wa-save').onclick = async () => {
        const next = {
          waMediaDir: el.querySelector('#wa-dir').value.trim().replace(/\/+$/, '') || DEFAULTS.waMediaDir,
          minFileSizeKb: Math.max(0, Number(el.querySelector('#wa-min-kb').value) || 0),
          oneColumnCss: el.querySelector('#wa-1col').checked,
          enableWaLog: el.querySelector('#wa-log-chk').checked,
          waLogPath: DEFAULTS.waLogPath
        };
        await api.settings.savePluginConfig('whatsapp', next);
        cfg = next;
        api.screens.updateScreenOptions('wa', { webviewOptions: buildWebViewOptions() });
        await api.native.call('system.toast', { text: 'Настройки WhatsApp сохранены' });
      };

      el.querySelector('#wa-clear-log').onclick = async () => {
        await api.native.call('fs.delete', { path: normalizeLogPath(cfg.waLogPath), recursive: false });
        await api.native.call('system.toast', { text: 'WA.log очищен' });
      };
    }
  });

  // Регистрация экрана WhatsApp
// 1. Регистрируем экран как обычно, но не будем полагаться на его автоматическое открытие
  api.screens.register({
    id: 'wa',
    title: 'WhatsApp',
    icon: '💬',
    order: 42,
    kind: 'webview',
    url: WA_URL,
    webviewOptions: buildWebViewOptions()
  });

  // 2. ДОБАВЛЯЕМ ПРЯМОЙ ВЫЗОВ ДЛЯ ДИАГНОСТИКИ
  // Добавим кнопку в настройки, которая гарантированно передаст desktopUa: true
  api.settings.registerSection({
    id: 'whatsapp_debug',
    title: 'Отладка WhatsApp',
    order: 41, // Показываем перед основным разделом
    render: (el) => {
      el.innerHTML = `
        <div style="padding: 10px; background: #20242e; border-radius: 8px; margin-bottom: 10px;">
          <div style="font-size: 13px; color: #8b949e; margin-bottom: 8px;">
            Если QR-код не появляется, нажмите кнопку ниже. Она вызовет нативный метод напрямую, минуя Core JS.
          </div>
          <button class="btn primary" id="wa-force-open">🚀 Принудительно открыть (Desktop UA)</button>
        </div>
      `;
      
      el.querySelector('#wa-force-open').onclick = async () => {
        api.native.call('system.toast', { text: 'Открываю с принудительным Desktop UA...' });
        
        // ПРЯМОЙ ВЫЗОВ НАТИВНОГО МЕТОДА
        await api.native.call('webview.open', {
          id: 'wa',
          url: WA_URL,
          hidden: false,
          darkMode: false,
          desktopUa: true, // ЖЕСТКО ЗАДАЕМ
        });
        
        // Дополнительно форсируем применение настроек, если экран уже был создан
        await api.native.call('webview.reload', { id: 'wa' });
      };
    }
  });

  // Регистрация экрана WA Медиа
  api.screens.register({
    id: 'wa_media',
    title: 'WA Медиа',
    icon: '📁',
    order: 43,
    mount: (host) => {
      activeHost = host;
      host.innerHTML = `
        <div style="display:flex;flex-direction:column;height:100vh;height:100svh">
          <div style="background:var(--surface);border-bottom:1px solid var(--border);padding:10px 54px 8px 10px;display:flex;flex-direction:column;gap:8px">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
              <span style="font-size:18px;font-weight:700">WA Медиа</span>
              <span id="wa-media-count" style="font-size:12px;color:var(--muted)"></span>
              <button class="btn sm" id="wa-media-refresh">↻ Обновить</button>
            </div>
            <div class="controls-group">
              <button class="btn sm" data-wa-filter="all">Все</button>
              <button class="btn sm" data-wa-filter="image">Фото</button>
              <button class="btn sm" data-wa-filter="video">Видео</button>
              <button class="btn sm" data-wa-filter="doc">Док.</button>
            </div>
          </div>
          <div id="wa-media-list" style="flex:1;overflow-y:auto"></div>
        </div>
      `;

      host.querySelector('#wa-media-refresh').onclick = () => scanWaMedia();
      host.querySelectorAll('[data-wa-filter]').forEach((b) => {
        b.onclick = () => {
          activeFilter = b.dataset.waFilter;
          renderMediaList();
        };
      });

      if (mediaItems.length === 0) scanWaMedia();
      else renderMediaList();
    },
    unmount: () => { activeHost = null; }
  });
}
