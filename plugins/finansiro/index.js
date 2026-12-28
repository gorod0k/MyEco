export const order = 30;

const DB_ALIAS = 'finansiro_db';
const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'bmp', 'heic', 'heif']);
const ALLOWED_ATTACH_EXTS = new Set(['jpg', 'jpeg', 'png', 'pdf', 'zip', 'txt', 'csv', 'webp', 'avif', 'heic', 'heif']);
const MAX_ATTACH_BYTES = 5 * 1024 * 1024;
const HIDDEN_LOCK_MS = 15 * 60 * 1000;
const LOCK_STORAGE_KEY = 'fin_hidden_unlock_time';

const ACC_EMOJI_RE = /^(\*?)\s*([0-9#*]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*)\s*/u;

const AVAILABLE_TAGS = [
  { text: '#вклад', emoji: '🫙' },
  { text: '#крипта', emoji: '👾' },
  { text: '#жилье', emoji: '🏠' },
  { text: '#транспорт', emoji: '🚘' },
  { text: '#авиабилеты', emoji: '✈️' },
  { text: '#медицина', emoji: '💊' },
  { text: '#бали', emoji: '🇮🇩' },
  { text: '#вьетнам', emoji: '🇻🇳' },
  { text: '#обмен', emoji: '💱' },
  { text: '#еда', emoji: '🍔' }
];

const MONTH_NAMES = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];

const DEFAULTS = {
  dbPath: '/sdcard/MyEco/data/fin.sqlite',
  attachDir: '/sdcard/MyEco/data/fin_attach'
};

function ensureCss() {
  const id = 'myeco-finansiro-css';
  if (document.getElementById(id)) return;
  const link = document.createElement('link');
  link.id = id;
  link.rel = 'stylesheet';
  link.href = 'https://app.local/plugins/finansiro/finansiro.css';
  document.head.appendChild(link);
}

function getOpClass(op) {
  return {
    '-': 'op-minus',
    '+': 'op-plus',
    '>': 'op-transfer',
    '>-': 'op-transfer',
    '>+': 'op-transfer',
    '=': 'op-equals',
    'i': 'op-info'
  }[op] || '';
}

function getOpTextClass(op) {
  return {
    '+': 'text-op-plus',
    '-': 'text-op-minus',
    '=': 'text-op-equals',
    'i': 'text-op-info',
    '>': 'text-op-transfer',
    '>-': 'text-op-transfer',
    '>+': 'text-op-transfer'
  }[op] || '';
}

function formatNumber(num) {
  if (num === undefined || num === null || Number.isNaN(Number(num))) return 'N/A';
  return parseFloat(num).toLocaleString('ru-RU');
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasHashtag(infoStr, tagText) {
  const re = new RegExp(`(^|\\s)${escapeRegExp(tagText)}(?=\\s|$)`, 'i');
  return re.test(String(infoStr || ''));
}

function toggleHashtagInText(infoStr, tagText) {
  const cur = String(infoStr || '');
  if (hasHashtag(cur, tagText)) {
    const re = new RegExp(`(^|\\s)${escapeRegExp(tagText)}(?=\\s|$)`, 'ig');
    return cur.replace(re, ' ').replace(/\s{2,}/g, ' ').trim();
  }
  return cur.trim() ? `${tagText} ${cur.trim()}` : tagText;
}

function stylizeHashtagsHtml(text) {
  const escaped = esc(text || '');
  return escaped.replace(/#([a-zA-Z0-9_а-яА-ЯёЁ]+)/g, '<span class="fin-hashtag">#$1</span>');
}

export async function init(api) {
  ensureCss();

  let cfg = await api.settings.loadPluginConfig('finansiro', DEFAULTS);
  cfg.attachDir = (cfg.attachDir || DEFAULTS.attachDir).replace(/\/+$/, '');

  let hostEl = null;
  let availableYears = [new Date().getFullYear()];
  let activeYear = new Date().getFullYear();
  let accounts = [];
  let operations = [];
  let filterAccId = null;
  let highlightedRowId = null;
  let showHiddenAccounts = false;
  let lockTimer = null;
  let isLoading = false;
  let savedScrollY = 0;

  let closeActionMenu = null;
  let closeOpModal = null;
  let closeAccModal = null;
  let closeAccFormModal = null;

  function checkInitialHiddenLock() {
    const unlockTime = Number(localStorage.getItem(LOCK_STORAGE_KEY) || 0);
    const now = Date.now();
    if (unlockTime && now - unlockTime < HIDDEN_LOCK_MS) {
      showHiddenAccounts = true;
      scheduleLockTimer(HIDDEN_LOCK_MS - (now - unlockTime));
    } else {
      showHiddenAccounts = false;
      localStorage.removeItem(LOCK_STORAGE_KEY);
    }
  }

  function scheduleLockTimer(ms) {
    if (lockTimer) clearTimeout(lockTimer);
    lockTimer = setTimeout(() => {
      toggleHiddenMode(false);
    }, ms);
  }

  async function toggleHiddenMode(forceState = null) {
    const next = forceState !== null ? Boolean(forceState) : !showHiddenAccounts;
    showHiddenAccounts = next;
    if (showHiddenAccounts) {
      localStorage.setItem(LOCK_STORAGE_KEY, String(Date.now()));
      scheduleLockTimer(HIDDEN_LOCK_MS);
    } else {
      localStorage.removeItem(LOCK_STORAGE_KEY);
      if (lockTimer) {
        clearTimeout(lockTimer);
        lockTimer = null;
      }
      if (filterAccId && !accounts.some((a) => Number(a.id) === Number(filterAccId))) {
        filterAccId = null;
      }
    }
    await loadAllData(false);
  }

  async function ensureDbOpen() {
    const ex = await api.native.call('fs.exists', { path: cfg.dbPath });
    if (!ex.exists) throw new Error(`БД не найдена: ${cfg.dbPath}`);
    await api.native.call('db.open', { alias: DB_ALIAS, path: cfg.dbPath });
  }

  async function loadAllData(reloadYears = true) {
    isLoading = true;
    if (hostEl) renderMainScreen();
    try {
      await ensureDbOpen();
      if (reloadYears) {
        const yRes = await api.native.call('fin.getYears', { alias: DB_ALIAS });
        const ys = (yRes.years || []).map(Number).filter(Boolean);
        if (ys.length > 0) {
          availableYears = ys;
          if (!availableYears.includes(activeYear)) activeYear = availableYears[0];
        }
      }
      const dRes = await api.native.call('fin.getData', {
        alias: DB_ALIAS,
        year: String(activeYear),
        showHidden: showHiddenAccounts
      });
      accounts = dRes.accounts || [];
      operations = dRes.operations || [];
      if (filterAccId && !accounts.some((a) => Number(a.id) === Number(filterAccId))) {
        filterAccId = null;
      }
    } catch (err) {
      accounts = [];
      operations = [];
      api.native.call('system.toast', { text: 'Ошибка БД: ' + err.message });
    } finally {
      isLoading = false;
      if (hostEl) renderMainScreen();
    }
  }

  function getAccObj(accId) {
    return accounts.find((a) => Number(a.id) === Number(accId));
  }

  function getAccName(accId) {
    const raw = getAccObj(accId)?.acc;
    return raw ? String(raw).replace(ACC_EMOJI_RE, '$1') : `#${accId}`;
  }

  function getAccCurrency(accId) {
    return getAccObj(accId)?.cur || '?';
  }

  function getAccEmoji(accId) {
    const raw = getAccObj(accId)?.acc;
    const m = raw ? String(raw).match(ACC_EMOJI_RE) : null;
    if (m) return m[2];
    const fallback = { 1: '🅰️', 2: '👵', 3: '☘️', 4: '💸', 5: '🇮🇩', 7: '🇹🇭' };
    return fallback[Number(accId)] || '❓';
  }

  async function resolveAndSyncAttachment(item) {
    const fileName = item?.attachment;
    if (!fileName) return null;
    const fullPath = `${cfg.attachDir}/${fileName}`;
    const st = await api.native.call('fs.stat', { path: fullPath });
    if (st.exists) return fileName;

    const dot = fileName.lastIndexOf('.');
    const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
    const avifName = `${stem}.avif`;
    if (avifName !== fileName) {
      const avifSt = await api.native.call('fs.stat', { path: `${cfg.attachDir}/${avifName}` });
      if (avifSt.exists) {
        try {
          await ensureDbOpen();
          await api.native.call('db.execute', {
            alias: DB_ALIAS,
            sql: 'UPDATE finansiro SET attachment = ? WHERE id = ? OR attachment = ?',
            params: [avifName, item.id, fileName]
          });
          for (const op of operations) {
            if (op.id === item.id || op.attachment === fileName) {
              op.attachment = avifName;
            }
          }
          if (hostEl) renderMainScreen();
        } catch (err) {
          console.warn('Sync avif attachment failed:', err);
        }
        return avifName;
      }
    }
    return null;
  }

  async function openAttachment(item) {
    if (!item?.attachment) return;
    const resolvedName = await resolveAndSyncAttachment(item);
    if (!resolvedName) {
      api.native.call('system.toast', { text: `Файл не найден: ${cfg.attachDir}/${item.attachment}` });
      return;
    }
    const fullPath = `${cfg.attachDir}/${resolvedName}`;
    const ext = resolvedName.includes('.') ? resolvedName.split('.').pop().toLowerCase() : '';
    if (IMAGE_EXTS.has(ext) && api.viewer) {
      api.viewer.open({ name: resolvedName, path: fullPath }, [{ name: resolvedName, path: fullPath }]);
    } else {
      api.native.call('system.openExternal', { path: fullPath });
    }
  }

  async function saveUploadedAttachment(fileObj) {
    const rawName = (fileObj.name || 'file').replace(/[/\\:*?"<>|]/g, '_');
    const dot = rawName.lastIndexOf('.');
    const base = dot > 0 ? rawName.slice(0, dot) : rawName;
    const ext = dot > 0 ? rawName.slice(dot + 1).toLowerCase() : '';

    if (ext && !ALLOWED_ATTACH_EXTS.has(ext)) {
      throw new Error(`Тип файла .${ext} запрещён`);
    }
    if (fileObj.size > MAX_ATTACH_BYTES) {
      throw new Error('Размер файла превышает 5 МБ');
    }

    await api.native.call('fs.mkdir', { path: cfg.attachDir });
    let destName = rawName;
    let idx = 1;
    while (true) {
      const st = await api.native.call('fs.stat', { path: `${cfg.attachDir}/${destName}` });
      if (!st.exists) break;
      destName = ext ? `${base}_${idx}.${ext}` : `${base}_${idx}`;
      idx++;
    }

    const base64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Не удалось прочитать файл'));
      reader.readAsDataURL(fileObj);
    });

    await api.native.call('fs.writeBase64', {
      path: `${cfg.attachDir}/${destName}`,
      base64
    });

    if (destName !== rawName) {
      api.native.call('system.toast', { text: `Сохранено как ${destName}` });
    }
    return destName;
  }

  function openOperationActionMenu(item, canBump) {
    closeActionMenu?.();

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const card = document.createElement('div');
    card.className = 'modal-card';
    card.style.maxWidth = '320px';

    const dayStr = String(item.date || '').slice(0, 10);
    card.innerHTML = `
      <div class="modal-header">
        <span>Операция #${item.id} (${dayStr})</span>
        <button class="btn sm" id="fam-x">✕</button>
      </div>
      <div class="modal-body" style="gap:8px">
        <div style="font-size:12px;color:var(--muted)">
          ${esc(getAccName(item.acc))} · <b>${esc(item.op)} ${formatNumber(item.val)} ${esc(getAccCurrency(item.acc))}</b>
        </div>
        <button class="btn" id="fam-edit">✏️ Edit</button>
        <button class="btn" id="fam-clone">🧬 Clone</button>
        ${canBump ? '<button class="btn" id="fam-bump">🔝 Bump</button>' : ''}
        ${item.op !== 'i' ? '<button class="btn" id="fam-recalc">🔄 Recalc</button>' : ''}
        <button class="btn danger" id="fam-del">❌ Delete</button>
      </div>
    `;
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    const close = () => {
      backdrop.remove();
      closeActionMenu = null;
    };
    closeActionMenu = close;

    card.querySelector('#fam-x').onclick = close;
    backdrop.onclick = (e) => { if (e.target === backdrop) close(); };

    card.querySelector('#fam-edit').onclick = () => {
      close();
      openOperationModal('edit', item);
    };
    card.querySelector('#fam-clone').onclick = () => {
      close();
      openOperationModal('clone', item);
    };
    card.querySelector('#fam-bump')?.addEventListener('click', async () => {
      close();
      try {
        await ensureDbOpen();
        const res = await api.native.call('fin.bump', { alias: DB_ALIAS, id: item.id });
        if (res.newId) highlightedRowId = res.newId;
        await loadAllData(false);
      } catch (err) {
        api.native.call('system.toast', { text: 'Ошибка Bump: ' + err.message });
      }
    });
    card.querySelector('#fam-recalc')?.addEventListener('click', async () => {
      close();
      highlightedRowId = item.id;
      const ok = await api.ui.confirm({
        title: `Пересчитать балансы с ID ${item.id}?`,
        text: `${getAccName(item.acc)} начиная с ${dayStr}`,
        okText: 'Пересчитать'
      });
      if (!ok) return;
      try {
        await ensureDbOpen();
        await api.native.call('fin.recalc', { alias: DB_ALIAS, id: item.id });
        await loadAllData(false);
      } catch (err) {
        api.native.call('system.toast', { text: 'Ошибка Recalc: ' + err.message });
      }
    });
    card.querySelector('#fam-del').onclick = async () => {
      close();
      const ok = await api.ui.confirm({
        title: `Удалить операцию #${item.id}?`,
        text: `${item.op} ${formatNumber(item.val)} ${getAccCurrency(item.acc)}\n${item.info || ''}`,
        okText: 'Удалить',
        danger: true
      });
      if (!ok) return;
      try {
        await ensureDbOpen();
        await api.native.call('fin.delete', { alias: DB_ALIAS, id: item.id });
        await loadAllData(false);
      } catch (err) {
        api.native.call('system.toast', { text: 'Ошибка удаления: ' + err.message });
      }
    };
  }

  async function openOperationModal(mode = 'add', initialData = {}) {
    closeOpModal?.();
    if (mode === 'edit' && initialData?.attachment) {
      await resolveAndSyncAttachment(initialData);
    }

    const today = new Date().toISOString().slice(0, 10);
    const form = mode === 'add'
      ? {
          op: '-',
          val: '',
          date: today,
          info: '',
          acc: filterAccId || accounts[0]?.id || '',
          attachment: null,
          to_acc: accounts[1]?.id || accounts[0]?.id || '',
          to_rate: 1,
          to_val: '',
          ...initialData
        }
      : mode === 'clone'
        ? {
            op: initialData.op === '>-' || initialData.op === '>+' ? '-' : (initialData.op || '-'),
            val: initialData.val ?? '',
            date: String(initialData.date || today).slice(0, 10),
            info: initialData.info || '',
            acc: initialData.acc ?? (accounts[0]?.id || ''),
            attachment: null,
            to_acc: accounts[1]?.id || accounts[0]?.id || '',
            to_rate: 1,
            to_val: ''
          }
        : {
            ...initialData,
            date: String(initialData.date || today).slice(0, 10),
            attachment: initialData.attachment || null
          };

    const isAccountDisabled = mode === 'edit' && ['=', '>-', '>+'].includes(form.op);
    const allowedOps = mode === 'edit' && ['>-', '>+'].includes(form.op)
      ? [form.op]
      : ['+', '-', '>', '=', 'i'];

    const titleMap = { add: 'Добавить операцию', clone: 'Клонировать операцию', edit: `Редактировать #${form.id}` };

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const card = document.createElement('div');
    card.className = 'modal-card';

    card.innerHTML = `
      <div class="modal-header">
        <span>${esc(titleMap[mode])}</span>
        <button class="btn sm" id="fom-x">✕</button>
      </div>
      <div class="modal-body">
        <div class="fin-op-radios" id="fom-ops"></div>
        <div class="fin-row-2">
          <div style="flex:1">
            <div class="field-label">Сумма</div>
            <input class="input" id="fom-val" type="number" step="any" value="${esc(form.val)}">
          </div>
          <div style="flex:1">
            <div class="field-label">Дата</div>
            <input class="input" id="fom-date" type="date" value="${esc(form.date)}">
          </div>
        </div>
        <div class="fin-tags-grid" id="fom-tags"></div>
        <div class="field-label">Комментарий</div>
        <input class="input" id="fom-info" value="${esc(form.info)}" placeholder="Комментарий или #теги...">
        <div class="field-label">Счёт</div>
        <select class="input" id="fom-acc" ${isAccountDisabled ? 'disabled' : ''}>
          ${accounts.map((a) => `<option value="${a.id}" ${Number(a.id) === Number(form.acc) ? 'selected' : ''}>(${a.id}) ${esc(a.acc)}</option>`).join('')}
        </select>
        <div id="fom-transfer-box" style="display:none;flex-direction:column;gap:8px;padding:8px;border:1px solid var(--border);border-radius:8px;background:var(--bg)">
          <div class="field-label">На счёт ➡️</div>
          <select class="input" id="fom-to-acc">
            ${accounts.map((a) => `<option value="${a.id}" ${Number(a.id) === Number(form.to_acc) ? 'selected' : ''}>(${a.id}) ${esc(a.acc)}</option>`).join('')}
          </select>
          <div class="fin-row-2">
            <div style="flex:1">
              <div class="field-label">Курс (Rate)</div>
              <input class="input" id="fom-rate" type="number" step="any" value="${esc(form.to_rate)}">
            </div>
            <div style="flex:1">
              <div class="field-label">Итого (To value)</div>
              <input class="input" id="fom-toval" type="number" step="any" value="${esc(form.to_val)}">
            </div>
          </div>
        </div>
        <div class="field-label">Вложение (чек)</div>
        <div class="fin-drop-zone" id="fom-drop"></div>
        <input type="file" id="fom-file" style="display:none">
        <div class="controls-group" style="justify-content:flex-end;gap:8px;margin-top:4px">
          <button class="btn" id="fom-cancel">Отмена</button>
          <button class="btn primary" id="fom-save">Сохранить</button>
        </div>
      </div>
    `;

    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    const close = () => {
      backdrop.remove();
      closeOpModal = null;
    };
    closeOpModal = close;
    card.querySelector('#fom-x').onclick = close;
    card.querySelector('#fom-cancel').onclick = close;

    const opsWrap = card.querySelector('#fom-ops');
    const valIn = card.querySelector('#fom-val');
    const dateIn = card.querySelector('#fom-date');
    const tagsWrap = card.querySelector('#fom-tags');
    const infoIn = card.querySelector('#fom-info');
    const accSel = card.querySelector('#fom-acc');
    const trBox = card.querySelector('#fom-transfer-box');
    const toAccSel = card.querySelector('#fom-to-acc');
    const rateIn = card.querySelector('#fom-rate');
    const toValIn = card.querySelector('#fom-toval');
    const dropEl = card.querySelector('#fom-drop');
    const fileIn = card.querySelector('#fom-file');
    const saveBtn = card.querySelector('#fom-save');

    let selectedFileObj = null;
    let existingAttachName = typeof form.attachment === 'string' ? form.attachment : null;

    function renderOps() {
      opsWrap.innerHTML = '';
      for (const opCode of allowedOps) {
        const b = document.createElement('div');
        b.className = 'fin-op-radio' + (form.op === opCode ? ' active' : '');
        b.textContent = opCode;
        b.onclick = () => {
          form.op = opCode;
          renderOps();
          syncTransferVisibility();
        };
        opsWrap.appendChild(b);
      }
    }

    function syncTransferVisibility() {
      trBox.style.display = form.op === '>' ? 'flex' : 'none';
      if (form.op === '>' && accSel.value === toAccSel.value) {
        rateIn.value = '1';
        toValIn.value = valIn.value;
      }
    }

    function syncTagButtonsFromInfo() {
      tagsWrap.innerHTML = '';
      for (const t of AVAILABLE_TAGS) {
        const active = hasHashtag(infoIn.value, t.text);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'fin-tag-btn' + (active ? ' active' : '');
        btn.title = t.text;
        btn.textContent = t.emoji;
        btn.onclick = () => {
          infoIn.value = toggleHashtagInText(infoIn.value, t.text);
          syncTagButtonsFromInfo();
        };
        tagsWrap.appendChild(btn);
      }
    }

    function renderAttachmentBox() {
      if (selectedFileObj) {
        dropEl.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;color:var(--text)">
          <span>🧾 ${esc(selectedFileObj.name)}</span>
          <button type="button" class="btn sm" id="fom-rm-file">✕</button>
        </div>`;
        dropEl.querySelector('#fom-rm-file').onclick = (e) => {
          e.stopPropagation();
          selectedFileObj = null;
          existingAttachName = null;
          fileIn.value = '';
          renderAttachmentBox();
        };
      } else if (existingAttachName) {
        dropEl.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;color:var(--text)">
          <span>🧾 ${esc(existingAttachName)}</span>
          <button type="button" class="btn sm" id="fom-rm-file">✕</button>
        </div>`;
        dropEl.querySelector('#fom-rm-file').onclick = (e) => {
          e.stopPropagation();
          existingAttachName = null;
          renderAttachmentBox();
        };
      } else {
        dropEl.textContent = 'Нажмите для выбора файла (чек / фото)';
      }
    }

    dropEl.onclick = () => fileIn.click();
    fileIn.onchange = () => {
      const f = fileIn.files?.[0];
      if (f) {
        selectedFileObj = f;
        renderAttachmentBox();
      }
    };

    valIn.oninput = () => {
      const v = parseFloat(valIn.value);
      const r = parseFloat(rateIn.value);
      if (!Number.isNaN(v) && !Number.isNaN(r)) {
        toValIn.value = String(parseFloat((v * r).toFixed(2)));
      }
    };
    rateIn.oninput = () => {
      const v = parseFloat(valIn.value);
      const r = parseFloat(rateIn.value);
      if (!Number.isNaN(v) && !Number.isNaN(r)) {
        toValIn.value = String(parseFloat((v * r).toFixed(2)));
      }
    };
    toValIn.oninput = () => {
      const v = parseFloat(valIn.value);
      const tv = parseFloat(toValIn.value);
      if (!Number.isNaN(v) && v !== 0 && !Number.isNaN(tv)) {
        rateIn.value = String(parseFloat((tv / v).toFixed(4)));
      }
    };
    accSel.onchange = syncTransferVisibility;
    toAccSel.onchange = syncTransferVisibility;
    infoIn.oninput = syncTagButtonsFromInfo;

    renderOps();
    syncTransferVisibility();
    syncTagButtonsFromInfo();
    renderAttachmentBox();

    saveBtn.onclick = async () => {
      const valNum = Number(valIn.value);
      const dateStr = dateIn.value.trim();
      const infoStr = infoIn.value.trim();
      const accNum = Number(accSel.value);

      if (!form.op || valIn.value.trim() === '' || Number.isNaN(valNum) || !dateStr || !accNum) {
        api.native.call('system.toast', { text: 'Заполните сумму, дату и счёт' });
        return;
      }
      if (form.op !== '=' && !infoStr) {
        api.native.call('system.toast', { text: 'Заполните комментарий или выберите тег' });
        return;
      }
      if (form.op === '>') {
        const toAccNum = Number(toAccSel.value);
        const rateNum = Number(rateIn.value);
        const toValNum = Number(toValIn.value);
        if (!toAccNum || Number.isNaN(rateNum) || Number.isNaN(toValNum) || toValIn.value.trim() === '') {
          api.native.call('system.toast', { text: 'Для перевода укажите счёт назначения, курс и сумму' });
          return;
        }
      }

      saveBtn.disabled = true;
      try {
        let finalAttach = existingAttachName;
        if (selectedFileObj) {
          finalAttach = await saveUploadedAttachment(selectedFileObj);
        }

        await ensureDbOpen();
        if (mode === 'edit') {
          await api.native.call('fin.update', {
            alias: DB_ALIAS,
            id: form.id,
            op: form.op,
            val: valNum,
            date: dateStr,
            info: infoStr,
            acc: accNum,
            attachment: finalAttach
          });
          highlightedRowId = form.id;
        } else {
          const res = await api.native.call('fin.add', {
            alias: DB_ALIAS,
            op: form.op,
            val: valNum,
            date: dateStr,
            info: infoStr,
            acc: accNum,
            to_acc: Number(toAccSel.value),
            to_rate: Number(rateIn.value) || 1,
            to_val: Number(toValIn.value) || valNum,
            attachment: finalAttach
          });
          if (res.id) highlightedRowId = res.id;
        }

        const opYear = Number(dateStr.slice(0, 4));
        if (opYear && opYear !== activeYear) {
          activeYear = opYear;
        }
        close();
        await loadAllData(true);
      } catch (err) {
        api.native.call('system.toast', { text: 'Ошибка: ' + err.message });
        saveBtn.disabled = false;
      }
    };
  }

  function openAccountFormModal(mode = 'add', acc = { acc: '', val: '', cur: '' }) {
    closeAccFormModal?.();
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.style.zIndex = '1150';
    const card = document.createElement('div');
    card.className = 'modal-card';
    card.innerHTML = `
      <div class="modal-header">
        <span>${mode === 'edit' ? `Счёт #${acc.id}` : 'Новый счёт'}</span>
        <button class="btn sm" id="faf-x">✕</button>
      </div>
      <div class="modal-body">
        <div class="field-label">Название (префикс * — скрытый счёт)</div>
        <input class="input" id="faf-name" value="${esc(acc.acc || '')}">
        <div class="field-label">Баланс</div>
        <input class="input" id="faf-val" type="number" step="any" value="${esc(acc.val ?? '')}">
        <div class="field-label">Валюта</div>
        <input class="input" id="faf-cur" value="${esc(acc.cur || '')}" placeholder="RUB, USD, VND...">
        <div class="controls-group" style="justify-content:flex-end;gap:8px;margin-top:4px">
          <button class="btn" id="faf-cancel">Отмена</button>
          <button class="btn primary" id="faf-save">Сохранить</button>
        </div>
      </div>
    `;
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    const close = () => {
      backdrop.remove();
      closeAccFormModal = null;
    };
    closeAccFormModal = close;
    card.querySelector('#faf-x').onclick = close;
    card.querySelector('#faf-cancel').onclick = close;
    backdrop.onclick = (e) => { if (e.target === backdrop) close(); };

    card.querySelector('#faf-save').onclick = async () => {
      const name = card.querySelector('#faf-name').value.trim();
      const valRaw = card.querySelector('#faf-val').value.trim();
      const cur = card.querySelector('#faf-cur').value.trim();
      if (!name || valRaw === '' || Number.isNaN(Number(valRaw)) || !cur) {
        api.native.call('system.toast', { text: 'Заполните все поля счёта' });
        return;
      }
      try {
        await ensureDbOpen();
        if (mode === 'edit') {
          await api.native.call('db.execute', {
            alias: DB_ALIAS,
            sql: 'UPDATE accounts SET acc = ?, val = ?, cur = ? WHERE id = ?',
            params: [name, Number(valRaw), cur, acc.id]
          });
        } else {
          await api.native.call('db.execute', {
            alias: DB_ALIAS,
            sql: 'INSERT INTO accounts (acc, val, cur) VALUES (?, ?, ?)',
            params: [name, Number(valRaw), cur]
          });
        }
        close();
        await loadAllData(false);
        openAccountsModal();
      } catch (err) {
        api.native.call('system.toast', { text: 'Ошибка счёта: ' + err.message });
      }
    };
  }

  function openAccountsModal() {
    closeAccModal?.();

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const card = document.createElement('div');
    card.className = 'modal-card';

    card.innerHTML = `
      <div class="modal-header">
        <div class="controls-group" style="gap:8px">
          <button class="btn sm" id="fac-lock" title="Показать/скрыть * счета (15 мин)">${showHiddenAccounts ? '👁️' : '🔒'}</button>
          <span>Счета (${accounts.length})</span>
        </div>
        <div class="controls-group">
          <button class="btn sm primary" id="fac-add">+ Add</button>
          <button class="btn sm" id="fac-x">✕</button>
        </div>
      </div>
      <div class="modal-body" id="fac-list" style="gap:6px"></div>
    `;

    const listEl = card.querySelector('#fac-list');
    accounts.forEach((acc) => {
      const det = document.createElement('details');
      det.className = 'fin-acc-card';
      det.innerHTML = `
        <summary class="fin-acc-main">
          <span style="font-size:11px;color:var(--muted)">#${acc.id}</span>
          <span class="fin-acc-name">${esc(acc.acc)}</span>
          <span class="fin-acc-bal">${formatNumber(acc.val)} <small style="color:var(--muted)">${esc(acc.cur)}</small></span>
        </summary>
        <div class="fin-acc-actions">
          <button class="btn sm" data-act="filter">🔍 Фильтр</button>
          <button class="btn sm" data-act="edit">✏️ Edit</button>
          <button class="btn sm danger" data-act="del">❌ Delete</button>
        </div>
      `;
      det.querySelector('.fin-acc-name').onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        filterAccId = Number(acc.id);
        close();
        renderMainScreen();
      };
      det.querySelector('[data-act="filter"]').onclick = () => {
        filterAccId = Number(acc.id);
        close();
        renderMainScreen();
      };
      det.querySelector('[data-act="edit"]').onclick = () => {
        openAccountFormModal('edit', acc);
      };
      det.querySelector('[data-act="del"]').onclick = async () => {
        const ok = await api.ui.confirm({
          title: `Удалить счёт #${acc.id}?`,
          text: acc.acc,
          okText: 'Удалить',
          danger: true
        });
        if (!ok) return;
        try {
          await ensureDbOpen();
          await api.native.call('db.execute', {
            alias: DB_ALIAS,
            sql: 'DELETE FROM accounts WHERE id = ?',
            params: [acc.id]
          });
          await loadAllData(false);
          openAccountsModal();
        } catch (err) {
          api.native.call('system.toast', { text: 'Ошибка: ' + err.message });
        }
      };
      listEl.appendChild(det);
    });

    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    const close = () => {
      backdrop.remove();
      closeAccModal = null;
    };
    closeAccModal = close;

    card.querySelector('#fac-x').onclick = close;
    backdrop.onclick = (e) => { if (e.target === backdrop) close(); };
    card.querySelector('#fac-add').onclick = () => openAccountFormModal('add');
    card.querySelector('#fac-lock').onclick = async () => {
      await toggleHiddenMode();
      openAccountsModal();
    };
  }

  function renderMainScreen() {
    if (!hostEl) return;
    hostEl.innerHTML = '';

    // 1. Header с годами
    const hdr = document.createElement('header');
    hdr.className = 'fin-header';

    const topRow = document.createElement('div');
    topRow.className = 'fin-top-row';

    const yearsScroll = document.createElement('div');
    yearsScroll.className = 'fin-years-scroll';
    for (const y of availableYears) {
      const pill = document.createElement('span');
      pill.className = 'fin-year-pill' + (y === activeYear ? ' active' : '');
      pill.textContent = String(y);
      pill.onclick = () => {
        if (y === activeYear) return;
        activeYear = y;
        highlightedRowId = null;
        window.scrollTo(0, 0);
        loadAllData(false);
      };
      yearsScroll.appendChild(pill);
    }
    topRow.appendChild(yearsScroll);
    hdr.appendChild(topRow);

    if (filterAccId) {
      const fb = document.createElement('div');
      fb.className = 'fin-filter-bar';
      fb.innerHTML = `
        <span>🧮 Счёт: <b>[${filterAccId}] ${esc(getAccName(filterAccId))}</b></span>
        <button class="btn sm" id="fin-clr-acc">✕</button>
      `;
      fb.querySelector('#fin-clr-acc').onclick = () => {
        filterAccId = null;
        renderMainScreen();
      };
      hdr.appendChild(fb);
    }

    hostEl.appendChild(hdr);

    // 2. Список операций (мобильный вид list)
    const listWrap = document.createElement('div');
    listWrap.className = 'fin-list';

    const filteredOps = filterAccId
      ? operations.filter((op) => Number(op.acc) === Number(filterAccId))
      : operations;

    if (isLoading) {
      listWrap.innerHTML = '<div class="empty-state">Загрузка операций...</div>';
    } else if (filteredOps.length === 0) {
      listWrap.innerHTML = `<div class="empty-state">Нет операций за ${activeYear} год</div>`;
    } else {
      const dateCounts = {};
      for (const op of filteredOps) {
        const dk = String(op.date || '').slice(0, 10);
        dateCounts[dk] = (dateCounts[dk] || 0) + 1;
      }

      let curMonth = -1;
      let highlightedEl = null;

      for (const item of filteredOps) {
        const dt = new Date(String(item.date || '').replace(' ', 'T'));
        const m = Number.isNaN(dt.getTime()) ? -1 : dt.getMonth();
        if (m >= 0 && m !== curMonth) {
          curMonth = m;
          const mHdr = document.createElement('div');
          mHdr.className = 'fin-month-hdr';
          mHdr.textContent = MONTH_NAMES[m];
          listWrap.appendChild(mHdr);
        }

        const dayStr = Number.isNaN(dt.getTime()) ? '--' : String(dt.getDate()).padStart(2, '0');
        const card = document.createElement('details');
        card.className = `fin-card ${getOpClass(item.op)}${item.id === highlightedRowId ? ' highlight' : ''}`;
        if (item.id === highlightedRowId) highlightedEl = card;

        const infoHtml = stylizeHashtagsHtml(item.info || '');
        const attachHtml = item.attachment
          ? `<a class="fin-attach-link" title="${esc(item.attachment)}">🧾</a>`
          : '';

        card.innerHTML = `
          <summary class="fin-summary">
            <div class="fin-sum-main">
              <span class="fin-col-id">#${item.id}</span>
              <span class="fin-col-day">${dayStr}</span>
              <span class="fin-col-acc">${getAccEmoji(item.acc)}</span>
              <span class="fin-col-op ${getOpTextClass(item.op)}">${esc(item.op)}</span>
              <span class="fin-col-val">${formatNumber(item.val)} ${esc(getAccCurrency(item.acc))}</span>
            </div>
            <div class="fin-sum-preview">${infoHtml}${attachHtml}</div>
          </summary>
          <div class="fin-details-body">
            <div class="fin-info-text">${infoHtml || '<span style="color:var(--muted)">Без комментария</span>'}${attachHtml}</div>
            <div class="fin-meta-row">
              <span>Счёт: <b>${esc(getAccName(item.acc))}</b></span>
              <span>Баланс: <b>${formatNumber(item.balance)}</b></span>
            </div>
          </div>
        `;

        card.querySelectorAll('.fin-attach-link').forEach((a) => {
          a.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            openAttachment(item);
          };
        });

        // Длинный тап по операции открывает меню действий (Edit, Clone, Delete, Bump, Recalc)
        const summaryEl = card.querySelector('.fin-summary');
        const canBump = (dateCounts[String(item.date || '').slice(0, 10)] || 0) > 1;
        let pressTimer = null;
        let startX = 0;
        let startY = 0;
        let moved = false;
        let suppressClick = false;

        const clearPress = () => {
          if (pressTimer) {
            clearTimeout(pressTimer);
            pressTimer = null;
          }
        };

        summaryEl.addEventListener('touchstart', (e) => {
          clearPress();
          if (e.touches.length !== 1 || e.target.closest('.fin-attach-link')) return;
          startX = e.touches[0].clientX;
          startY = e.touches[0].clientY;
          moved = false;
          suppressClick = false;
          pressTimer = setTimeout(() => {
            pressTimer = null;
            if (moved) return;
            suppressClick = true;
            try { navigator.vibrate?.(25); } catch (_) {}
            openOperationActionMenu(item, canBump);
          }, 420);
        }, { passive: true });

        summaryEl.addEventListener('touchmove', (e) => {
          if (e.touches.length !== 1) { clearPress(); return; }
          if (!moved && Math.hypot(e.touches[0].clientX - startX, e.touches[0].clientY - startY) > 10) {
            moved = true;
            clearPress();
          }
        }, { passive: true });

        summaryEl.addEventListener('touchend', clearPress, { passive: true });
        summaryEl.addEventListener('touchcancel', clearPress, { passive: true });
        summaryEl.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          openOperationActionMenu(item, canBump);
        });
        summaryEl.addEventListener('click', (e) => {
          if (suppressClick) {
            suppressClick = false;
            e.preventDefault();
          }
        });

        listWrap.appendChild(card);
      }

      if (highlightedEl) {
        requestAnimationFrame(() => {
          highlightedEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
        setTimeout(() => {
          highlightedRowId = null;
          highlightedEl.classList.remove('highlight');
        }, 2200);
      }
    }

    hostEl.appendChild(listWrap);

    // 3. Нижние плавающие кнопки (Счета / Добавить операцию)
    const fab = document.createElement('div');
    fab.className = 'fin-fab-bottom';
    fab.innerHTML = `
      <button class="btn fin-fab-btn fin-fab-acc" id="fin-btn-acc" title="Счета">💼</button>
      <button class="btn fin-fab-btn fin-fab-add" id="fin-btn-add" title="Добавить операцию">💰</button>
    `;
    fab.querySelector('#fin-btn-acc').onclick = openAccountsModal;
    fab.querySelector('#fin-btn-add').onclick = () => openOperationModal('add');
    hostEl.appendChild(fab);
  }

  checkInitialHiddenLock();

  api.screens.register({
    id: 'finansiro',
    title: 'Финансы',
    icon: '💰',
    order: 40,
    mount: async (host) => {
      hostEl = host;
      checkInitialHiddenLock();
      await loadAllData(true);
      if (savedScrollY > 0 && !highlightedRowId) {
        requestAnimationFrame(() => window.scrollTo(0, savedScrollY));
      }
    },
    unmount: () => {
      savedScrollY = window.scrollY || 0;
      highlightedRowId = null;
      hostEl = null;
    }
  });

  api.settings.registerSection({
    id: 'finansiro',
    title: 'Плагин Финансы (Finansiro)',
    order: 24,
    render: async (el) => {
      const [dbSt, attSt] = await Promise.all([
        api.native.call('fs.exists', { path: cfg.dbPath }),
        api.native.call('fs.stat', { path: cfg.attachDir })
      ]);
      el.innerHTML = `
        <div class="field-label">База данных fin.sqlite ${dbSt.exists ? '✓' : '⚠ НЕ НАЙДЕНА'}</div>
        <input class="input" id="fin-cfg-db" value="${esc(cfg.dbPath)}">
        <div class="field-label">Папка вложений (attach) ${attSt.exists && attSt.isDir ? '✓' : '(создастся автоматически)'}</div>
        <input class="input" id="fin-cfg-att" value="${esc(cfg.attachDir)}">
        <button class="btn primary btn-save-center" id="fin-cfg-save">Сохранить настройки Финансов</button>
      `;
      el.querySelector('#fin-cfg-save').onclick = async () => {
        cfg = {
          dbPath: el.querySelector('#fin-cfg-db').value.trim() || DEFAULTS.dbPath,
          attachDir: el.querySelector('#fin-cfg-att').value.trim().replace(/\/+$/, '') || DEFAULTS.attachDir
        };
        await api.settings.savePluginConfig('finansiro', cfg);
        await api.native.call('system.toast', { text: 'Настройки Финансов сохранены' });
      };
    }
  });

  api.events.on('media:edited', async (ev) => {
    const oldPath = ev?.oldPath || '';
    const oldName = ev?.oldName || '';
    const newName = ev?.newName || '';
    if (!oldName || !newName || oldName === newName) return;
    if (!oldPath.startsWith(cfg.attachDir + '/')) return;
    try {
      await ensureDbOpen();
      await api.native.call('db.execute', {
        alias: DB_ALIAS,
        sql: 'UPDATE finansiro SET attachment = ? WHERE attachment = ?',
        params: [newName, oldName]
      });
      for (const op of operations) {
        if (op.attachment === oldName) op.attachment = newName;
      }
      if (hostEl) renderMainScreen();
    } catch (err) {
      console.warn('Finansiro media:edited sync failed:', err);
    }
  });

  api.events.on('system:back', (ctx) => {
    if (!ctx.handled && closeActionMenu) {
      closeActionMenu();
      ctx.handled = true;
      return;
    }
    if (!ctx.handled && closeAccFormModal) {
      closeAccFormModal();
      ctx.handled = true;
      return;
    }
    if (!ctx.handled && closeAccModal) {
      closeAccModal();
      ctx.handled = true;
      return;
    }
    if (!ctx.handled && closeOpModal) {
      closeOpModal();
      ctx.handled = true;
    }
  }, 65);
}

function esc(v) {
  return String(v || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}
