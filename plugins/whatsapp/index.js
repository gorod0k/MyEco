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
  waLogPath: '/sdcard/MyEco/tmp/WA.log',
  enableSync: false
};

// ========== Конфигурация БД ==========
const WA_DB_PATH = '/sdcard/MyEco/data/wa.db';
const WA_DB_ALIAS = 'wa_db';
const waLogState = { enabled: false, path: '/sdcard/MyEco/tmp/WA.log' };

// ========== ВРЕМЕННЫЙ ОГРАНИЧИТЕЛЬ ДЛЯ ТЕСТА ==========
// true — синхронизация остановится после первого запроса getMessages
// false — полная синхронизация (продакшн)
const WA_SYNC_TEST_SINGLE_BATCH = true;

// ========== SQL-схема ==========
const WA_DB_SCHEMA = `
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  from_me INTEGER NOT NULL,
  body TEXT,
  type TEXT,
  timestamp INTEGER,
  quoted_msg_id TEXT,
  has_reaction INTEGER DEFAULT 0,
  raw_json TEXT,
  created_at INTEGER DEFAULT (strftime('%s','now'))
);
CREATE INDEX IF NOT EXISTS idx_messages_chat_ts ON messages(chat_id, timestamp);
CREATE TABLE IF NOT EXISTS media (
  msg_id TEXT PRIMARY KEY,
  mime TEXT,
  size INTEGER,
  filename TEXT,
  media_type TEXT,
  width INTEGER,
  height INTEGER,
  duration INTEGER,
  created_at INTEGER DEFAULT (strftime('%s','now'))
);
`;

// ========== Вспомогательные функции ==========

async function evalWa(api, script, timeoutMs = 45000) {
  const res = await api.native.call('webview.eval', { id: 'wa', script, timeoutMs });
  return res.value;
}

async function checkWaReady(api) {
  return await evalWa(api, 'return { wpp: typeof window.WPP !== "undefined", isReady: !!(window.WPP && window.WPP.isReady), hasChat: !!(window.WPP && typeof window.WPP.chat === "object"), isFullReady: !!(window.WPP && window.WPP.isFullReady), isInjected: !!(window.WPP && window.WPP.webpack && window.WPP.webpack.isInjected) };', 10000);
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function waLog(api, level, msg) {
  if (level === 'ERROR') console.error('[WA-SYNC]', msg);
  else if (level === 'WARN') console.warn('[WA-SYNC]', msg);
  else console.log('[WA-SYNC]', msg);
  if (waLogState.enabled && api && api.native && api.native.call) {
    const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
    api.native.call('fs.appendText', { path: waLogState.path, text: `[${ts}][${level}] ${msg}\n` }).catch(() => {});
  }
}

// ========== Инициализация схемы БД ==========

async function ensureDbSchema(api) {
  try {
    await api.native.call('db.open', { alias: WA_DB_ALIAS, path: WA_DB_PATH });
    await api.native.call('db.transaction', {
      alias: WA_DB_ALIAS,
      statements: [
        { sql: "CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, from_me INTEGER NOT NULL, body TEXT, type TEXT, timestamp INTEGER, quoted_msg_id TEXT, has_reaction INTEGER DEFAULT 0, raw_json TEXT, created_at INTEGER DEFAULT (strftime('%s','now')))" },
        { sql: "CREATE INDEX IF NOT EXISTS idx_messages_chat_ts ON messages(chat_id, timestamp)" },
        { sql: "CREATE TABLE IF NOT EXISTS media (msg_id TEXT PRIMARY KEY, mime TEXT, size INTEGER, filename TEXT, media_type TEXT, width INTEGER, height INTEGER, duration INTEGER, created_at INTEGER DEFAULT (strftime('%s','now')))" }
      ]
    });
    waLog(api, 'INFO', 'Схема wa.db проверена/создана');
    return true;
  } catch (e) {
    waLog(api, 'ERROR', 'Ошибка создания схемы: ' + (e.message || e));
    return false;
  }
}

// ========== Получение последней временной метки чата ==========

async function getLastTimestamp(api, chatId) {
  try {
    const res = await api.native.call('db.query', {
      alias: WA_DB_ALIAS,
      sql: 'SELECT MAX(timestamp) as last_ts FROM messages WHERE chat_id = ?',
      params: [chatId]
    });
    if (res && res.rows && res.rows.length > 0 && res.rows[0].last_ts) {
      return res.rows[0].last_ts;
    }
  } catch (e) {
    // Чат ещё не синхронизирован
  }
  return null;
}

// ========== Получение ID сообщения по временной метке ==========

async function getMessageIdByTimestamp(api, chatId, timestamp) {
  try {
    const res = await api.native.call('db.query', {
      alias: WA_DB_ALIAS,
      sql: 'SELECT id FROM messages WHERE chat_id = ? AND timestamp = ? LIMIT 1',
      params: [chatId, timestamp]
    });
    if (res && res.rows && res.rows.length > 0) {
      return res.rows[0].id;
    }
  } catch (e) {}
  return null;
}

// ========== Сохранение сообщения в БД ==========

async function saveMessage(api, msg, chatId) {
  const id = (msg.id && msg.id._serialized) ? msg.id._serialized : String(msg.id || '');
  if (!id) return false;
  const fromMe = msg.fromMe ? 1 : 0;
  const body = msg.body || msg.caption || '';
  const type = msg.type || 'unknown';
  const timestamp = Number(msg.t) || 0;
  const quotedMsgId = msg.quotedMsgId || null;
  const hasReaction = msg.hasReaction ? 1 : 0;
  const rawJson = JSON.stringify(msg);
  try {
    await api.native.call('db.execute', {
      alias: WA_DB_ALIAS,
      sql: "INSERT OR IGNORE INTO messages (id, chat_id, from_me, body, type, timestamp, quoted_msg_id, has_reaction, raw_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      params: [id, chatId, fromMe, body, type, timestamp, quotedMsgId, hasReaction, rawJson]
    });
    if ((msg.hasMedia || msg.mediaData) && (type === 'image' || type === 'video' || type === 'document' || type === 'audio')) {
      const md = msg.mediaData || {};
      await api.native.call('db.execute', {
        alias: WA_DB_ALIAS,
        sql: "INSERT OR IGNORE INTO media (msg_id, mime, size, filename, media_type, width, height, duration) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        params: [id, msg.mimetype || md.mimetype || null, msg.size || md.size || null, msg.filename || md.filename || null, type, msg.width || md.width || null, msg.height || md.height || null, msg.duration || md.duration || null]
      });
    }
    return true;
  } catch (e) {
    waLog(api, 'ERROR', `Ошибка сохранения ${id}: ${e.message || e}`);
    return false;
  }
}

// ========== Синхронизация одного чата ==========

function buildGetMessagesScript(chatId, opts) {
  return "var raw = await WPP.chat.getMessages(" + JSON.stringify(chatId) + ", " + JSON.stringify(opts) + ");" +
    "if (!Array.isArray(raw)) return [];" +
    "return raw.map(function(m) {" +
    "var id = (m && m.id && m.id._serialized) ? m.id._serialized : String((m && m.id) || '');" +
    "var isTxt = !!(m && (m.type === 'chat' || m.type === 'revoked'));" +
    "var b = (m && (m.body || m.caption)) || '';" +
    "if (!isTxt && typeof b === 'string' && b.length > 500) b = '';" +
    "var md = (m && m.mediaData) || null;" +
    "var q = null;" +
    "if (m && m.quotedMsgId) q = (typeof m.quotedMsgId === 'object' && m.quotedMsgId._serialized) ? m.quotedMsgId._serialized : String(m.quotedMsgId);" +
    "return { id: { _serialized: id }, fromMe: !!(m && m.fromMe), body: typeof b === 'string' ? b : '', caption: (m && typeof m.caption === 'string') ? m.caption : '', type: (m && m.type) || 'unknown', t: (m && Number(m.t)) || 0, quotedMsgId: q, hasReaction: !!(m && m.hasReaction), mimetype: (m && m.mimetype) || (md && md.mimetype) || null, size: (m && m.size) || (md && md.size) || null, filename: (m && m.filename) || (md && md.filename) || null, width: (m && m.width) || (md && md.width) || null, height: (m && m.height) || (md && md.height) || null, duration: (m && m.duration) || (md && md.duration) || null, hasMedia: !!md };" +
    "});";
}

async function syncChat(api, chatId) {
  const lastTs = await getLastTimestamp(api, chatId);
  const seenIds = new Set();
  let messages = [];
  let batchCount = 0;
  if (lastTs === null) {
    waLog(api, "INFO", "[" + chatId + "] История отсутствует, импорт сообщений...");
    let beforeId = null;
    while (true) {
      const opts = { count: 100 };
      if (beforeId) { opts.direction = "before"; opts.id = beforeId; }
      const batch = await evalWa(api, buildGetMessagesScript(chatId, opts), 25000);
      if (!Array.isArray(batch)) { waLog(api, "ERROR", "[" + chatId + "] Некорректный ответ getMessages: " + typeof batch); break; }
      batchCount++;
      let newInBatch = 0;
      let oldest = null;
      for (const m of batch) {
        const mid = m && m.id && m.id._serialized;
        if (!mid || seenIds.has(mid)) continue;
        seenIds.add(mid);
        messages.push(m);
        newInBatch++;
        if (!oldest || (Number(m.t) || 0) < (Number(oldest.t) || 0)) oldest = m;
      }
      waLog(api, "INFO", "[" + chatId + "] Батч #" + batchCount + ": получено " + batch.length + ", новых " + newInBatch);
      if (WA_SYNC_TEST_SINGLE_BATCH) break;
      if (batch.length < 100 || newInBatch === 0 || !oldest) break;
      beforeId = oldest.id._serialized;
      await sleep(1500);
    }
    waLog(api, "INFO", "[" + chatId + "] Получено " + messages.length + " сообщений (" + batchCount + " батчей)");
  } else {
    const lastMsgId = await getMessageIdByTimestamp(api, chatId, lastTs);
    if (!lastMsgId) { waLog(api, "WARN", "[" + chatId + "] Не найден ID для timestamp " + lastTs + ", пропуск"); return { added: 0, total: 0 }; }
    waLog(api, "INFO", "[" + chatId + "] Инкрементальная синхронизация после " + lastTs + "...");
    let afterId = lastMsgId;
    while (true) {
      const batch = await evalWa(api, buildGetMessagesScript(chatId, { count: 100, direction: "after", id: afterId }), 25000);
      if (!Array.isArray(batch)) { waLog(api, "ERROR", "[" + chatId + "] Некорректный ответ getMessages: " + typeof batch); break; }
      batchCount++;
      let newInBatch = 0;
      let newest = null;
      for (const m of batch) {
        const mid = m && m.id && m.id._serialized;
        if (!mid || seenIds.has(mid)) continue;
        seenIds.add(mid);
        messages.push(m);
        newInBatch++;
        if (!newest || (Number(m.t) || 0) > (Number(newest.t) || 0)) newest = m;
      }
      waLog(api, "INFO", "[" + chatId + "] Батч #" + batchCount + ": получено " + batch.length + ", новых " + newInBatch);
      if (WA_SYNC_TEST_SINGLE_BATCH) break;
      if (batch.length < 100 || newInBatch === 0 || !newest) break;
      afterId = newest.id._serialized;
      await sleep(1500);
    }
    waLog(api, "INFO", "[" + chatId + "] Получено " + messages.length + " новых сообщений");
  }
  let added = 0;
  for (const msg of messages) { if (await saveMessage(api, msg, chatId)) added++; }
  waLog(api, "INFO", "[" + chatId + "] Сохранено: " + added + " из " + messages.length);
  return { added, total: messages.length };
}

// ========== Синхронизация всех чатов ==========

async function syncAllChats(api) {
  const schemaOk = await ensureDbSchema(api);
  if (!schemaOk) {
    waLog(api, 'ERROR', 'Схема БД не создана, синхронизация отменена');
    return;
  }

  let ready = await checkWaReady(api);
  for (let i = 0; i < 30 && (!ready || !ready.isReady); i++) { await sleep(500); ready = await checkWaReady(api); }
  if (!ready || !ready.isReady) { waLog(api, 'ERROR', 'WPP не готов во вкладке wa: ' + JSON.stringify(ready)); return; }
  const chats = await evalWa(api, 'return (await WPP.chat.list()).map(function(c){ return { id: { _serialized: (c.id && c.id._serialized) ? c.id._serialized : String(c.id) } }; });', 30000);
  waLog(api, 'INFO', `Найдено чатов: ${chats.length}`);

  let totalAdded = 0;
  let totalChats = 0;

  for (const chat of chats) {
    const chatId = chat.id?._serialized || String(chat.id);
    if (!chatId) continue;

    try {
      const res = await syncChat(api, chatId);
      totalAdded += res.added || 0;
      totalChats++;

// === ВРЕМЕННЫЙ ОГРАНИЧИТЕЛЬ ДЛЯ ТЕСТА ===
      if (WA_SYNC_TEST_SINGLE_BATCH) {
        waLog(api, 'INFO', `[TEST] Синхронизация остановлена после первого чата (${chatId}), добавлено=${res.added}`);
        break;
      }
      // ==========================================
      
    } catch (e) {
      waLog(api, 'ERROR', `[${chatId}] Ошибка синхронизации: ${e.message || e}`);
    }

    // Задержка между чатами
    await sleep(2000);
  }

  waLog(api, 'INFO', `Синхронизация завершена: чатов=${totalChats}, сообщений добавлено=${totalAdded}`);
  return { totalChats, totalAdded };
}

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
  waLogState.enabled = Boolean(cfg.enableWaLog);
  waLogState.path = cfg.waLogPath;

  function buildWebViewOptions() {
    return {
      external: false,
      desktopUa: true,
      enableNativeBridge: false,
      wideViewport: true,
      injectOrigins: ['https://web.whatsapp.com'],
      injectJsPaths: ['/sdcard/MyEco/plugins/whatsapp/wppconnect-wa.js'],
      injectAt: 'pageFinished',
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
        <button class="btn primary btn-save-center" id="wa-sync">Синхронизировать всё</button>
      `;

      el.querySelector('#wa-sync').onclick = async () => {
        const btn = el.querySelector('#wa-sync');
        btn.disabled = true;
        btn.textContent = 'Синхронизация...';
        try {
          await syncAllChats(api);
          await api.native.call('system.toast', { text: 'Синхронизация завершена' });
        } catch (e) {
          await api.native.call('system.toast', { text: 'Ошибка: ' + (e.message || e) });
        } finally {
          btn.disabled = false;
          btn.textContent = 'Синхронизировать всё';
        }
      };
            
      el.querySelector('#wa-save').onclick = async () => {
        const next = {
          oneColumnCss: el.querySelector('#wa-1col').checked,
          enableWaLog: el.querySelector('#wa-log-chk').checked,
          waLogPath: DEFAULTS.waLogPath
        };
        await api.settings.savePluginConfig('whatsapp', next);
        cfg = next;
        waLogState.enabled = Boolean(cfg.enableWaLog);
        waLogState.path = normalizeLogPath(cfg.waLogPath);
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
