const FALLBACK = {
  dbPath: '/sdcard/MyEco/data/notes.sqlite',
  exportDir: '/sdcard/MyEco/data/export',
  backupDir: '/sdcard/MyEco/data/backups_inc',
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

let loaded = { ...FALLBACK };
try {
  const appCfg = await window.Native.call('config.get');
  const sPath = `${appCfg.pluginsPath}/notes/settings.json`;
  const ex = await window.Native.call('fs.exists', { path: sPath });
  if (ex.exists) {
    const res = await window.Native.call('fs.readText', { path: sPath });
    loaded = { ...FALLBACK, ...JSON.parse(res.text || '{}') };
  }
} catch (err) {
  console.error('Notes config load error:', err);
}

export const NOTES_PATHS = {
  dbPath: loaded.dbPath,
  exportDir: loaded.exportDir,
  backupDir: loaded.backupDir
};

export const CONFIG = {
  ENABLE_ERUDA: false,
  SAVE_DEBOUNCE_MS: loaded.SAVE_DEBOUNCE_MS,
  ALLOWED_TAGS: loaded.ALLOWED_TAGS,
  QUOTES_DELIMITER: loaded.QUOTES_DELIMITER,
  IMPORT_ALLOWED_TYPES: loaded.IMPORT_ALLOWED_TYPES,
  START_WITH_DASHBOARD: loaded.START_WITH_DASHBOARD,
  SEARCH_LIMIT: loaded.SEARCH_LIMIT,
  REVIEW_MIN_LENGTH: loaded.REVIEW_MIN_LENGTH
};

export const SYS_FOLDERS = loaded.SYS_FOLDERS;

export const HIGHLIGHTS_CONF = {
  HASHTAG_REGEX: loaded.HIGHLIGHTS_CONF.HASHTAG_REGEX,
  COMMENT_MARKER: loaded.HIGHLIGHTS_CONF.COMMENT_MARKER,
  LINE_MARKER: loaded.HIGHLIGHTS_CONF.LINE_MARKER instanceof RegExp
    ? loaded.HIGHLIGHTS_CONF.LINE_MARKER
    : new RegExp(loaded.HIGHLIGHTS_CONF.LINE_MARKER)
};

export const GESTURE_CONF = loaded.GESTURE_CONF;
export const HOTKEYS = loaded.HOTKEYS;
