export const order = 42;

const WA_URL = 'https://web.whatsapp.com';

const WA_ONE_COL_CSS = `
@media (max-width: 760px) {
  #app, #app > div, #app > div > div { min-width: 0 !important; max-width: 100vw !important; }
  #side { width: 100vw !important; max-width: 100vw !important; min-width: 0 !important; flex: 1 1 100% !important; }
  body.wa-chat-open #side { display: none !important; }
  body:not(.wa-chat-open) #main { display: none !important; }
  body.wa-chat-open #main { width: 100vw !important; max-width: 100vw !important; min-width: 0 !important; flex: 1 1 100% !important; }
}
`;

const DEFAULTS = {
  oneColumnCss: false,
  enableWaLog: false,
  waLogPath: '/sdcard/MyEco/tmp/WA.log',
  waMediaSaveDir: '/sdcard/MyEco/data/wa_media',
  enableSync: false
};

// ========== Конфигурация БД ==========
const WA_DB_PATH = '/sdcard/MyEco/data/wa.db';
const WA_DB_ALIAS = 'wa_db';
const waLogState = { enabled: false, path: '/sdcard/MyEco/tmp/WA.log' };

const MEDIA_TYPES = new Set(['image', 'video', 'document', 'audio', 'ptt']);

// ========== Вспомогательные функции ==========

async function evalWa(api, script, timeoutMs = 45000) {
  const res = await api.native.call('webview.eval', { id: 'wa', script, timeoutMs });
  return res.value;
}

async function checkWaReady(api) {
  return await evalWa(
    api,
    'return { wpp: typeof window.WPP !== "undefined", isReady: !!(window.WPP && window.WPP.isReady), hasChat: !!(window.WPP && typeof window.WPP.chat === "object"), isFullReady: !!(window.WPP && window.WPP.isFullReady), isInjected: !!(window.WPP && window.WPP.webpack && window.WPP.webpack.isInjected) };',
    10000
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomDelay(minMs, maxMs) {
  return sleep(Math.round(minMs + Math.random() * (maxMs - minMs)));
}

function waLog(api, level, msg) {
  if (level === 'ERROR') console.error('[WA-SYNC]', msg);
  else if (level === 'WARN') console.warn('[WA-SYNC]', msg);
  else console.log('[WA-SYNC]', msg);
  if (waLogState.enabled && api?.native?.call) {
    const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
    api.native.call('fs.appendText', {
      path: waLogState.path,
      text: `[${ts}][${level}] ${msg}\n`
    }).catch(() => {});
  }
}

// ========== Инициализация схемы БД ==========

async function ensureDbSchema(api) {
  try {
    await api.native.call('db.open', { alias: WA_DB_ALIAS, path: WA_DB_PATH });
    await api.native.call('db.transaction', {
      alias: WA_DB_ALIAS,
      statements: [
        {
          sql: `CREATE TABLE IF NOT EXISTS chats (
            id TEXT PRIMARY KEY,
            type TEXT NOT NULL,
            phone TEXT,
            lid TEXT,
            pn_jid TEXT,
            name TEXT,
            pushname TEXT,
            last_msg_ts INTEGER DEFAULT 0,
            synced_at INTEGER DEFAULT 0
          )`
        },
        {
          sql: `CREATE TABLE IF NOT EXISTS messages (
            id TEXT PRIMARY KEY,
            chat_id TEXT NOT NULL,
            from_me INTEGER NOT NULL,
            author TEXT,
            body TEXT,
            type TEXT,
            timestamp INTEGER,
            quoted_msg_id TEXT,
            has_reaction INTEGER DEFAULT 0,
            raw_json TEXT,
            created_at INTEGER DEFAULT (strftime('%s','now'))
          )`
        },
        { sql: 'CREATE INDEX IF NOT EXISTS idx_messages_chat_ts ON messages(chat_id, timestamp)' },
        {
          sql: `CREATE TABLE IF NOT EXISTS media (
            msg_id TEXT PRIMARY KEY,
            mime TEXT,
            size INTEGER,
            filename TEXT,
            media_type TEXT,
            width INTEGER,
            height INTEGER,
            duration INTEGER,
            created_at INTEGER DEFAULT (strftime('%s','now'))
          )`
        }
      ]
    });

    // Миграция существующей таблицы messages (добавление колонки author, если была создана раньше)
    const colsRes = await api.native.call('db.query', {
      alias: WA_DB_ALIAS,
      sql: 'PRAGMA table_info(messages)'
    });
    const colNames = new Set((colsRes.rows || []).map((r) => r.name));
    if (!colNames.has('author')) {
      await api.native.call('db.execute', {
        alias: WA_DB_ALIAS,
        sql: 'ALTER TABLE messages ADD COLUMN author TEXT'
      });
    }

    waLog(api, 'INFO', 'Схема wa.db (chats, messages, media) проверена');
    return true;
  } catch (e) {
    waLog(api, 'ERROR', 'Ошибка создания схемы: ' + (e.message || e));
    return false;
  }
}

// ========== Разрешение и сохранение чатов (@lid -> phone/name) ==========

function getChatType(chatId) {
  if (chatId.endsWith('@g.us')) return 'group';
  if (chatId.endsWith('@lid')) return 'lid';
  if (chatId.endsWith('@c.us')) return 'user';
  if (chatId === 'status@broadcast') return 'broadcast';
  if (chatId.endsWith('@newsletter')) return 'newsletter';
  return 'other';
}

async function loadExistingChatsMap(api) {
  const res = await api.native.call('db.query', {
    alias: WA_DB_ALIAS,
    sql: 'SELECT id, phone, lid, name FROM chats'
  });
  const map = new Map();
  for (const r of res.rows || []) map.set(r.id, r);
  return map;
}

async function resolveAndSaveChats(api, wppChats) {
  const existingMap = await loadExistingChatsMap(api);
  const toResolve = [];

  for (const c of wppChats) {
    const type = getChatType(c.id);
    if (type !== 'lid' && type !== 'user') continue;
    const prev = existingMap.get(c.id);
    const needPhone = type === 'lid' && (!prev || !prev.phone);
    const needName = !prev || !prev.name;
    if (needPhone || needName) {
      toResolve.push(c.id);
    }
  }

  const resolvedMap = new Map();
  if (toResolve.length > 0) {
    waLog(api, 'INFO', `Разрешение контактов (@lid/phone/name) через getPnLidEntry: ${toResolve.length} шт.`);
    const chunkSize = 20;
    for (let i = 0; i < toResolve.length; i += chunkSize) {
      const chunk = toResolve.slice(i, i + chunkSize);
      const res = await evalWa(
        api,
        `
        var ids = ${JSON.stringify(chunk)};
        var out = {};
        for (var i = 0; i < ids.length; i++) {
          var id = ids[i];
          try {
            var entry = await WPP.contact.getPnLidEntry(id);
            if (entry) {
              out[id] = {
                lid: entry.lid && entry.lid._serialized ? entry.lid._serialized : null,
                phone: entry.phoneNumber && entry.phoneNumber.id ? String(entry.phoneNumber.id) : null,
                pnJid: entry.phoneNumber && entry.phoneNumber._serialized ? entry.phoneNumber._serialized : null,
                name: entry.contact ? (entry.contact.name || entry.contact.verifiedName || entry.contact.shortName || entry.contact.pushname || null) : null,
                pushname: entry.contact ? (entry.contact.pushname || null) : null
              };
            }
          } catch (e) {}
        }
        return out;
        `,
        30000
      );
      if (res && typeof res === 'object') {
        for (const [k, v] of Object.entries(res)) resolvedMap.set(k, v);
      }
      if (i + chunkSize < toResolve.length) await sleep(150);
    }
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const statements = [];
  for (const c of wppChats) {
    const type = getChatType(c.id);
    if (type === 'broadcast' || type === 'newsletter') continue;

    const r = resolvedMap.get(c.id);
    const prev = existingMap.get(c.id);

    const phone = r?.phone || prev?.phone || (type === 'user' ? c.id.split('@')[0] : null);
    const lid = r?.lid || prev?.lid || (type === 'lid' ? c.id : null);
    const pnJid = r?.pnJid || (phone ? `${phone}@c.us` : null);
    const name = r?.name || c.name || prev?.name || null;
    const pushname = r?.pushname || null;

    statements.push({
      sql: `INSERT INTO chats (id, type, phone, lid, pn_jid, name, pushname, last_msg_ts, synced_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              type = excluded.type,
              phone = COALESCE(excluded.phone, chats.phone),
              lid = COALESCE(excluded.lid, chats.lid),
              pn_jid = COALESCE(excluded.pn_jid, chats.pn_jid),
              name = COALESCE(excluded.name, chats.name),
              pushname = COALESCE(excluded.pushname, chats.pushname),
              last_msg_ts = MAX(chats.last_msg_ts, excluded.last_msg_ts),
              synced_at = excluded.synced_at`,
      params: [c.id, type, phone, lid, pnJid, name, pushname, c.t || 0, nowSec]
    });
  }

  for (let i = 0; i < statements.length; i += 200) {
    await api.native.call('db.transaction', {
      alias: WA_DB_ALIAS,
      statements: statements.slice(i, i + 200)
    });
  }
}

// ========== Получение последней метки и ID ==========

async function getLastTimestampsMap(api) {
  const res = await api.native.call('db.query', {
    alias: WA_DB_ALIAS,
    sql: 'SELECT chat_id, MAX(timestamp) as last_ts FROM messages GROUP BY chat_id'
  });
  const map = new Map();
  for (const r of res.rows || []) {
    if (r.last_ts != null) map.set(r.chat_id, Number(r.last_ts));
  }
  return map;
}

async function getMessageIdByTimestamp(api, chatId, timestamp) {
  try {
    const res = await api.native.call('db.query', {
      alias: WA_DB_ALIAS,
      sql: 'SELECT id FROM messages WHERE chat_id = ? AND timestamp = ? LIMIT 1',
      params: [chatId, timestamp]
    });
    if (res?.rows?.length > 0) return res.rows[0].id;
  } catch (_) {}
  return null;
}

// ========== Пакетное сохранение сообщений в БД ==========

async function saveMessagesBatch(api, messages, chatId) {
  if (!messages.length) return 0;
  const statements = [];
  let count = 0;

  for (const msg of messages) {
    const id = msg.id?._serialized ? msg.id._serialized : String(msg.id || '');
    if (!id) continue;
    const fromMe = msg.fromMe ? 1 : 0;
    const author = msg.author || null;
    const body = msg.body || msg.caption || '';
    const type = msg.type || 'unknown';
    const timestamp = Number(msg.t) || 0;
    const quotedMsgId = msg.quotedMsgId || null;
    const hasReaction = msg.hasReaction ? 1 : 0;

    statements.push({
      sql: `INSERT OR IGNORE INTO messages
            (id, chat_id, from_me, author, body, type, timestamp, quoted_msg_id, has_reaction, raw_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      params: [id, chatId, fromMe, author, body, type, timestamp, quotedMsgId, hasReaction]
    });
    count++;

    if ((msg.hasMedia || msg.mediaData) && MEDIA_TYPES.has(type)) {
      statements.push({
        sql: `INSERT OR IGNORE INTO media (msg_id, mime, size, filename, media_type, width, height, duration)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          id,
          msg.mimetype || null,
          msg.size || null,
          msg.filename || null,
          type,
          msg.width || null,
          msg.height || null,
          msg.duration || null
        ]
      });
    }
  }

  for (let i = 0; i < statements.length; i += 200) {
    await api.native.call('db.transaction', {
      alias: WA_DB_ALIAS,
      statements: statements.slice(i, i + 200)
    });
  }
  return count;
}

// ========== Синхронизация одного чата ==========

function buildGetMessagesScript(chatId, opts) {
  return 'function sg(o,k){try{return o?o[k]:undefined;}catch(e){return undefined;}}' +
    'var raw = await WPP.chat.getMessages(' + JSON.stringify(chatId) + ', ' + JSON.stringify(opts) + ');' +
    'if (!Array.isArray(raw)) return [];' +
    'var out = [];' +
    'for (var i = 0; i < raw.length; i++) { try {' +
    'var m = raw[i]; if (!m) continue;' +
    'var rid = sg(m, "id"); var id = (rid && sg(rid, "_serialized")) ? sg(rid, "_serialized") : String(rid || ""); if (!id) continue;' +
    'var tp = String(sg(m, "type") || "unknown"); var isT = (tp === "chat" || tp === "revoked");' +
    'var b = sg(m, "body") || sg(m, "caption") || ""; if (!isT && typeof b === "string" && b.length > 500) b = "";' +
    'var md = sg(m, "mediaData"); var qr = sg(m, "quotedMsgId");' +
    'var q = qr ? ((typeof qr === "object" && sg(qr, "_serialized")) ? sg(qr, "_serialized") : String(qr)) : null;' +
    'var au = sg(m, "author");' +
    'var author = au ? ((typeof au === "object" && sg(au, "_serialized")) ? sg(au, "_serialized") : String(au)) : null;' +
    'out.push({ id: { _serialized: id }, fromMe: !!sg(m, "fromMe"), author: author, body: typeof b === "string" ? b : "", caption: typeof sg(m, "caption") === "string" ? sg(m, "caption") : "", type: tp, t: Number(sg(m, "t")) || 0, quotedMsgId: q, hasReaction: !!sg(m, "hasReaction"), mimetype: sg(m, "mimetype") || sg(md, "mimetype") || null, size: sg(m, "size") || sg(md, "size") || null, filename: sg(m, "filename") || sg(md, "filename") || null, width: sg(m, "width") || sg(md, "width") || null, height: sg(m, "height") || sg(md, "height") || null, duration: sg(m, "duration") || sg(md, "duration") || null, hasMedia: !!md });' +
    '} catch (e) {} } return out;';
}

async function syncChat(api, chatId, lastTs) {
  const seenIds = new Set();
  const messages = [];
  let batchCount = 0;

  if (lastTs === null) {
    waLog(api, 'INFO', `[${chatId}] Первичная загрузка истории...`);
    let beforeId = null;
    while (true) {
      const opts = { count: 100 };
      if (beforeId) {
        opts.direction = 'before';
        opts.id = beforeId;
      }
      const batch = await evalWa(api, buildGetMessagesScript(chatId, opts), 30000);
      if (!Array.isArray(batch)) {
        waLog(api, 'ERROR', `[${chatId}] Некорректный ответ getMessages: ${typeof batch}`);
        break;
      }
      batchCount++;
      let newInBatch = 0;
      let oldest = null;
      for (const m of batch) {
        const mid = m?.id?._serialized;
        if (!mid || seenIds.has(mid)) continue;
        seenIds.add(mid);
        messages.push(m);
        newInBatch++;
        if (!oldest || (Number(m.t) || 0) < (Number(oldest.t) || 0)) oldest = m;
      }
      waLog(api, 'INFO', `[${chatId}] Батч #${batchCount}: получено ${batch.length}, новых ${newInBatch}`);
      if (batch.length < 100 || newInBatch === 0 || !oldest) break;
      beforeId = oldest.id._serialized;
      await randomDelay(1200, 2500);
    }
  } else {
    const lastMsgId = await getMessageIdByTimestamp(api, chatId, lastTs);
    if (!lastMsgId) {
      waLog(api, 'WARN', `[${chatId}] Не найден ID для timestamp ${lastTs}, пропуск`);
      return { added: 0, total: 0, touchedServer: false };
    }
    waLog(api, 'INFO', `[${chatId}] Дозагрузка после ${lastTs}...`);
    let afterId = lastMsgId;
    while (true) {
      const batch = await evalWa(
        api,
        buildGetMessagesScript(chatId, { count: 100, direction: 'after', id: afterId }),
        30000
      );
      if (!Array.isArray(batch)) {
        waLog(api, 'ERROR', `[${chatId}] Некорректный ответ getMessages: ${typeof batch}`);
        break;
      }
      batchCount++;
      let newInBatch = 0;
      let newest = null;
      for (const m of batch) {
        const mid = m?.id?._serialized;
        if (!mid || seenIds.has(mid)) continue;
        seenIds.add(mid);
        messages.push(m);
        newInBatch++;
        if (!newest || (Number(m.t) || 0) > (Number(newest.t) || 0)) newest = m;
      }
      waLog(api, 'INFO', `[${chatId}] Батч #${batchCount}: получено ${batch.length}, новых ${newInBatch}`);
      if (batch.length < 100 || newInBatch === 0 || !newest) break;
      afterId = newest.id._serialized;
      await randomDelay(1200, 2500);
    }
  }

  const saved = await saveMessagesBatch(api, messages, chatId);
  if (saved > 0) {
    waLog(api, 'INFO', `[${chatId}] Сохранено в БД: ${saved} (батчей: ${batchCount})`);
  }
  return { added: saved, total: messages.length, touchedServer: true };
}

// ========== Синхронизация всех чатов ==========

async function syncAllChats(api) {
  const schemaOk = await ensureDbSchema(api);
  if (!schemaOk) {
    waLog(api, 'ERROR', 'Схема БД не создана, синхронизация отменена');
    return;
  }

  let ready = await checkWaReady(api);
  for (let i = 0; i < 30 && (!ready || !ready.isReady); i++) {
    await sleep(500);
    ready = await checkWaReady(api);
  }
  if (!ready || !ready.isReady) {
    waLog(api, 'ERROR', 'WPP не готов во вкладке wa: ' + JSON.stringify(ready));
    return;
  }

  const rawChats = await evalWa(
    api,
    `
    var list = await WPP.chat.list();
    return list.map(function(c) {
      var id = (c.id && c.id._serialized) ? c.id._serialized : String(c.id || '');
      return {
        id: id,
        t: Number(c.t) || 0,
        name: typeof c.name === 'string' ? c.name : (typeof c.formattedTitle === 'string' ? c.formattedTitle : '')
      };
    });
    `,
    30000
  );

  const chats = (rawChats || []).filter(
    (c) => c.id && c.id !== 'status@broadcast' && !c.id.endsWith('@newsletter')
  );
  waLog(api, 'INFO', `Найдено чатов (без status/каналов): ${chats.length}`);

  await resolveAndSaveChats(api, chats);
  const lastTsMap = await getLastTimestampsMap(api);

  let totalAdded = 0;
  let totalChats = 0;
  let skippedUpToDate = 0;
  let serverChatStreak = 0;

  for (const chat of chats) {
    const chatId = chat.id;
    const lastTs = lastTsMap.has(chatId) ? lastTsMap.get(chatId) : null;

    // Если в чате нет сообщений новее уже сохраненных — не дергаем getMessages вообще
    if (lastTs !== null && chat.t > 0 && chat.t <= lastTs) {
      skippedUpToDate++;
      continue;
    }

    try {
      const res = await syncChat(api, chatId, lastTs);
      totalAdded += res.added || 0;
      totalChats++;

      if (res.touchedServer) {
        serverChatStreak++;
        if (serverChatStreak % 15 === 0) {
          waLog(api, 'INFO', `Пауза охлаждения после ${serverChatStreak} активных чатов...`);
          await randomDelay(4000, 6000);
        } else {
          await randomDelay(1500, 3000);
        }
      }
    } catch (e) {
      waLog(api, 'ERROR', `[${chatId}] Ошибка синхронизации: ${e.message || e}`);
      await randomDelay(2000, 3500);
    }
  }

  waLog(
    api,
    'INFO',
    `Синхронизация завершена: обработано=${totalChats}, пропущено актуальных=${skippedUpToDate}, сообщений добавлено=${totalAdded}`
  );
  return { totalChats, skippedUpToDate, totalAdded };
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
      injectJsPaths: [
        `${api.config.pluginsPath}/whatsapp/wppconnect-wa.js`,
        `${api.config.pluginsPath}/whatsapp/wa_status_ui.js`
      ],
      injectAt: 'pageFinished',
      injectCss: cfg.oneColumnCss ? WA_ONE_COL_CSS : '',
      logFilePath: cfg.enableWaLog ? normalizeLogPath(cfg.waLogPath) : ''
    };
  }


  function extFromMimeOrType(mime, type) {
    const m = String(mime || '').toLowerCase().split(';')[0].trim();
    if (m === 'image/jpeg' || m === 'image/jpg') return 'jpg';
    if (m === 'image/png') return 'png';
    if (m === 'image/webp') return 'webp';
    if (m === 'video/mp4') return 'mp4';
    if (m === 'video/3gpp') return '3gp';
    if (m === 'video/webm') return 'webm';
    return type === 'video' ? 'mp4' : 'jpg';
  }

  async function resolveUniqueMediaPath(dir, baseName, ext) {
    const cleanDir = dir.replace(/\/+$/, '');
    let idx = 0;
    while (true) {
      const fileName = idx === 0 ? `${baseName}.${ext}` : `${baseName}_${idx}.${ext}`;
      const fullPath = `${cleanDir}/${fileName}`;
      const ex = await api.native.call('fs.exists', { path: fullPath });
      if (!ex.exists) return fullPath;
      idx++;
    }
  }

  let savingStatuses = false;
  async function handleSaveStatusesFromWa() {
    if (savingStatuses) return;
    savingStatuses = true;
    const saveDir = (cfg.waMediaSaveDir || DEFAULTS.waMediaSaveDir).replace(/\/+$/, '');

    try {
      const queue = await evalWa(
        api,
        'var q = window.__myEcoStatusSaveQueue || []; window.__myEcoStatusSaveQueue = []; return q;',
        10000
      );
      if (!Array.isArray(queue) || queue.length === 0) return;

      await api.native.call('fs.mkdir', { path: saveDir });
      const savedPaths = [];

      for (let i = 0; i < queue.length; i++) {
        const item = queue[i];
        await evalWa(
          api,
          `var p = document.getElementById('myeco-st-progress'); if (p) p.textContent = ${JSON.stringify(`Сохранение ${i + 1} / ${queue.length}...`)};`,
          5000
        ).catch(() => {});

        const dl = await evalWa(
          api,
          `
          var blob = await WPP.chat.downloadMedia(${JSON.stringify(item.msgId)});
          var dataUrl = await new Promise(function(resolve, reject) {
            var fr = new FileReader();
            fr.onload = function() { resolve(fr.result); };
            fr.onerror = function() { reject(new Error('FileReader error')); };
            fr.readAsDataURL(blob);
          });
          var comma = dataUrl.indexOf(',');
          return {
            base64: comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl,
            mime: blob.type || '',
            size: blob.size || 0
          };
          `,
          60000
        );

        const ext = extFromMimeOrType(dl.mime || item.mime, item.type);
        const cleanPhone = String(item.phone || '').replace(/\D/g, '');
        const safeBase = cleanPhone || String(item.fallbackId || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '_');
        const destPath = await resolveUniqueMediaPath(saveDir, safeBase, ext);

        await api.native.call('fs.writeBase64', { path: destPath, base64: dl.base64 });
        savedPaths.push(destPath);
        waLog(api, 'INFO', `Статус сохранён: ${destPath}`);
      }

      if (savedPaths.length > 0) {
        await api.native.call('fs.mediaScan', { paths: savedPaths });
      }

      await evalWa(
        api,
        `var p = document.getElementById('myeco-st-progress'); if (p) { p.style.color = '#3fb950'; p.textContent = ${JSON.stringify(`✓ Сохранено: ${savedPaths.length}`)}; }`,
        5000
      ).catch(() => {});
      await api.native.call('system.toast', { text: `Статусов сохранено: ${savedPaths.length}` });
    } catch (err) {
      waLog(api, 'ERROR', 'Ошибка сохранения статуса: ' + (err.message || err));
      await evalWa(
        api,
        `var p = document.getElementById('myeco-st-progress'); if (p) { p.style.color = '#ff7b72'; p.textContent = ${JSON.stringify('Ошибка: ' + (err.message || err))}; }`,
        5000
      ).catch(() => {});
      await api.native.call('system.toast', { text: 'Ошибка сохранения: ' + (err.message || err) });
    } finally {
      savingStatuses = false;
    }
  }

  window.addEventListener('native:log', (ev) => {
    const line = ev.detail?.line || '';
    if (line.includes('CONSOLE_LOG[wa]') && line.includes('__MYECO_WA_SAVE_STATUSES__')) {
      handleSaveStatusesFromWa();
    }
  });

  api.settings.registerSection({
    id: 'whatsapp',
    title: 'Плагин WhatsApp',
    order: 40,
    render: (el) => {
      el.innerHTML = `
        <div class="field-label">Папка сохранения статусов (waMediaSaveDir)</div>
        <input class="input" id="wa-save-dir" value="${esc(cfg.waMediaSaveDir || DEFAULTS.waMediaSaveDir)}">
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;margin-top:4px;cursor:pointer">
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
          const res = await syncAllChats(api);
          const msg = res
            ? `Готово: +${res.totalAdded} сообщ. (обновлено чатов: ${res.totalChats})`
            : 'Синхронизация завершена';
          await api.native.call('system.toast', { text: msg });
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
          waLogPath: DEFAULTS.waLogPath,
          waMediaSaveDir: el.querySelector('#wa-save-dir').value.trim().replace(/\/+$/, '') || DEFAULTS.waMediaSaveDir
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
