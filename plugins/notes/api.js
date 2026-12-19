import { CONFIG, NOTES_PATHS } from './config.js';

export const TYPES = { GROUP: 'G', NOTE: 'N' };
const TYPE_NAMES = { G: 'GROUP', N: 'NOTE' };

const flags_const = { FAV: 1, PIN: 2, DEL: 4 };
export const FLAGS = {
  ...flags_const,
  has: (mask, flag) => (mask & flag) === flag,
  add: (mask, flag) => mask | flag,
  remove: (mask, flag) => mask & ~flag,
  toggle: (mask, flag) => mask ^ flag,
  listNames: (mask) => Object.keys(flags_const).filter((key) => (mask & flags_const[key]) === flags_const[key])
};

const DB_ALIAS = 'notes';
let dbReady = false;
let backupScheduled = false;

async function ensureDb() {
  if (dbReady) return;
  const ex = await window.Native.call('fs.exists', { path: NOTES_PATHS.dbPath });
  if (!ex.exists) {
    throw new Error(`База notes.sqlite не найдена: ${NOTES_PATHS.dbPath}`);
  }
  await window.Native.call('db.open', { alias: DB_ALIAS, path: NOTES_PATHS.dbPath });
  dbReady = true;
}

async function ensureAuxTables() {
  await window.Native.call('db.transaction', {
    alias: DB_ALIAS,
    statements: [
      { sql: 'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)' },
      {
        sql: `CREATE TABLE IF NOT EXISTS reminders (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          text TEXT NOT NULL,
          target_date INTEGER NOT NULL,
          advance_seconds INTEGER DEFAULT 0,
          recurrence TEXT DEFAULT NULL,
          snoozed_until INTEGER DEFAULT NULL,
          status INTEGER DEFAULT 0
        )`
      }
    ]
  });
}

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

function localYmd(tsSec = null) {
  const d = tsSec ? new Date(tsSec * 1000) : new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function addRecurrence(tsSec, unit) {
  const d = new Date(tsSec * 1000);
  if (unit === 'day') d.setDate(d.getDate() + 1);
  else if (unit === 'week') d.setDate(d.getDate() + 7);
  else if (unit === 'month') d.setMonth(d.getMonth() + 1);
  else if (unit === 'year') d.setFullYear(d.getFullYear() + 1);
  else return tsSec;
  return Math.floor(d.getTime() / 1000);
}

async function dailyBackup() {
  try {
    await ensureAuxTables();
    const res = await window.Native.call('db.query', {
      alias: DB_ALIAS,
      sql: "SELECT value FROM meta WHERE key = 'last_backup_ts'"
    });
    const lastTs = res.rows?.length ? parseInt(res.rows[0].value, 10) || 0 : 0;
    const todayStr = localYmd();
    const lastStr = lastTs > 0 ? localYmd(lastTs) : '';

    if (todayStr !== lastStr) {
      if (lastTs > 0) {
        const ch = await window.Native.call('db.query', {
          alias: DB_ALIAS,
          sql: 'SELECT * FROM items WHERE updated_at > ?',
          params: [lastTs]
        });
        const changes = ch.rows || [];
        if (changes.length > 0) {
          changes.forEach((row) => {
            row.type_name = TYPE_NAMES[row.type] || row.type;
            row.flags_list = FLAGS.listNames(Number(row.flags || 0));
          });
          await window.Native.call('fs.mkdir', { path: NOTES_PATHS.backupDir });
          await window.Native.call('fs.writeText', {
            path: `${NOTES_PATHS.backupDir}/${todayStr}.json`,
            text: JSON.stringify(changes, null, 2)
          });
        }
      }
      const now = String(nowSec());
      await window.Native.call('db.execute', {
        alias: DB_ALIAS,
        sql: "INSERT INTO meta (key, value) VALUES ('last_backup_ts', ?) ON CONFLICT(key) DO UPDATE SET value = ?",
        params: [now, now]
      });
    }
  } catch (err) {
    console.error('DailyBackup error:', err);
  }
}

function extractParams(url, options) {
  const u = new URL(url, 'https://app.local');
  const params = {};
  for (const [k, v] of u.searchParams.entries()) params[k] = v;
  if (options?.body instanceof FormData) {
    for (const [k, v] of options.body.entries()) params[k] = v;
  } else if (options?.body instanceof URLSearchParams) {
    for (const [k, v] of options.body.entries()) params[k] = v;
  } else if (options?.body && typeof options.body === 'object') {
    Object.assign(params, options.body);
  }
  return params;
}

async function dispatchAction(action, p) {
  await ensureDb();

  if (action === 'constants') {
    return { TYPES, FLAGS: flags_const };
  }

  // Быстрая загрузка списка БЕЗ тяжелого content
  if (action === 'list') {
    if (!backupScheduled) {
      backupScheduled = true;
      setTimeout(() => dailyBackup(), 1200);
    }
    const res = await window.Native.call('db.query', {
      alias: DB_ALIAS,
      sql: `SELECT id, title, type, parent_id, updated_at, flags,
            CASE type WHEN 'G' THEN 'GROUP' WHEN 'N' THEN 'NOTE' ELSE 'UNKNOWN' END AS type_name
            FROM items WHERE (COALESCE(flags, 0) & ?) = 0 ORDER BY type DESC, title ASC`,
      params: [FLAGS.DEL]
    });
    const items = res.rows || [];
    items.forEach((item) => {
      item.flags_list = FLAGS.listNames(Number(item.flags || 0));
    });
    return items;
  }

  // Выборка 1 старой заметки с контентом только для DailyReview
  if (action === 'daily_review_pick') {
    const archiveId = parseInt(p.archive_id || '0', 10);
    const res = await window.Native.call('db.query', {
      alias: DB_ALIAS,
      sql: `SELECT id, title, content, parent_id, updated_at FROM items
            WHERE type = ? AND (COALESCE(flags, 0) & ?) = 0 AND parent_id != ? AND length(COALESCE(content, '')) > 40
            ORDER BY COALESCE(updated_at, id) ASC LIMIT 5`,
      params: [TYPES.NOTE, FLAGS.DEL, archiveId]
    });
    return res.rows || [];
  }

  if (action === 'get') {
    const id = parseInt(p.id || '0', 10);
    if (!id) throw new Error('ID не указан');
    const res = await window.Native.call('db.query', {
      alias: DB_ALIAS,
      sql: 'SELECT * FROM items WHERE id = ?',
      params: [id]
    });
    const note = res.rows?.[0];
    if (!note) throw new Error('Запись не найдена');
    note.type_name = TYPE_NAMES[note.type] || 'UNKNOWN';
    note.flags_list = FLAGS.listNames(Number(note.flags || 0));
    return note;
  }

  if (action === 'save') {
    const id = p.id && p.id !== 'null' ? parseInt(p.id, 10) : null;
    const parentId = parseInt(p.parent_id || '0', 10);
    const title = p.title ?? '[ Title ]';
    const content = p.content ?? '';
    const type = (p.type === TYPES.GROUP || p.type === TYPES.NOTE) ? p.type : TYPES.NOTE;

    if (type !== TYPES.GROUP && parentId === 0) {
      throw new Error('Заметка должна находиться в категории');
    }

    const t = nowSec();
    const flags = p.flags !== undefined && p.flags !== null && p.flags !== '' ? parseInt(p.flags, 10) : null;

    if (id) {
      await window.Native.call('db.execute', {
        alias: DB_ALIAS,
        sql: 'UPDATE items SET title=?, content=?, type=?, updated_at=?, flags=COALESCE(?, flags) WHERE id=?',
        params: [title, content, type, t, flags, id]
      });
      return { status: 'ok', id };
    } else {
      const ins = await window.Native.call('db.execute', {
        alias: DB_ALIAS,
        sql: 'INSERT INTO items (title, content, type, parent_id, updated_at, flags) VALUES (?, ?, ?, ?, ?, COALESCE(?, 0))',
        params: [title, content, type, parentId, t, flags]
      });
      return { status: 'ok', id: Number(ins.lastInsertRowId) };
    }
  }

  if (action === 'search') {
    const q = String(p.q || '').trim();
    if (!q) return [];
    const limit = Math.max(1, Math.min(100, parseInt(p.limit || '10', 10)));
    const offset = Math.max(0, parseInt(p.offset || '0', 10));

    const res = await window.Native.call('db.searchText', {
      alias: DB_ALIAS,
      sql: 'SELECT id, title, content, type, parent_id, updated_at FROM items WHERE type = ? AND (COALESCE(flags, 0) & ?) = 0 ORDER BY updated_at DESC',
      params: [TYPES.NOTE, FLAGS.DEL],
      column: 'content',
      query: q,
      limit,
      offset,
      stripHtml: true
    });
    return res.rows || [];
  }

  if (action === 'delete') {
    const id = parseInt(p.id || '0', 10);
    if (!id) throw new Error('ID не указан');
    await window.Native.call('db.execute', {
      alias: DB_ALIAS,
      sql: 'UPDATE items SET flags = COALESCE(flags, 0) | ?, updated_at = ? WHERE id = ?',
      params: [FLAGS.DEL, nowSec(), id]
    });
    return { status: 'ok' };
  }

  if (action === 'set_flags') {
    const id = parseInt(p.id || '0', 10);
    const flagVal = flags_const[p.flag];
    if (!id || !flagVal) throw new Error('Invalid params');
    const curRes = await window.Native.call('db.query', {
      alias: DB_ALIAS,
      sql: 'SELECT flags FROM items WHERE id = ?',
      params: [id]
    });
    const cur = Number(curRes.rows?.[0]?.flags || 0);
    const newFlags = cur ^ flagVal;
    await window.Native.call('db.execute', {
      alias: DB_ALIAS,
      sql: 'UPDATE items SET flags = ?, updated_at = ? WHERE id = ?',
      params: [newFlags, nowSec(), id]
    });
    return { status: 'ok', flags: newFlags };
  }

  if (action === 'set_category') {
    const noteId = parseInt(p.id || '0', 10);
    const newParent = p.parent_id !== undefined && p.parent_id !== '' ? parseInt(p.parent_id, 10) : null;
    if (newParent === null) throw new Error('Заметка не может быть без категории');
    if (!noteId) throw new Error('Note ID required');

    const chk = await window.Native.call('db.query', {
      alias: DB_ALIAS,
      sql: 'SELECT id, type FROM items WHERE id = ?',
      params: [noteId]
    });
    const item = chk.rows?.[0];
    if (!item) throw new Error('Note not found');
    if (item.type !== TYPES.NOTE) throw new Error('Can only categorize notes');

    const catChk = await window.Native.call('db.query', {
      alias: DB_ALIAS,
      sql: 'SELECT id FROM items WHERE id = ? AND type = ?',
      params: [newParent, TYPES.GROUP]
    });
    if (!catChk.rows?.length) throw new Error('Invalid category');

    const t = nowSec();
    await window.Native.call('db.execute', {
      alias: DB_ALIAS,
      sql: 'UPDATE items SET parent_id = ?, updated_at = ? WHERE id = ?',
      params: [newParent, t, noteId]
    });
    return { status: 'ok', id: noteId, parent_id: newParent, updated_at: t };
  }

  if (action === 'export') {
    const res = await window.Native.call('db.query', { alias: DB_ALIAS, sql: 'SELECT * FROM items' });
    const data = (res.rows || []).map((row) => {
      const copy = { ...row };
      copy.type_name = TYPE_NAMES[copy.type] || copy.type;
      copy.flags_list = FLAGS.listNames(Number(copy.flags || 0));
      delete copy.flags;
      return copy;
    });
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const filename = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}.json`;
    await window.Native.call('fs.mkdir', { path: NOTES_PATHS.exportDir });
    await window.Native.call('fs.writeText', {
      path: `${NOTES_PATHS.exportDir}/${filename}`,
      text: JSON.stringify(data, null, 2)
    });
    return { status: 'ok', file: filename };
  }

  if (action.startsWith('reminders_')) {
    await ensureAuxTables();
  }

  if (action === 'reminders_check') {
    const now = nowSec();
    const res = await window.Native.call('db.query', {
      alias: DB_ALIAS,
      sql: `SELECT * FROM reminders WHERE status = 0
            AND (target_date - advance_seconds) <= ?
            AND (snoozed_until IS NULL OR snoozed_until <= ?)`,
      params: [now, now]
    });
    return res.rows || [];
  }

  if (action === 'reminders_list') {
    const res = await window.Native.call('db.query', {
      alias: DB_ALIAS,
      sql: 'SELECT * FROM reminders ORDER BY status ASC, target_date ASC'
    });
    return res.rows || [];
  }

  if (action === 'reminders_save') {
    const id = parseInt(p.id || '0', 10);
    const text = String(p.text || '').trim();
    const targetDate = parseInt(p.target_date || '0', 10);
    const advance = parseInt(p.advance_seconds || '0', 10);
    const recurrence = p.recurrence ? String(p.recurrence) : null;
    if (text && targetDate) {
      if (id > 0) {
        await window.Native.call('db.execute', {
          alias: DB_ALIAS,
          sql: 'UPDATE reminders SET text=?, target_date=?, advance_seconds=?, recurrence=?, status=0, snoozed_until=NULL WHERE id=?',
          params: [text, targetDate, advance, recurrence, id]
        });
      } else {
        await window.Native.call('db.execute', {
          alias: DB_ALIAS,
          sql: 'INSERT INTO reminders (text, target_date, advance_seconds, recurrence) VALUES (?, ?, ?, ?)',
          params: [text, targetDate, advance, recurrence]
        });
      }
    }
    return { status: 'ok' };
  }

  if (action === 'reminders_action') {
    const id = parseInt(p.id || '0', 10);
    const act = p.do;
    const res = await window.Native.call('db.query', {
      alias: DB_ALIAS,
      sql: 'SELECT * FROM reminders WHERE id = ?',
      params: [id]
    });
    const rem = res.rows?.[0];
    if (rem) {
      if (act === 'done') {
        if (rem.recurrence) {
          let next = parseInt(rem.target_date, 10);
          const now = nowSec();
          const advance = parseInt(rem.advance_seconds || '0', 10);
          let safe = 0;
          while ((next - advance) <= now && safe < 100) {
            const stepped = addRecurrence(next, rem.recurrence);
            if (!stepped || stepped === next) break;
            next = stepped;
            safe++;
          }
          await window.Native.call('db.execute', {
            alias: DB_ALIAS,
            sql: 'UPDATE reminders SET target_date = ?, snoozed_until = NULL WHERE id = ?',
            params: [next, id]
          });
        } else {
          await window.Native.call('db.execute', {
            alias: DB_ALIAS,
            sql: 'UPDATE reminders SET status = 1 WHERE id = ?',
            params: [id]
          });
        }
      } else if (act === 'snooze_hour') {
        await window.Native.call('db.execute', {
          alias: DB_ALIAS,
          sql: 'UPDATE reminders SET snoozed_until = ? WHERE id = ?',
          params: [nowSec() + 3600, id]
        });
      } else if (act === 'snooze_day') {
        await window.Native.call('db.execute', {
          alias: DB_ALIAS,
          sql: 'UPDATE reminders SET snoozed_until = ? WHERE id = ?',
          params: [nowSec() + 86400, id]
        });
      }
    }
    return { status: 'ok' };
  }

  if (action === 'reminders_delete') {
    const id = parseInt(p.id || '0', 10);
    const res = await window.Native.call('db.query', {
      alias: DB_ALIAS,
      sql: 'SELECT status FROM reminders WHERE id = ?',
      params: [id]
    });
    const status = parseInt(res.rows?.[0]?.status || '0', 10);
    if (status === 1) {
      await window.Native.call('db.execute', {
        alias: DB_ALIAS,
        sql: 'DELETE FROM reminders WHERE id = ?',
        params: [id]
      });
    } else {
      await window.Native.call('db.execute', {
        alias: DB_ALIAS,
        sql: 'UPDATE reminders SET status = 1 WHERE id = ?',
        params: [id]
      });
    }
    return { status: 'ok' };
  }

  if (action === 'log') return { status: 'ok' };
  throw new Error(`Unknown action: ${action}`);
}

export async function apiFetch(url, options = {}) {
  try {
    const params = extractParams(url, options);
    return await dispatchAction(params.action || '', params);
  } catch (err) {
    console.error(`Notes API Error [${url}]:`, err);
    throw err;
  }
}

export async function apiPost(action, data = {}) {
  return await dispatchAction(action, data);
}

export const DRAFT_ID = 'draft';
let saveTimeout;

export const NotesApi = {
  items: [],
  getCurrentId: () => window.AppState.currentNoteId,
  setCurrentId: (id) => { window.AppState.currentNoteId = id; },

  updateStatus(state) {
    const el = document.getElementById('save-status');
    if (!el) return;
    el.className = state === 'saved' ? 'status-saved' : 'status-dirty';
  },

  async loadList() {
    this.items = await dispatchAction('list', {});
    return this.items;
  },

  async getNote(id) { return await dispatchAction('get', { id }); },
  getCategoryName(id) { return this.items.find((i) => i.id == id)?.title ?? ''; },
  resetDraft() { this.setCurrentId(DRAFT_ID); this.updateStatus('saved'); },

  async addSection() {
    const title = prompt('Название раздела:');
    if (!title?.trim()) return;
    const result = await apiPost('save', { title, type: TYPES.GROUP, content: '' });
    document.dispatchEvent(new CustomEvent('api:UpdList'));
    this.updateStatus('saved');
    return result;
  },

  async addNote(categoryId) {
    this.setCurrentId(DRAFT_ID);
    window.AppState.categoryId = categoryId;
    this.updateStatus('draft');
  },

  async search(query, limit, offset) {
    return await dispatchAction('search', { q: query, limit, offset });
  },

  sync(title, content, force = false) {
    const idToSave = this.getCurrentId();
    if (!title?.trim() || !idToSave) return;
    if (!force) this.updateStatus('dirty');
    clearTimeout(saveTimeout);

    const execute = async () => {
      try {
        const data = { title, content, type: TYPES.NOTE, parent_id: window.AppState.categoryId || 0 };
        let resultId = null;

        if (idToSave === DRAFT_ID) {
          const result = await apiPost('save', data);
          resultId = result.id;
          if (this.getCurrentId() === DRAFT_ID) this.setCurrentId(result.id);
        } else {
          data.id = idToSave;
          await apiPost('save', data);
        }

        const currentId = this.getCurrentId();
        const isSameNote = (idToSave === currentId) || (idToSave === DRAFT_ID && currentId === resultId);
        if (isSameNote) {
          document.dispatchEvent(new CustomEvent('api:UpdList'));
          this.updateStatus('saved');
        }
      } catch (e) {
        console.error('Ошибка сохранения:', e);
        if (idToSave === this.getCurrentId()) this.updateStatus('dirty');
      }
    };

    if (force) return execute();
    saveTimeout = setTimeout(execute, CONFIG.SAVE_DEBOUNCE_MS || 3000);
  },

  async deleteNote(id) {
    if (!id) return alert('Заметка не выбрана');
    try {
      await apiPost('delete', { id });
      if (localStorage.getItem('lastNoteId') == id) localStorage.removeItem('lastNoteId');
      if (this.getCurrentId() === id) {
        this.setCurrentId(DRAFT_ID);
        this.updateStatus('saved');
      }
      document.dispatchEvent(new CustomEvent('api:UpdList'));
    } catch (e) {
      alert('Ошибка при удалении: ' + e.message);
    }
  },

  async setCategory(noteId, parentId) {
    if (!noteId) return;
    return await apiPost('set_category', { id: noteId, parent_id: parentId });
  },

  async toggleFlag(id, flagName) {
    const flag = FLAGS[flagName];
    if (!flag || typeof flag !== 'number') throw new Error(`Unknown flag: ${flagName}`);
    const result = await apiPost('set_flags', { id, flag: flagName });
    const item = this.items.find((i) => i.id == id);
    if (item) item.flags = result.flags;
    return result;
  }
};
