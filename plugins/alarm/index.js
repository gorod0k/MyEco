export const order = 20;

const DB_ALIAS = 'alarm_db';
const NOTIFY_ID_BASE = 50000;
const DEFAULTS = {
  dbPath: '/sdcard/MyEco/data/alarm.db'
};

const QUICK_TIMES = [
  { value: '09:00', label: '🌅 Утро 09:00' },
  { value: '12:00', label: '☀️ День 12:00' },
  { value: '18:00', label: '🌆 Вечер 18:00' },
  { value: '21:00', label: '🌙 Ночь 21:00' }
];

const ADVANCE_LABELS = {
  0: '',
  86400: 'За 1 день',
  259200: 'За 3 дня',
  604800: 'За неделю'
};

function ensureCss() {
  const id = 'myeco-alarm-css';
  if (document.getElementById(id)) return;
  const link = document.createElement('link');
  link.id = id;
  link.rel = 'stylesheet';
  link.href = 'https://app.local/plugins/alarm/alarm.css';
  document.head.appendChild(link);
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function formatDateTime(ms) {
  if (!ms) return '—';
  const d = new Date(ms);
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function getEffectiveTriggerMs(row) {
  if (row.snoozed_until) return Number(row.snoozed_until);
  return Number(row.target_ts) - (Number(row.advance_sec) || 0) * 1000;
}

function addRecurrenceMs(tsMs, rule) {
  if (!rule) return tsMs;
  const d = new Date(tsMs);
  if (rule === 'day') {
    d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  if (rule === 'week') {
    d.setDate(d.getDate() + 7);
    return d.getTime();
  }
  if (rule === 'month') {
    d.setMonth(d.getMonth() + 1);
    return d.getTime();
  }
  if (rule === 'year') {
    d.setFullYear(d.getFullYear() + 1);
    return d.getTime();
  }
  if (rule.startsWith('every_h:')) {
    const n = Math.max(1, parseInt(rule.split(':')[1], 10) || 1);
    return tsMs + n * 3600 * 1000;
  }
  if (rule.startsWith('every_d:')) {
    const n = Math.max(1, parseInt(rule.split(':')[1], 10) || 1);
    d.setDate(d.getDate() + n);
    return d.getTime();
  }
  return tsMs;
}

function formatRecurrenceLabel(rule) {
  if (!rule) return '';
  if (rule === 'day') return 'Каждый день';
  if (rule === 'week') return 'Каждую неделю';
  if (rule === 'month') return 'Каждый месяц';
  if (rule === 'year') return 'Каждый год';
  if (rule.startsWith('every_h:')) {
    const n = parseInt(rule.split(':')[1], 10) || 1;
    return `Каждые ${n} ч.`;
  }
  if (rule.startsWith('every_d:')) {
    const n = parseInt(rule.split(':')[1], 10) || 1;
    return `Каждые ${n} дн.`;
  }
  return rule;
}

function getDoneButtonLabel(rule) {
  if (!rule) return '✅ Выполнено';
  if (rule === 'day') return '✅ Через день';
  if (rule === 'week') return '✅ Через неделю';
  if (rule === 'month') return '✅ Через месяц';
  if (rule === 'year') return '✅ Через год';
  if (rule.startsWith('every_h:')) {
    const n = parseInt(rule.split(':')[1], 10) || 1;
    return `✅ Через ${n} ч.`;
  }
  if (rule.startsWith('every_d:')) {
    const n = parseInt(rule.split(':')[1], 10) || 1;
    return `✅ Через ${n} дн.`;
  }
  return '✅ Выполнено';
}

export async function init(api) {
  ensureCss();

  let cfg = await api.settings.loadPluginConfig('alarm', DEFAULTS);
  let hostEl = null;
  let dbInitialized = false;
  let rows = [];
  let permsState = { notify: true, exact: true, fullScreen: true };

  let closeReactionModal = null;
  let closeFormModal = null;

  async function ensureDb() {
    if (!dbInitialized) {
      await api.native.call('db.open', { alias: DB_ALIAS, path: cfg.dbPath });
      await api.native.call('db.execute', {
        alias: DB_ALIAS,
        sql: `CREATE TABLE IF NOT EXISTS alarms (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          title TEXT NOT NULL,
          description TEXT DEFAULT '',
          target_ts INTEGER NOT NULL,
          advance_sec INTEGER DEFAULT 0,
          recurrence TEXT DEFAULT '',
          snoozed_until INTEGER DEFAULT NULL,
          importance TEXT DEFAULT 'normal',
          status INTEGER DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        )`
      });
      dbInitialized = true;
    }
  }

  async function checkPermissions() {
    try {
      const [n, e, f] = await Promise.all([
        api.native.call('notify.hasPermission'),
        api.native.call('notify.canScheduleExactAlarms'),
        api.native.call('notify.canUseFullScreenIntent')
      ]);
      permsState = {
        notify: Boolean(n.granted),
        exact: Boolean(e.granted),
        fullScreen: Boolean(f.granted)
      };
    } catch (_) {}
  }

  async function loadAlarmsAndSync() {
    await ensureDb();
    const res = await api.native.call('db.query', {
      alias: DB_ALIAS,
      sql: 'SELECT * FROM alarms ORDER BY status ASC, COALESCE(snoozed_until, target_ts - advance_sec * 1000) ASC'
    });
    rows = res.rows || [];

    // Синхронизация AlarmManager и перепоказ просроченных уведомлений в шторке (если смахнули без реакции)
    const now = Date.now();
    let activeNotifyIds = new Set();
    try {
      const act = await api.native.call('notify.getActive');
      activeNotifyIds = new Set((act.notifications || []).map((n) => Number(n.id)));
    } catch (_) {}

    for (const r of rows) {
      const notifyId = NOTIFY_ID_BASE + Number(r.id);
      if (Number(r.status) === 1) {
        await api.native.call('notify.cancel', { id: notifyId });
        await api.native.call('notify.cancelScheduled', { id: notifyId });
        continue;
      }

      const trigMs = getEffectiveTriggerMs(r);
      const isImportant = r.importance === 'important';
      const payload = { source: 'alarm', alarmId: Number(r.id) };
      const bodyLine = buildNotificationText(r);

      if (trigMs <= now) {
        // Просроченное активное напоминание: если пропало из шторки — перепоказываем как несмахиваемое
        if (!activeNotifyIds.has(notifyId)) {
          await api.native.call('notify.show', {
            id: notifyId,
            channelId: isImportant ? 'myeco_alarm_normal_v2' : 'myeco_alarm_normal_v2',
            title: `${isImportant ? '⏰ ' : ''}${r.title}`,
            text: bodyLine,
            bigText: r.description ? `${bodyLine}\n\n${r.description}` : bodyLine,
            payload,
            ongoing: true,
            autoCancel: false,
            onlyAlertOnce: true
          });
        }
      } else {
        await api.native.call('notify.schedule', {
          id: notifyId,
          triggerAtMs: trigMs,
          isAlarm: isImportant,
          channelId: isImportant ? 'myeco_alarm_urgent_v2' : 'myeco_alarm_normal_v2',
          title: `${isImportant ? '⏰ ' : ''}${r.title}`,
          text: bodyLine,
          bigText: r.description ? `${bodyLine}\n\n${r.description}` : bodyLine,
          payload,
          ongoing: true,
          autoCancel: false
        });
      }
    }

    if (hostEl) renderMainScreen();
  }

  function buildNotificationText(r) {
    const parts = [`Событие: ${formatDateTime(Number(r.target_ts))}`];
    if (Number(r.advance_sec) > 0 && !r.snoozed_until) {
      parts.push(ADVANCE_LABELS[Number(r.advance_sec)] || '');
    }
    if (r.snoozed_until) {
      parts.push(`Отложено до ${formatDateTime(Number(r.snoozed_until))}`);
    }
    return parts.filter(Boolean).join(' · ');
  }

  async function clearAlarmNotification(alarmId) {
    const notifyId = NOTIFY_ID_BASE + Number(alarmId);
    await api.native.call('notify.stopAlarmRing').catch(() => {});
    await api.native.call('notify.cancel', { id: notifyId });
    await api.native.call('notify.cancelScheduled', { id: notifyId });
  }

  async function markDoneOrAdvance(row) {
    await ensureDb();
    const now = Date.now();
    if (row.recurrence) {
      let nextTarget = Number(row.target_ts);
      const advMs = (Number(row.advance_sec) || 0) * 1000;
      let safe = 0;
      while ((nextTarget - advMs) <= now && safe < 200) {
        const stepped = addRecurrenceMs(nextTarget, row.recurrence);
        if (!stepped || stepped === nextTarget) break;
        nextTarget = stepped;
        safe++;
      }
      await api.native.call('db.execute', {
        alias: DB_ALIAS,
        sql: 'UPDATE alarms SET target_ts = ?, snoozed_until = NULL, status = 0, updated_at = ? WHERE id = ?',
        params: [nextTarget, now, row.id]
      });
      await clearAlarmNotification(row.id);
      api.native.call('system.toast', { text: `Следующее: ${formatDateTime(nextTarget)}` });
    } else {
      await api.native.call('db.execute', {
        alias: DB_ALIAS,
        sql: 'UPDATE alarms SET status = 1, snoozed_until = NULL, updated_at = ? WHERE id = ?',
        params: [now, row.id]
      });
      await clearAlarmNotification(row.id);
      api.native.call('system.toast', { text: 'Выполнено' });
    }
    await loadAlarmsAndSync();
  }

  async function snoozeAlarm(row, deltaMs, label) {
    await ensureDb();
    const now = Date.now();
    const until = now + deltaMs;
    await api.native.call('db.execute', {
      alias: DB_ALIAS,
      sql: 'UPDATE alarms SET snoozed_until = ?, status = 0, updated_at = ? WHERE id = ?',
      params: [until, now, row.id]
    });
    await clearAlarmNotification(row.id);
    api.native.call('system.toast', { text: `Отложено (${label}): ${formatDateTime(until)}` });
    await loadAlarmsAndSync();
  }

  async function deleteAlarm(row) {
    const ok = await api.ui.confirm({
      title: 'Удалить напоминание?',
      text: row.title,
      okText: 'Удалить',
      danger: true
    });
    if (!ok) return false;
    await ensureDb();
    await api.native.call('db.execute', {
      alias: DB_ALIAS,
      sql: 'DELETE FROM alarms WHERE id = ?',
      params: [row.id]
    });
    await clearAlarmNotification(row.id);
    api.native.call('system.toast', { text: 'Напоминание удалено' });
    await loadAlarmsAndSync();
    return true;
  }

  function openReactionModal(alarmId) {
    closeReactionModal?.();
    const row = rows.find((r) => Number(r.id) === Number(alarmId));
    if (!row) return;

    const isDone = Number(row.status) === 1;
    const isImportant = row.importance === 'important';
    const trigMs = getEffectiveTriggerMs(row);
    const isOverdue = !isDone && trigMs <= Date.now();

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const card = document.createElement('div');
    card.className = 'modal-card';

    const advStr = ADVANCE_LABELS[Number(row.advance_sec)] || '';
    const recStr = formatRecurrenceLabel(row.recurrence);

    card.innerHTML = `
      <div class="modal-header">
        <span>${isImportant ? '⏰ Важное напоминание' : '🔔 Напоминание'}</span>
        <button class="btn sm" id="alr-x">✕</button>
      </div>
      <div class="modal-body">
        <div style="font-size:17px;font-weight:700;word-break:break-word">${esc(row.title)}</div>
        ${row.description ? `<div class="logs-box" style="max-height:30vh;font-family:inherit;font-size:13px">${esc(row.description)}</div>` : ''}
        <table class="meta-table">
          <tr><td>Событие</td><td><b>${formatDateTime(Number(row.target_ts))}</b></td></tr>
          ${row.snoozed_until ? `<tr><td>Отложено до</td><td>${formatDateTime(Number(row.snoozed_until))}</td></tr>` : ''}
          ${advStr ? `<tr><td>Предупреждение</td><td>${esc(advStr)}</td></tr>` : ''}
          ${recStr ? `<tr><td>Повтор</td><td>${esc(recStr)}</td></tr>` : ''}
          <tr><td>Статус</td><td>${isDone ? 'Выполнено' : (isOverdue ? 'Просрочено / активно' : 'Запланировано')}</td></tr>
        </table>
        <div style="display:flex;flex-direction:column;gap:8px;margin-top:4px">
          ${!isDone ? `<button class="btn primary btn-save-center" id="alr-done">${esc(getDoneButtonLabel(row.recurrence))}</button>` : ''}
          ${!isDone ? `
            <div class="controls-group" style="gap:8px">
              <button class="btn" style="flex:1;justify-content:center" id="alr-s1h">⏳ +1 час</button>
              <button class="btn" style="flex:1;justify-content:center" id="alr-s1d">🌙 Завтра</button>
            </div>
          ` : ''}
          <div class="controls-group" style="gap:8px">
            <button class="btn" style="flex:1;justify-content:center" id="alr-edit">✏️ Изменить</button>
            <button class="btn danger" style="flex:1;justify-content:center" id="alr-del">🗑️ Удалить</button>
          </div>
        </div>
      </div>
    `;
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    const close = () => {
      backdrop.remove();
      closeReactionModal = null;
    };
    closeReactionModal = close;

    card.querySelector('#alr-x').onclick = close;
    backdrop.onclick = (e) => { if (e.target === backdrop) close(); };

    card.querySelector('#alr-done')?.addEventListener('click', async () => {
      close();
      await markDoneOrAdvance(row);
    });
    card.querySelector('#alr-s1h')?.addEventListener('click', async () => {
      close();
      await snoozeAlarm(row, 3600 * 1000, '+1 час');
    });
    card.querySelector('#alr-s1d')?.addEventListener('click', async () => {
      close();
      await snoozeAlarm(row, 86400 * 1000, 'Завтра');
    });
    card.querySelector('#alr-edit').onclick = () => {
      close();
      openFormModal(row);
    };
    card.querySelector('#alr-del').onclick = async () => {
      const deleted = await deleteAlarm(row);
      if (deleted) close();
    };
  }

  function openFormModal(existing = null) {
    closeFormModal?.();

    const isEdit = Boolean(existing);
    const defaultDate = new Date();
    if (!isEdit) defaultDate.setDate(defaultDate.getDate() + 1);
    const baseMs = isEdit ? Number(existing.target_ts) : defaultDate.getTime();
    const dObj = new Date(baseMs);
    const initDateStr = `${dObj.getFullYear()}-${pad(dObj.getMonth() + 1)}-${pad(dObj.getDate())}`;
    const initTimeStr = isEdit ? `${pad(dObj.getHours())}:${pad(dObj.getMinutes())}` : '12:00';

    let curImportance = existing?.importance === 'important' ? 'important' : 'normal';
    let curQuickTime = QUICK_TIMES.some((q) => q.value === initTimeStr) ? initTimeStr : (isEdit ? initTimeStr : '12:00');
    let curExactTime = initTimeStr;

    const rawRec = existing?.recurrence || '';
    let recType = rawRec;
    let recN = 2;
    if (rawRec.startsWith('every_h:')) {
      recType = 'every_h';
      recN = Math.max(1, parseInt(rawRec.split(':')[1], 10) || 2);
    } else if (rawRec.startsWith('every_d:')) {
      recType = 'every_d';
      recN = Math.max(1, parseInt(rawRec.split(':')[1], 10) || 2);
    }

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const card = document.createElement('div');
    card.className = 'modal-card';

    card.innerHTML = `
      <div class="modal-header">
        <span>${isEdit ? 'Редактировать' : 'Новое напоминание'}</span>
        <button class="btn sm" id="alf-x">✕</button>
      </div>
      <div class="modal-body">
        <div class="field-label">Важность</div>
        <div class="al-seg-row" id="alf-imp-row">
          <div class="al-seg-btn ${curImportance === 'normal' ? 'active' : ''}" data-imp="normal">🔔 Обычное</div>
          <div class="al-seg-btn ${curImportance === 'important' ? 'active' : ''}" data-imp="important">⏰ Важное (будильник)</div>
        </div>

        <div class="field-label">Заголовок *</div>
        <input class="input" id="alf-title" value="${esc(existing?.title || '')}" placeholder="Что напомнить?">

        <div class="field-label">Описание</div>
        <textarea class="input" id="alf-desc" rows="3" placeholder="Подробности (необязательно)...">${esc(existing?.description || '')}</textarea>

        <div class="field-label">Дата</div>
        <input class="input" id="alf-date" type="date" value="${initDateStr}">

        <div class="field-label" id="alf-time-lbl">Время</div>
        <div id="alf-time-normal" class="al-time-grid"></div>
        <input class="input" id="alf-time-exact" type="time" value="${curExactTime}" style="display:none">

        <div class="field-label">Предупредить заранее</div>
        <select class="input" id="alf-adv">
          <option value="0" ${Number(existing?.advance_sec || 0) === 0 ? 'selected' : ''}>Без предварительного предупреждения</option>
          <option value="86400" ${Number(existing?.advance_sec) === 86400 ? 'selected' : ''}>За 1 день до события</option>
          <option value="259200" ${Number(existing?.advance_sec) === 259200 ? 'selected' : ''}>За 3 дня</option>
          <option value="604800" ${Number(existing?.advance_sec) === 604800 ? 'selected' : ''}>За неделю</option>
        </select>

        <div class="field-label">Повтор</div>
        <select class="input" id="alf-rec">
          <option value="" ${recType === '' ? 'selected' : ''}>Одноразово</option>
          <option value="day" ${recType === 'day' ? 'selected' : ''}>Каждый день</option>
          <option value="week" ${recType === 'week' ? 'selected' : ''}>Каждую неделю</option>
          <option value="month" ${recType === 'month' ? 'selected' : ''}>Каждый месяц</option>
          <option value="year" ${recType === 'year' ? 'selected' : ''}>Каждый год</option>
          <option value="every_h" ${recType === 'every_h' ? 'selected' : ''}>Каждые N часов</option>
          <option value="every_d" ${recType === 'every_d' ? 'selected' : ''}>Каждые N дней</option>
        </select>

        <div id="alf-rec-n-wrap" style="display:none;align-items:center;gap:8px">
          <span class="field-label" style="white-space:nowrap">Интервал N:</span>
          <input class="input" id="alf-rec-n" type="number" min="1" max="999" value="${recN}">
        </div>

        <button class="btn primary btn-save-center" id="alf-save">Сохранить</button>
      </div>
    `;

    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    const close = () => {
      backdrop.remove();
      closeFormModal = null;
    };
    closeFormModal = close;

    card.querySelector('#alf-x').onclick = close;
    backdrop.onclick = (e) => { if (e.target === backdrop) close(); };

    const impBtns = card.querySelectorAll('#alf-imp-row .al-seg-btn');
    const normalTimeWrap = card.querySelector('#alf-time-normal');
    const exactTimeIn = card.querySelector('#alf-time-exact');
    const recSel = card.querySelector('#alf-rec');
    const recNWrap = card.querySelector('#alf-rec-n-wrap');

    function renderQuickTimes() {
      normalTimeWrap.innerHTML = '';
      for (const qt of QUICK_TIMES) {
        const b = document.createElement('div');
        b.className = 'al-time-preset' + (curQuickTime === qt.value ? ' active' : '');
        b.textContent = qt.label;
        b.onclick = () => {
          curQuickTime = qt.value;
          renderQuickTimes();
        };
        normalTimeWrap.appendChild(b);
      }
    }

    function syncTimeControls() {
      if (curImportance === 'important') {
        normalTimeWrap.style.display = 'none';
        exactTimeIn.style.display = 'block';
      } else {
        normalTimeWrap.style.display = 'grid';
        exactTimeIn.style.display = 'none';
        renderQuickTimes();
      }
    }

    function syncRecN() {
      const v = recSel.value;
      recNWrap.style.display = (v === 'every_h' || v === 'every_d') ? 'flex' : 'none';
    }

    impBtns.forEach((btn) => {
      btn.onclick = () => {
        curImportance = btn.dataset.imp;
        impBtns.forEach((x) => x.classList.toggle('active', x.dataset.imp === curImportance));
        syncTimeControls();
      };
    });
    recSel.onchange = syncRecN;

    syncTimeControls();
    syncRecN();

    card.querySelector('#alf-save').onclick = async () => {
      const title = card.querySelector('#alf-title').value.trim();
      const desc = card.querySelector('#alf-desc').value.trim();
      const dateStr = card.querySelector('#alf-date').value.trim();
      const timeStr = curImportance === 'important'
        ? (exactTimeIn.value.trim() || '09:00')
        : (curQuickTime || '12:00');
      const advSec = parseInt(card.querySelector('#alf-adv').value, 10) || 0;
      const rType = recSel.value;
      const nVal = Math.max(1, parseInt(card.querySelector('#alf-rec-n').value, 10) || 1);
      const recurrence = (rType === 'every_h' || rType === 'every_d') ? `${rType}:${nVal}` : rType;

      if (!title) {
        api.native.call('system.toast', { text: 'Укажите заголовок' });
        card.querySelector('#alf-title').focus();
        return;
      }
      if (!dateStr) {
        api.native.call('system.toast', { text: 'Укажите дату' });
        return;
      }

      const targetMs = new Date(`${dateStr}T${timeStr}:00`).getTime();
      if (Number.isNaN(targetMs)) {
        api.native.call('system.toast', { text: 'Неверная дата или время' });
        return;
      }

      // Проверим разрешение на уведомления
      if (!permsState.notify) {
        await api.native.call('notify.requestPermission');
      }

      const now = Date.now();
      await ensureDb();
      if (isEdit) {
        await clearAlarmNotification(existing.id);
        await api.native.call('db.execute', {
          alias: DB_ALIAS,
          sql: `UPDATE alarms SET title=?, description=?, target_ts=?, advance_sec=?, recurrence=?, snoozed_until=NULL, importance=?, status=0, updated_at=? WHERE id=?`,
          params: [title, desc, targetMs, advSec, recurrence, curImportance, now, existing.id]
        });
      } else {
        await api.native.call('db.execute', {
          alias: DB_ALIAS,
          sql: `INSERT INTO alarms (title, description, target_ts, advance_sec, recurrence, snoozed_until, importance, status, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, NULL, ?, 0, ?, ?)`,
          params: [title, desc, targetMs, advSec, recurrence, curImportance, now, now]
        });
      }

      close();
      api.native.call('system.toast', { text: 'Напоминание сохранено' });
      await loadAlarmsAndSync();
    };
  }

  function renderMainScreen() {
    if (!hostEl) return;
    hostEl.innerHTML = '';

    const page = document.createElement('div');
    page.className = 'screen-page';

    const top = document.createElement('div');
    top.className = 'al-topbar';
    top.innerHTML = `
      <div class="screen-title-bar" style="padding-right:0">Напоминания</div>
      <button class="btn sm primary" id="al-btn-new">+ Новое</button>
    `;
    top.querySelector('#al-btn-new').onclick = () => openFormModal(null);
    page.appendChild(top);

    // Плашка проверки системных разрешений
    if (!permsState.notify || !permsState.exact || !permsState.fullScreen) {
      const pb = document.createElement('div');
      pb.className = 'al-perm-banner';
      const missing = [];
      if (!permsState.notify) missing.push('<button class="btn sm" id="alp-not">Разрешить уведомления</button>');
      if (!permsState.exact) missing.push('<button class="btn sm" id="alp-exact">Точные будильники</button>');
      if (!permsState.fullScreen) missing.push('<button class="btn sm" id="alp-fs">Полноэкранные (Важное)</button>');
      pb.innerHTML = `
        <div>⚠️ Для надёжной работы будильников и уведомлений проверьте разрешения:</div>
        <div class="controls-group">${missing.join('')}</div>
      `;
      pb.querySelector('#alp-not')?.addEventListener('click', () => api.native.call('notify.requestPermission'));
      pb.querySelector('#alp-exact')?.addEventListener('click', () => api.native.call('notify.requestExactAlarmPermission'));
      pb.querySelector('#alp-fs')?.addEventListener('click', () => api.native.call('notify.requestFullScreenIntentPermission'));
      page.appendChild(pb);
    }

    const listWrap = document.createElement('div');
    listWrap.className = 'al-list';

    const now = Date.now();
    const activeRows = rows.filter((r) => Number(r.status) === 0);
    const doneRows = rows.filter((r) => Number(r.status) === 1);

    if (rows.length === 0) {
      listWrap.innerHTML = '<div class="empty-state">Напоминаний пока нет</div>';
    } else {
      if (activeRows.length > 0) {
        const lbl = document.createElement('div');
        lbl.className = 'al-section-label';
        lbl.textContent = `Активные (${activeRows.length})`;
        listWrap.appendChild(lbl);

        for (const r of activeRows) {
          listWrap.appendChild(renderAlarmCard(r, now));
        }
      }

      if (doneRows.length > 0) {
        const lbl = document.createElement('div');
        lbl.className = 'al-section-label';
        lbl.textContent = `Выполненные (${doneRows.length})`;
        listWrap.appendChild(lbl);

        for (const r of doneRows) {
          listWrap.appendChild(renderAlarmCard(r, now));
        }
      }
    }

    page.appendChild(listWrap);
    hostEl.appendChild(page);
  }

  function renderAlarmCard(r, nowMs) {
    const isDone = Number(r.status) === 1;
    const isImportant = r.importance === 'important';
    const trigMs = getEffectiveTriggerMs(r);
    const isOverdue = !isDone && trigMs <= nowMs;

    const card = document.createElement('div');
    card.className = 'al-card'
      + (isDone ? ' done' : '')
      + (!isDone && isImportant ? ' important' : '')
      + (isOverdue ? ' overdue' : '');

    let badgeHtml = '';
    if (isOverdue) badgeHtml = '<span class="al-badge due">Сработало</span>';
    else if (isImportant && !isDone) badgeHtml = '<span class="al-badge imp">⏰ Важное</span>';
    else if (isDone) badgeHtml = '<span class="al-badge">✅ Выполнено</span>';

    const metaParts = [`📅 ${formatDateTime(Number(r.target_ts))}`];
    if (!isDone && r.snoozed_until) metaParts.push(`⏳ Отложено до ${formatDateTime(Number(r.snoozed_until))}`);
    if (Number(r.advance_sec) > 0) metaParts.push(ADVANCE_LABELS[Number(r.advance_sec)] || '');
    const recStr = formatRecurrenceLabel(r.recurrence);
    if (recStr) metaParts.push(`🔁 ${recStr}`);

    card.innerHTML = `
      <div class="al-card-head">
        <div class="al-title">${esc(r.title)}</div>
        ${badgeHtml}
      </div>
      ${r.description ? `<div class="al-desc">${esc(r.description)}</div>` : ''}
      <div class="al-meta">${metaParts.filter(Boolean).map(esc).join(' · ')}</div>
    `;

    card.onclick = () => openReactionModal(r.id);
    return card;
  }

  async function handleNotificationEventDetail(detail) {
    if (!detail) return;
    const payload = detail.payload;
    let alarmId = null;
    if (payload && typeof payload === 'object' && payload.source === 'alarm') {
      alarmId = Number(payload.alarmId);
    } else if (Number(detail.id) >= NOTIFY_ID_BASE) {
      alarmId = Number(detail.id) - NOTIFY_ID_BASE;
    }
    if (!alarmId) return;

    await api.native.call('notify.stopAlarmRing').catch(() => {});
    api.screens.activate('alarm', true);
    await loadAlarmsAndSync();
    openReactionModal(alarmId);
  }

  api.screens.register({
    id: 'alarm',
    title: 'Напоминания',
    icon: '⏰',
    order: 35,
    mount: async (host) => {
      hostEl = host;
      await checkPermissions();
      await loadAlarmsAndSync();
    },
    unmount: () => {
      hostEl = null;
    }
  });

  api.settings.registerSection({
    id: 'alarm',
    title: 'Плагин Напоминания (Alarm)',
    order: 26,
    render: async (el) => {
      const st = await api.native.call('fs.exists', { path: cfg.dbPath });
      el.innerHTML = `
        <div class="field-label">База данных alarm.db ${st.exists ? '✓' : '(создастся автоматически)'}</div>
        <input class="input" id="al-cfg-db" value="${esc(cfg.dbPath)}">
        <button class="btn primary btn-save-center" id="al-cfg-save">Сохранить настройки Напоминаний</button>
      `;
      el.querySelector('#al-cfg-save').onclick = async () => {
        cfg = { dbPath: el.querySelector('#al-cfg-db').value.trim() || DEFAULTS.dbPath };
        dbInitialized = false;
        await api.settings.savePluginConfig('alarm', cfg);
        await api.native.call('system.toast', { text: 'Настройки Напоминаний сохранены' });
      };
    }
  });

  api.events.on('system:back', (ctx) => {
    if (!ctx.handled && closeFormModal) {
      closeFormModal();
      ctx.handled = true;
      return;
    }
    if (!ctx.handled && closeReactionModal) {
      closeReactionModal();
      ctx.handled = true;
    }
  }, 65);

  window.addEventListener('notification:clicked', (ev) => {
    handleNotificationEventDetail(ev.detail);
  });

  window.addEventListener('app:resume', async () => {
    await checkPermissions();
    await loadAlarmsAndSync();
  });

  // Первичная синхронизация (восстановление расписания и проверка просроченных при старте MyEco)
  try {
    await checkPermissions();
    await loadAlarmsAndSync();
  } catch (err) {
    console.warn('Alarm init sync error:', err);
  }

  // Обработка события клика по уведомлению, если приложение запустилось с нуля по тапу на уведомление
  if (Array.isArray(window.__myEcoPendingEvents) && window.__myEcoPendingEvents.length > 0) {
    const pending = window.__myEcoPendingEvents.splice(0, window.__myEcoPendingEvents.length);
    for (const item of pending) {
      if (item.eventName === 'notification:clicked' || item.eventName === 'notification:action') {
        await handleNotificationEventDetail(item.detail);
      }
    }
  }
}

function esc(v) {
  return String(v || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}
