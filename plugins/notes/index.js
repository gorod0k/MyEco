export const order = 35;

export const NOTES_DEFAULTS = {
  dbPath: '/sdcard/MyEco/data/notes.sqlite',
  exportDir: '/sdcard/MyEco/data/export',
  backupDir: '/sdcard/MyEco/data/backups_inc',
  DARK_MODE: false,
  PRELOAD_NOTES: true,
  START_WITH_DASHBOARD: true,
  SAVE_DEBOUNCE_MS: 5000,
  SEARCH_LIMIT: 10,
  REVIEW_MIN_LENGTH: 50,
  QUOTES_DELIMITER: '/\\r?\\n\\s*%%%\\s*(?:\\r?\\n|$)/',
  ALLOWED_TAGS: ['H1', 'H2', 'H3', 'BR', 'DIV', 'HR', 'B', 'STRONG', 'UL', 'LI'],
  IMPORT_ALLOWED_TYPES: ['text/plain', 'text/markdown', '.md', '.txt'],
  SYS_FOLDERS: { PROJECTS: 'ПРОЕКТЫ', ARCHIVE: 'АРХИВ', INBOX: '[INBOX]' },
  HIGHLIGHTS_CONF: {
    HASHTAG_REGEX: '(?<=^|\\s)#[a-zA-Zа-яА-ЯёЁ0-9_]+',
    COMMENT_MARKER: '::',
    LINE_MARKER: '^\\s*(!|~~|~|\\(\\+\\)|\\+|\\?|\\(-\\)|>)\\s'
  },
  GESTURE_CONF: {
    DOUBLE_TAP_ACTION: 'select',
    DOUBLE_TAP_DELAY: 300,
    MAX_TAP_Y_DELTA: 20,
    MAX_SWIPE_Y_DELTA: 50,
    EDGE_ZONE_PX: 150,
    TRIGGER_ZONE_RATIO: 0.4,
    MIN_SWIPE_DISTANCE: 60,
    TAP_MOVE_TOLERANCE: 10,
    INTERACTIVE_ELEMENTS: 'button, a, input, textarea, .nav-item, .toc-item, .search-item, .dash-item, [data-type]'
  },
  HOTKEYS: {
    'ctrl+s': { action: 'save' },
    'alt+n': { action: 'newNote' },
    'alt+q': { action: 'newQuote' },
    'alt+delete': { action: 'delete' },
    'arrowleft': { action: 'toggleLeft' },
    'arrowright': { action: 'toggleRight' },
    'escape': { action: 'escape' }
  }
};

export async function init(api) {
  let cfg = await api.settings.loadPluginConfig('notes', NOTES_DEFAULTS);
  const notesUrl = 'https://app.local/plugins/notes/index.html';

  const dbEx = await api.native.call('fs.exists', { path: cfg.dbPath });
  if (!dbEx.exists) {
    console.error(`[NOTES_ERR] База notes.sqlite не найдена: ${cfg.dbPath}`);
    api.native.call('system.toast', { text: `Notes БД не найдена: ${cfg.dbPath}` });
  }

  api.settings.registerSection({
    id: 'notes',
    title: 'Плагин Заметки',
    order: 25,
    render: async (el) => {
      const st = await api.native.call('fs.exists', { path: cfg.dbPath });
      el.innerHTML = `
        <div class="field-label">База данных (notes.sqlite) ${st.exists ? '✓' : '⚠ НЕ НАЙДЕНА'}</div>
        <input class="input" id="notes-db" value="${esc(cfg.dbPath)}">
        <div class="field-label">Папка экспорта</div>
        <input class="input" id="notes-export" value="${esc(cfg.exportDir)}">
        <div class="field-label">Папка инкрементальных бэкапов</div>
        <input class="input" id="notes-backup" value="${esc(cfg.backupDir)}">
        <div class="field-label">Задержка автосохранения (мс)</div>
        <input class="input" id="notes-debounce" type="number" value="${Number(cfg.SAVE_DEBOUNCE_MS) || 5000}">
        <div class="field-label">Лимит результатов поиска</div>
        <input class="input" id="notes-limit" type="number" value="${Number(cfg.SEARCH_LIMIT) || 10}">
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;margin-top:4px">
          <input type="checkbox" id="notes-dark" ${cfg.DARK_MODE ? 'checked' : ''}>
          Темная тема WebView (нативная)
        </label>
        <label style="display:flex;align-items:center;gap:8px;font-size:13px">
          <input type="checkbox" id="notes-preload" ${cfg.PRELOAD_NOTES !== false ? 'checked' : ''}>
          Предзагружать вкладку Заметок в фоне
        </label>
        <label style="display:flex;align-items:center;gap:8px;font-size:13px">
          <input type="checkbox" id="notes-dash" ${cfg.START_WITH_DASHBOARD ? 'checked' : ''}>
          Открывать Дашборд при старте
        </label>
        <button class="btn primary btn-save-center" id="notes-save">Сохранить настройки Заметок</button>
      `;

      el.querySelector('#notes-save').onclick = async () => {
        const latest = await api.settings.loadPluginConfig('notes', NOTES_DEFAULTS);
        const darkEnabled = el.querySelector('#notes-dark').checked;
        const next = {
          ...latest,
          dbPath: el.querySelector('#notes-db').value.trim(),
          exportDir: el.querySelector('#notes-export').value.trim().replace(/\/+$/, ''),
          backupDir: el.querySelector('#notes-backup').value.trim().replace(/\/+$/, ''),
          SAVE_DEBOUNCE_MS: Math.max(500, Number(el.querySelector('#notes-debounce').value) || 5000),
          SEARCH_LIMIT: Math.max(1, Number(el.querySelector('#notes-limit').value) || 10),
          DARK_MODE: darkEnabled,
          PRELOAD_NOTES: el.querySelector('#notes-preload').checked,
          START_WITH_DASHBOARD: el.querySelector('#notes-dash').checked
        };
        await api.settings.savePluginConfig('notes', next);
        cfg = next;
        api.screens.updateScreenOptions('notes', { darkMode: darkEnabled });
        await api.native.call('webview.setDarkMode', { id: 'notes', enabled: darkEnabled });
        await api.native.call('system.toast', { text: 'Настройки Заметок сохранены' });
        await api.native.call('webview.reload', { id: 'notes' });
      };
    }
  });

  api.screens.register({
    id: 'notes',
    title: 'Заметки',
    icon: '📝',
    order: 40,
    kind: 'webview',
    url: notesUrl,
    darkMode: Boolean(cfg.DARK_MODE)
  });

  // Фоновый предпрогрев вкладки Notes после старта основного интерфейса
  if (dbEx.exists && cfg.PRELOAD_NOTES !== false) {
    setTimeout(() => {
      api.native.call('webview.open', {
        id: 'notes',
        url: notesUrl,
        hidden: true,
        darkMode: Boolean(cfg.DARK_MODE)
      }).catch(() => {});
    }, 900);
  }
}

function esc(v) {
  return String(v || '').replace(/"/g, '&quot;');
}
