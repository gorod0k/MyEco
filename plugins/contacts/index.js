export const order = 25;

const DB_ALIAS = 'contacts_bab';
const DEFAULTS = {
  dbPath: '/sdcard/MyEco/data/bab.sqlite',
  pageSize: 50
};

const ALLOWED_TAGS = ['azbyka', 'mamba', 'tinder', 'favourite', 'hlam', 'other', 'badoo', 'sex', 'tg'];

const TAG_META = {
  azbyka: { icon: '📘', cls: '' },
  mamba: { icon: '💘', cls: '' },
  tinder: { icon: '🔥', cls: '' },
  favourite: { icon: '⭐', cls: '' },
  hlam: { icon: '⚠️', cls: '' },
  other: { icon: '🏷️', cls: '' },
  badoo: { icon: '💜', cls: '' },
  sex: { icon: '💋', cls: '' },
  tg: { icon: '✈️', cls: '' },
  '<del>': { icon: '🗑️', cls: 'del' }
};

const LEXER_COLORS = {
  name: '#15803d',
  tel: '#86198f',
  vk: '#2563eb',
  tg: '#0284c7',
  ig: '#db2777',
  fb: '#1d4ed8',
  link: '#0369a1',
  mail: '#b45309',
  birth: '#d97706',
  addr: '#4b5563',
  info: '#374151',
  type: '#4338ca'
};

function INFO_SVG() {
  return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><circle cx="12" cy="8" r="1.2" fill="currentColor" stroke="none"/></svg>`;
}

function ensureCss() {
  const id = 'myeco-contacts-css';
  if (document.getElementById(id)) return;
  const link = document.createElement('link');
  link.id = id;
  link.rel = 'stylesheet';
  link.href = 'https://app.local/plugins/contacts/contacts.css';
  document.head.appendChild(link);
}

function getTagMeta(tag) {
  const low = String(tag || '').trim().toLowerCase();
  return TAG_META[low] || { icon: '🏷️', cls: '' };
}

function parseTypeTokens(raw) {
  return Array.from(new Set(
    String(raw || '')
      .split(/[,\s]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  ));
}

function parseTelArray(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map((x) => String(x).trim()).filter(Boolean);
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.map((x) => String(x).trim()).filter(Boolean);
  } catch (_) {}
  return String(raw).split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
}

function normTel11(raw) {
  let d = String(raw || '').replace(/[^0-9]/g, '');
  if (d.length === 11 && d[0] === '8' && d[1] === '9') d = '7' + d.slice(1);
  if (d.length === 10 && d[0] === '9') d = '7' + d;
  return d;
}

function formatTelDisplay(raw) {
  const d = normTel11(raw);
  if (d.length === 11 && d[0] === '7') {
    return `+7 (${d.slice(1, 4)}) ${d.slice(4, 7)}-${d.slice(7, 9)}-${d.slice(9, 11)}`;
  }
  return String(raw || '');
}

function parseSiteObj(raw) {
  if (!raw) return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch (_) {}
  const txt = String(raw).trim();
  return txt ? { link: [txt] } : {};
}

function siteObjToLines(siteObj) {
  const lines = [];
  for (const [k, vals] of Object.entries(siteObj || {})) {
    const arr = Array.isArray(vals) ? vals : [vals];
    for (const v of arr) {
      const sv = String(v ?? '').trim();
      if (sv) lines.push(`${k} : ${sv}`);
    }
  }
  return lines.join('\n');
}

function linesToSiteObj(text) {
  const res = {};
  for (const rawLine of String(text || '').split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(line)) {
      res.link = res.link || [];
      res.link.push(line);
      continue;
    }
    const idx = line.indexOf(':');
    if (idx > 0) {
      const k = line.slice(0, idx).trim().toLowerCase();
      const v = line.slice(idx + 1).trim();
      if (k && v) {
        res[k] = res[k] || [];
        res[k].push(v);
      }
    } else {
      res.link = res.link || [];
      res.link.push(line);
    }
  }
  return res;
}

function buildSocialUrl(key, val) {
  const v = String(val || '').trim();
  if (!v) return '';
  if (/^(https?:\/\/|tg:\/\/)/i.test(v)) return v;
  const k = String(key || '').toLowerCase();
  const clean = v.replace(/^@+/, '');
  if (k === 'tg') return `https://t.me/${clean}`;
  if (k === 'vk') return /^vk\.com\//i.test(clean) ? `https://${clean}` : `https://vk.com/${clean}`;
  if (k === 'ig') return /^instagram\.com\//i.test(clean) ? `https://${clean}` : `https://instagram.com/${clean}`;
  if (k === 'fb') return /^facebook\.com\//i.test(clean) ? `https://${clean}` : `https://facebook.com/${clean}`;
  return `https://${clean}`;
}

function normalizeBirth(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  let m = s.match(/^(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})$/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{2})$/);
  if (m) {
    const yy = Number(m[3]);
    const yyyy = yy > 30 ? 1900 + yy : 2000 + yy;
    return `${yyyy}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  return s;
}

function formatUtcToLocal(utcStr) {
  const s = String(utcStr || '').trim();
  if (!s) return '—';
  const iso = s.includes('T') ? (s.endsWith('Z') ? s : s + 'Z') : s.replace(' ', 'T') + 'Z';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return s;
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function autoResizeTextarea(ta, maxLines = 10) {
  if (!ta) return;
  ta.rows = 1;
  const cs = getComputedStyle(ta);
  const fs = parseFloat(cs.fontSize) || 14;
  const lhRaw = parseFloat(cs.lineHeight);
  const lh = Number.isFinite(lhRaw) ? lhRaw : fs * 1.4;
  const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
  const brd = (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
  const maxH = Math.ceil(lh * maxLines + pad + brd);
  const minH = Math.ceil(lh * 2 + pad + brd);
  ta.style.height = 'auto';
  const scrollH = ta.scrollHeight + brd;
  const targetH = Math.min(maxH, Math.max(minH, scrollH));
  ta.style.height = `${targetH}px`;
  ta.style.overflowY = scrollH > maxH ? 'auto' : 'hidden';
}

function parseLexerInput(text) {
  const patterns = [
    { re: /^([\w.+-]+@[\w.-]+\.[a-zA-Z]{2,})$/, key: 'mail_auto' },
    { re: /^\s*\+?\s*((?:7|8)?[\s\-]?\(?\d{3}\)?[\s\-]?\d{3}[\s\-]?\d{2}[\s\-]?\d{2})$/, key: 'tel_auto' },
    { re: /^(?:https?:\/\/)?(?:www\.|m\.)?vk\.com\/(.*)/i, key: 'vk' },
    { re: /^vk[\s@](.*)/i, key: 'vk' },
    { re: /^(?:https?:\/\/)?(?:www\.)?instagram\.com\/(.*)/i, key: 'ig' },
    { re: /^ig[\s@](.*)/i, key: 'ig' },
    { re: /^иг[\s@](.*)/i, key: 'ig' },
    { re: /^(?:https?:\/\/)?(?:www\.|m\.)?facebook\.com\/(.*)/i, key: 'fb' },
    { re: /^tg:\/\/user\?id=(\d+)$/i, key: 'tg' },
    { re: /^(?:https?:\/\/)?t\.me\/(.*)/i, key: 'tg' },
    { re: /^tg[\s@](.*)/i, key: 'tg' },
    { re: /^fb[\s@](.*)/i, key: 'fb' },
    { re: /^тг[\s@](.*)/iu, key: 'tg' },
    { re: /^b\s+(.*)/i, key: 'birth' },
    { re: /^m\s+(.*)/i, key: 'mail' },
    { re: /^a\s+(.*)/i, key: 'addr' },
    { re: /^i\s+(.*)/i, key: 'info' },
    { re: /^l\s+(.*)/i, key: 'link' },
    { re: /^t\s+(.*)/i, key: 'type' },
    { re: /^https?:\/\/(.*)/i, key: 'link' },
    { re: /^\/(.*)/, key: 'tel_or_name' },
    { re: /^\.\s*(.*)/, key: 'tel_or_name' }
  ];

  const blocks = [];
  let curLines = [];
  const lines = String(text || '').replace(/\r\n|\r/g, '\n').split('\n');

  const flushBlock = (arr) => {
    if (arr.length === 0) return;
    const tokens = [];
    let error = '';
    for (const str of arr) {
      let matched = false;
      for (const p of patterns) {
        const m = str.match(p.re);
        if (m) {
          let key = p.key;
          let val = (m[1] || '').trim();
          if (key === 'tel_or_name') {
            const nt = normTel11(val);
            if (nt.length >= 10) {
              key = 'tel';
              val = nt;
            } else {
              key = 'name';
            }
          } else if (key === 'tel_auto') {
            const nt = normTel11(val);
            if (nt.length >= 10) {
              key = 'tel';
              val = nt;
            } else {
              error = `Ошибка авто-телефона: ${val}`;
              matched = true;
              break;
            }
          } else if (key === 'mail_auto') {
            key = 'mail';
          } else if (key === 'birth') {
            val = normalizeBirth(val);
          }
          tokens.push({ key, val });
          matched = true;
          break;
        }
      }
      if (!matched) {
        error = `Неизвестный токен: ${str}`;
        break;
      }
    }

    const tels = [];
    const nameParts = [];
    const mails = [];
    const birthParts = [];
    const addrParts = [];
    const infoParts = [];
    const typeParts = [];
    const site = {};

    for (const tk of tokens) {
      if (tk.key === 'tel') tels.push(tk.val);
      else if (tk.key === 'name') nameParts.push(tk.val);
      else if (tk.key === 'mail') mails.push(tk.val);
      else if (tk.key === 'birth') birthParts.push(tk.val);
      else if (tk.key === 'addr') addrParts.push(tk.val);
      else if (tk.key === 'info') infoParts.push(tk.val);
      else if (tk.key === 'type') typeParts.push(tk.val);
      else if (['link', 'vk', 'tg', 'ig', 'fb'].includes(tk.key)) {
        site[tk.key] = site[tk.key] || [];
        site[tk.key].push(tk.val);
      }
    }

    blocks.push({
      error,
      tokens,
      name: nameParts.join(', ').trim(),
      tels,
      mails,
      mail: mails.join('\n').trim(),
      birth: birthParts.join(', ').trim(),
      city: addrParts.join('\n').trim(),
      info: infoParts.join('\n').trim(),
      type: typeParts.length > 0 ? typeParts.join(', ').trim() : 'other',
      site
    });
  };

  for (const rawLine of lines) {
    const s = rawLine.trim();
    if (!s) continue;
    if (s.startsWith('#')) continue;
    if (s === '@') {
      flushBlock(curLines);
      curLines = [];
    } else {
      curLines.push(s);
    }
  }
  if (curLines.length > 0) flushBlock(curLines);
  return blocks;
}

export async function init(api) {
  ensureCss();

  let cfg = await api.settings.loadPluginConfig('contacts', DEFAULTS);
  cfg.pageSize = Math.min(200, Math.max(10, Number(cfg.pageSize) || 50));

  let hostEl = null;
  let dbReady = false;
  let tagCountMap = new Map();
  let searchState = {
    quickQuery: '',
    idExpr: '',
    name: '',
    tel: '',
    site: '',
    city: '',
    info: '',
    types: new Set(),
    showDeleted: false,
    sort: 'id_desc',
    page: 1,
    advOpen: false
  };
  let lastRows = [];
  let lastTotal = 0;
  let savedScrollY = 0;
  let debounceTimer = null;

  let closeEditOverlay = null;
  let closeLexerOverlay = null;
  let closeLexerHelp = null;

  async function ensureDbOpen() {
    const ex = await api.native.call('fs.exists', { path: cfg.dbPath });
    if (!ex.exists) throw new Error(`БД не найдена: ${cfg.dbPath}`);
    await api.native.call('db.open', { alias: DB_ALIAS, path: cfg.dbPath });
    dbReady = true;
  }

  async function loadKnownTypes() {
    try {
      await ensureDbOpen();
      const res = await api.native.call('contacts.listTypes', { alias: DB_ALIAS });
      const nextMap = new Map();
      for (const item of res.types || []) {
        nextMap.set(String(item.tag).toLowerCase(), Number(item.count) || 0);
      }
      tagCountMap = nextMap;
    } catch (_) {
      tagCountMap = new Map();
    }
  }

  async function runSearch(resetPage = false) {
    if (resetPage) searchState.page = 1;
    try {
      await ensureDbOpen();
      const res = await api.native.call('contacts.search', {
        alias: DB_ALIAS,
        quickQuery: searchState.quickQuery,
        idExpr: searchState.idExpr,
        name: searchState.name,
        tel: searchState.tel,
        site: searchState.site,
        city: searchState.city,
        info: searchState.info,
        types: Array.from(searchState.types),
        showDeleted: searchState.showDeleted,
        sort: searchState.sort,
        limit: cfg.pageSize,
        offset: (searchState.page - 1) * cfg.pageSize
      });
      lastRows = res.rows || [];
      lastTotal = Number(res.total) || 0;
    } catch (err) {
      lastRows = [];
      lastTotal = 0;
      api.native.call('system.toast', { text: 'Ошибка БД: ' + err.message });
    }
    if (hostEl) renderResultsOnly();
  }

  function openExternalUrl(url) {
    if (!url) return;
    api.native.call('intent.start', {
      mode: 'activity',
      action: 'android.intent.action.VIEW',
      dataUri: url,
      flags: ['FLAG_ACTIVITY_NEW_TASK']
    }).catch(() => {
      api.native.call('system.toast', { text: 'Не удалось открыть ссылку' });
    });
  }

  async function copyText(val, label = 'Скопировано') {
    try {
      await navigator.clipboard.writeText(String(val || ''));
      api.native.call('system.toast', { text: label });
    } catch (_) {
      api.native.call('system.toast', { text: 'Не удалось скопировать' });
    }
  }

  function renderChipElement(tag, { active = false, clickable = false, count = null, suffix = '', onClick = null } = {}) {
    const meta = getTagMeta(tag);
    const el = document.createElement('span');
    el.className = `ct-chip ${clickable ? '' : 'sm'} ${meta.cls} ${active ? 'active' : ''}`.trim();
    const countTxt = count !== null ? ` (${count})` : '';
    el.innerHTML = `<span>${meta.icon}</span><span>${esc(tag)}${countTxt}${suffix ? ' ' + esc(suffix) : ''}</span>`;
    if (clickable && onClick) {
      el.onclick = onClick;
    }
    return el;
  }

  async function openContactModal(contactId = null) {
    closeEditOverlay?.();

    let row = {
      id: 0,
      name: '',
      age: '',
      city: '',
      mail: '',
      site: '{}',
      type: '',
      info: '',
      tel: '[]',
      upd_at: '',
      birth: ''
    };

    if (contactId) {
      try {
        await ensureDbOpen();
        const res = await api.native.call('db.query', {
          alias: DB_ALIAS,
          sql: 'SELECT * FROM bab WHERE id = ?',
          params: [contactId]
        });
        if (!res.rows || res.rows.length === 0) {
          api.native.call('system.toast', { text: `Контакт #${contactId} не найден` });
          return;
        }
        row = res.rows[0];
      } catch (err) {
        api.native.call('system.toast', { text: 'Ошибка чтения: ' + err.message });
        return;
      }
    }

    const isNew = !contactId;
    const tels = parseTelArray(row.tel);
    if (tels.length === 0 && isNew) tels.push('');
    const siteObj = parseSiteObj(row.site);
    const activeTypes = new Set(parseTypeTokens(row.type));
    const isDeleted = activeTypes.has('<del>');

    const overlay = document.createElement('div');
    overlay.className = 'ct-overlay';

    const hdr = document.createElement('div');
    hdr.className = 'ct-overlay-header';
    hdr.innerHTML = `
      <div style="font-weight:700;font-size:15px">${isNew ? 'Новый контакт' : `Контакт #${row.id}`}</div>
      <div class="controls-group">
        ${!isNew ? `<button class="btn sm ${isDeleted ? 'primary' : 'danger'}" id="ct-soft-del">${isDeleted ? 'Восстановить' : 'Удалить'}</button>` : ''}
        <button class="btn sm" id="ct-close">✕</button>
      </div>
    `;

    const body = document.createElement('div');
    body.className = 'ct-overlay-body';

    // 1. Вверху — Имя
    const nameIn = addField(body, 'Имя *', 'input', row.name || '');

    // 2. Сразу под именем — Телефоны (в одной строке: ввод + TG + WA + копир + удалить) и кнопка "+"
    const telLblRow = document.createElement('div');
    telLblRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-top:2px';
    telLblRow.innerHTML = `<span class="field-label">Телефоны</span><button class="btn sm icon-btn" id="ct-add-tel" title="Добавить телефон">+</button>`;
    body.appendChild(telLblRow);

    const telListEl = document.createElement('div');
    telListEl.style.cssText = 'display:flex;flex-direction:column;gap:6px';
    body.appendChild(telListEl);

    function drawTelInputs() {
      telListEl.innerHTML = '';
      tels.forEach((t, idx) => {
        const r = document.createElement('div');
        r.className = 'ct-tel-edit-row';

        const inp = document.createElement('input');
        inp.className = 'input';
        inp.type = 'tel';
        inp.placeholder = '+7...';
        inp.value = t;

        const tgBtn = document.createElement('button');
        tgBtn.className = 'btn sm';
        tgBtn.textContent = 'TG';

        const waBtn = document.createElement('button');
        waBtn.className = 'btn sm';
        waBtn.textContent = 'WA';

        const cpBtn = document.createElement('button');
        cpBtn.className = 'btn sm';
        cpBtn.textContent = '📋';
        cpBtn.title = 'Копировать';

        const del = document.createElement('button');
        del.className = 'btn sm icon-btn';
        del.textContent = '✕';

        const syncTelBtns = () => {
          const d11 = normTel11(inp.value);
          const ok = d11.length >= 10;
          tgBtn.disabled = !ok;
          waBtn.disabled = !ok;
          cpBtn.disabled = !inp.value.trim();
        };
        syncTelBtns();

        inp.oninput = (ev) => {
          tels[idx] = ev.target.value;
          syncTelBtns();
        };
        tgBtn.onclick = () => {
          const d11 = normTel11(inp.value);
          if (d11.length >= 10) openExternalUrl(`https://t.me/+${d11}`);
        };
        waBtn.onclick = () => {
          const d11 = normTel11(inp.value);
          if (d11.length >= 10) openExternalUrl(`https://wa.me/${d11}`);
        };
        cpBtn.onclick = () => {
          if (inp.value.trim()) copyText(inp.value.trim(), 'Телефон скопирован');
        };
        del.onclick = () => {
          tels.splice(idx, 1);
          drawTelInputs();
        };

        r.append(inp, tgBtn, waBtn, cpBtn, del);
        telListEl.appendChild(r);
      });
    }
    drawTelInputs();
    telLblRow.querySelector('#ct-add-tel').onclick = () => {
      tels.push('');
      drawTelInputs();
      telListEl.lastElementChild?.querySelector('input')?.focus();
    };

    // 3. Далее — только плашки установленных тегов и поле "+ тег"
    const typeLbl = document.createElement('div');
    typeLbl.className = 'field-label';
    typeLbl.textContent = 'Теги';
    body.appendChild(typeLbl);

    const chipsBox = document.createElement('div');
    chipsBox.className = 'ct-types-wrap';
    body.appendChild(chipsBox);

    const tagAddWrap = document.createElement('div');
    tagAddWrap.className = 'ct-tag-add-wrap';
    const tagInputRow = document.createElement('div');
    tagInputRow.className = 'ct-tel-edit-row';
    const customTagIn = document.createElement('input');
    customTagIn.className = 'input';
    customTagIn.placeholder = 'Добавить тег...';
    const customTagBtn = document.createElement('button');
    customTagBtn.className = 'btn sm';
    customTagBtn.textContent = '+ тег';
    tagInputRow.append(customTagIn, customTagBtn);

    const tagDropdown = document.createElement('div');
    tagDropdown.className = 'ct-tag-dropdown';
    tagDropdown.style.display = 'none';

    tagAddWrap.append(tagInputRow, tagDropdown);
    body.appendChild(tagAddWrap);

    function drawTypeChips() {
      chipsBox.innerHTML = '';
      const installed = Array.from(activeTypes);
      if (installed.length === 0) {
        const none = document.createElement('span');
        none.style.cssText = 'font-size:12px;color:var(--muted)';
        none.textContent = 'Теги не выбраны';
        chipsBox.appendChild(none);
      } else {
        for (const tag of installed) {
          const isDelTag = tag === '<del>';
          const chip = renderChipElement(tag, {
            active: !isDelTag,
            clickable: !isDelTag,
            suffix: isDelTag ? '' : '✕',
            onClick: () => {
              activeTypes.delete(tag);
              drawTypeChips();
              if (tagDropdown.style.display !== 'none') renderTagDropdown();
            }
          });
          chipsBox.appendChild(chip);
        }
      }
    }

    function renderTagDropdown() {
      const q = customTagIn.value.trim().toLowerCase();
      const candidates = ALLOWED_TAGS.filter((t) => !activeTypes.has(t) && (!q || t.includes(q)));
      tagDropdown.innerHTML = '';
      if (candidates.length === 0) {
        tagDropdown.style.display = 'none';
        return;
      }
      for (const tag of candidates) {
        const chip = renderChipElement(tag, {
          active: false,
          clickable: true,
          onClick: () => {
            activeTypes.add(tag);
            customTagIn.value = '';
            drawTypeChips();
            renderTagDropdown();
          }
        });
        tagDropdown.appendChild(chip);
      }
      tagDropdown.style.display = 'flex';
    }

    drawTypeChips();

    customTagIn.onfocus = () => renderTagDropdown();
    customTagIn.oninput = () => renderTagDropdown();
    customTagIn.onblur = () => {
      setTimeout(() => { tagDropdown.style.display = 'none'; }, 160);
    };
    const addCustomTag = () => {
      const nt = customTagIn.value.trim().toLowerCase().replace(/[,]+/g, '');
      if (!nt) {
        renderTagDropdown();
        customTagIn.focus();
        return;
      }
      activeTypes.add(nt);
      customTagIn.value = '';
      tagDropdown.style.display = 'none';
      drawTypeChips();
    };
    customTagBtn.onclick = addCustomTag;
    customTagIn.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') addCustomTag();
    });

    // 4. Остальные поля
    const cityIn = addField(body, 'Город / Адрес', 'textarea', row.city || '', '', 1);
    cityIn.classList.add('ct-auto-ta');
    cityIn.addEventListener('input', () => autoResizeTextarea(cityIn, 6));

    const birthIn = addField(body, 'Дата рождения', 'input', row.birth || '', 'ГГГГ-ММ-ДД или ДД.ММ.ГГГГ');

    let ageVal = String(row.age || '').trim();
    let ageIn = null;
    if (ageVal && ageVal !== '0') {
      ageIn = addField(body, 'Age', 'input', ageVal);
    }

    // Сайты (авто-высота, max 10 строк, скролл) + кликабельные ссылки
    const siteIn = addField(body, 'Сайты / Соцсети (формат "ключ : значение")', 'textarea', siteObjToLines(siteObj), '', 2);
    siteIn.classList.add('ct-auto-ta');

    const siteLinksRow = document.createElement('div');
    siteLinksRow.className = 'controls-group';
    body.appendChild(siteLinksRow);

    function drawSiteQuickLinks() {
      siteLinksRow.innerHTML = '';
      const parsed = linesToSiteObj(siteIn.value);
      for (const [k, vals] of Object.entries(parsed)) {
        const arr = Array.isArray(vals) ? vals : [vals];
        for (const v of arr) {
          const url = buildSocialUrl(k, v);
          if (!url) continue;
          const b = document.createElement('button');
          b.className = 'btn sm';
          b.textContent = `${k}: ${v}`;
          b.onclick = () => openExternalUrl(url);
          siteLinksRow.appendChild(b);
        }
      }
      siteLinksRow.style.display = siteLinksRow.childNodes.length > 0 ? 'flex' : 'none';
    }
    drawSiteQuickLinks();
    siteIn.addEventListener('input', () => {
      autoResizeTextarea(siteIn, 10);
      drawSiteQuickLinks();
    });

    // Инфо (авто-высота, max 10 строк, скролл)
    const infoIn = addField(body, 'Инфо', 'textarea', row.info || '', '', 2);
    infoIn.classList.add('ct-auto-ta');
    infoIn.addEventListener('input', () => autoResizeTextarea(infoIn, 10));

    // Mail (textarea для сохранения переносов при нескольких адресах) + кнопка копировать
    const mailLbl = document.createElement('div');
    mailLbl.className = 'field-label';
    mailLbl.textContent = 'Mail';
    const mailRow = document.createElement('div');
    mailRow.className = 'ct-tel-edit-row';
    const mailIn = document.createElement('textarea');
    mailIn.className = 'input ct-auto-ta';
    mailIn.rows = 1;
    mailIn.value = row.mail || '';
    mailIn.addEventListener('input', () => autoResizeTextarea(mailIn, 4));
    const mailCp = document.createElement('button');
    mailCp.className = 'btn sm';
    mailCp.textContent = '📋';
    mailCp.title = 'Копировать Email';
    mailCp.onclick = () => {
      if (mailIn.value.trim()) copyText(mailIn.value.trim(), 'Email скопирован');
    };
    mailRow.append(mailIn, mailCp);
    body.append(mailLbl, mailRow);

    if (!isNew) {
      const updEl = document.createElement('div');
      updEl.style.cssText = 'font-size:11px;color:var(--muted)';
      updEl.textContent = `Обновлено: ${formatUtcToLocal(row.upd_at)}`;
      body.appendChild(updEl);
    }

    const footer = document.createElement('div');
    footer.className = 'ct-overlay-footer';
    footer.innerHTML = `<button class="btn primary btn-save-center" style="margin:0" id="ct-save">${isNew ? 'Создать контакт' : 'Сохранить'}</button>`;

    overlay.append(hdr, body, footer);
    document.body.appendChild(overlay);

    const resizeAll = () => {
      autoResizeTextarea(cityIn, 6);
      autoResizeTextarea(siteIn, 10);
      autoResizeTextarea(infoIn, 10);
      autoResizeTextarea(mailIn, 4);
    };
    resizeAll();
    requestAnimationFrame(resizeAll);
    setTimeout(resizeAll, 60);

    const close = () => {
      overlay.remove();
      closeEditOverlay = null;
    };
    closeEditOverlay = close;
    hdr.querySelector('#ct-close').onclick = close;

    if (!isNew) {
      hdr.querySelector('#ct-soft-del').onclick = async () => {
        const nextTypes = new Set(activeTypes);
        if (isDeleted) nextTypes.delete('<del>');
        else nextTypes.add('<del>');

        const ok = await api.ui.confirm({
          title: isDeleted ? 'Восстановить контакт?' : 'Пометить как удалённый (<del>)?',
          text: row.name,
          okText: isDeleted ? 'Восстановить' : 'Удалить',
          danger: !isDeleted
        });
        if (!ok) return;

        try {
          await ensureDbOpen();
          await api.native.call('db.execute', {
            alias: DB_ALIAS,
            sql: 'UPDATE bab SET type = ? WHERE id = ?',
            params: [Array.from(nextTypes).join(', '), row.id]
          });
          api.native.call('system.toast', { text: isDeleted ? 'Контакт восстановлен' : 'Помечено тегом <del>' });
          close();
          await loadKnownTypes();
          await runSearch(false);
        } catch (err) {
          api.native.call('system.toast', { text: 'Ошибка: ' + err.message });
        }
      };
    }

    footer.querySelector('#ct-save').onclick = async () => {
      const nameVal = nameIn.value.trim();
      if (!nameVal) {
        api.native.call('system.toast', { text: 'Укажите имя контакта' });
        nameIn.focus();
        return;
      }

      const cleanTels = tels
        .map((t) => {
          const trimmed = t.trim();
          if (!trimmed) return '';
          if (/[a-zA-Zа-яА-ЯёЁ]/.test(trimmed)) return trimmed;
          const n11 = normTel11(trimmed);
          return n11.length >= 10 ? n11 : trimmed;
        })
        .filter(Boolean);
      const telJson = JSON.stringify(Array.from(new Set(cleanTels)));
      const siteJson = JSON.stringify(linesToSiteObj(siteIn.value));
      const birthVal = normalizeBirth(birthIn.value);
      const typeVal = Array.from(activeTypes).join(', ');
      const finalAge = ageIn ? ageIn.value.trim() : ageVal;

      try {
        await ensureDbOpen();
        if (isNew) {
          await api.native.call('db.execute', {
            alias: DB_ALIAS,
            sql: `INSERT INTO bab (name, age, city, mail, site, type, info, tel, birth, upd_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
            params: [
              nameVal,
              finalAge,
              cityIn.value.trim(),
              mailIn.value.trim(),
              siteJson,
              typeVal || 'other',
              infoIn.value.trim(),
              telJson,
              birthVal
            ]
          });
          api.native.call('system.toast', { text: 'Контакт создан' });
        } else {
          await api.native.call('db.execute', {
            alias: DB_ALIAS,
            sql: `UPDATE bab SET name = ?, age = ?, city = ?, mail = ?, site = ?, type = ?, info = ?, tel = ?, birth = ?, upd_at = datetime('now') WHERE id = ?`,
            params: [
              nameVal,
              finalAge,
              cityIn.value.trim(),
              mailIn.value.trim(),
              siteJson,
              typeVal,
              infoIn.value.trim(),
              telJson,
              birthVal,
              row.id
            ]
          });
          api.native.call('system.toast', { text: 'Изменения сохранены' });
        }
        close();
        await loadKnownTypes();
        await runSearch(false);
      } catch (err) {
        api.native.call('system.toast', { text: 'Ошибка сохранения: ' + err.message });
      }
    };
  }

  function addField(parent, label, tag, value, placeholder = '', rows = 3) {
    const lbl = document.createElement('div');
    lbl.className = 'field-label';
    lbl.textContent = label;
    const el = document.createElement(tag);
    el.className = 'input';
    el.value = value;
    if (placeholder) el.placeholder = placeholder;
    if (tag === 'textarea') el.rows = rows;
    parent.append(lbl, el);
    return el;
  }

  function openLexerModal() {
    closeLexerOverlay?.();

    const overlay = document.createElement('div');
    overlay.className = 'ct-overlay';

    const hdr = document.createElement('div');
    hdr.className = 'ct-overlay-header';
    hdr.innerHTML = `
      <div style="font-weight:700;font-size:15px">@ Лексер (пакетный импорт)</div>
      <button class="btn sm icon-btn" id="ctl-info" title="Синтаксис Лексера">${INFO_SVG()}</button>
    `;

    const body = document.createElement('div');
    body.className = 'ct-overlay-body ct-lex-body';

    const ta = document.createElement('textarea');
    ta.className = 'input ct-lex-ta';
    ta.placeholder = '/Аня\n+79991234567\ntg @anya_k\na Москва\nt mamba\n@';

    const btnRow = document.createElement('div');
    btnRow.className = 'controls-group';
    btnRow.innerHTML = `
      <button class="btn sm" id="ctl-paste">Вставить из буфера</button>
      <button class="btn sm" id="ctl-clear">Очистить</button>
      <button class="btn sm primary" id="ctl-check">Проверить</button>
    `;

    const previewBox = document.createElement('div');
    previewBox.style.cssText = 'display:none;flex-direction:column;gap:8px';

    body.append(ta, btnRow, previewBox);

    const footer = document.createElement('div');
    footer.className = 'ct-overlay-footer';
    const commitBtn = document.createElement('button');
    commitBtn.className = 'btn primary btn-save-center';
    commitBtn.style.margin = '0';
    commitBtn.disabled = true;
    commitBtn.textContent = '✓ Добавить в БД';
    footer.appendChild(commitBtn);

    overlay.append(hdr, body, footer);
    document.body.appendChild(overlay);

    let parsedBlocks = [];

    const openHelpModal = () => {
      closeLexerHelp?.();
      const mb = document.createElement('div');
      mb.className = 'modal-backdrop';
      const mc = document.createElement('div');
      mc.className = 'modal-card';
      mc.innerHTML = `
        <div class="modal-header">
          <span>Синтаксис @ Лексера</span>
          <button class="btn sm" id="ctlh-x">✕</button>
        </div>
        <div class="modal-body" style="font-size:12.5px;line-height:1.45">
          <div><b>@</b> (на отдельной строке) — разделитель анкет</div>
          <div><b># ...</b> — комментарий (строка игнорируется)</div>
          <div><b>/ ...</b> или <b>. ...</b> — имя или телефон (если ≥10 цифр → телефон, иначе имя)</div>
          <div><b>Автоопределение:</b> РФ-номера (<code>+7</code>/<code>8</code>/<code>9...</code>) и email</div>
          <div><b>Соцсети и ссылки:</b></div>
          <div class="logs-box" style="max-height:none">VK: vk.com/..., vk @..., vk ...
IG: instagram.com/..., ig @..., иг @...
TG: t.me/..., tg @..., тг @..., tg://user?id=...
FB: facebook.com/..., fb @...
Link: https://... или l ...</div>
          <div><b>Префиксы полей:</b></div>
          <div>• <code>a ...</code> — город / адрес (<code>city</code>)</div>
          <div>• <code>i ...</code> — инфо (<code>info</code>)</div>
          <div>• <code>b ...</code> — дата рождения (нормализуется в <code>ГГГГ-ММ-ДД</code>)</div>
          <div>• <code>m ...</code> — email (<code>mail</code>)</div>
          <div>• <code>t ...</code> — тип / тег (<code>type</code>)</div>
          <button class="btn primary btn-save-center" id="ctlh-ok">Понятно</button>
        </div>
      `;
      mb.appendChild(mc);
      document.body.appendChild(mb);
      const closeH = () => {
        mb.remove();
        closeLexerHelp = null;
      };
      closeLexerHelp = closeH;
      mc.querySelector('#ctlh-x').onclick = closeH;
      mc.querySelector('#ctlh-ok').onclick = closeH;
      mb.onclick = (e) => { if (e.target === mb) closeH(); };
    };

    const close = () => {
      closeLexerHelp?.();
      overlay.remove();
      closeLexerOverlay = null;
    };
    closeLexerOverlay = close;
    hdr.querySelector('#ctl-info').onclick = openHelpModal;

    btnRow.querySelector('#ctl-paste').onclick = async () => {
      try {
        const clip = await navigator.clipboard.readText();
        if (clip) {
          ta.value = ta.value ? `${ta.value.trimEnd()}\n@\n${clip}` : clip;
        }
      } catch (_) {
        api.native.call('system.toast', { text: 'Нет доступа к буферу, вставьте вручную' });
      }
    };

    btnRow.querySelector('#ctl-clear').onclick = () => {
      ta.value = '';
      parsedBlocks = [];
      previewBox.innerHTML = '';
      previewBox.style.display = 'none';
      body.classList.remove('has-preview');
      commitBtn.disabled = true;
      commitBtn.textContent = '✓ Добавить в БД';
    };

    btnRow.querySelector('#ctl-check').onclick = async () => {
      body.classList.add('has-preview');
      previewBox.style.display = 'flex';
      previewBox.innerHTML = '<div style="color:var(--muted);font-size:12px">Разбор и проверка дублей в БД...</div>';
      parsedBlocks = parseLexerInput(ta.value);
      if (parsedBlocks.length === 0) {
        previewBox.innerHTML = '<div style="color:var(--muted);font-size:12px">Нет записей для разбора</div>';
        commitBtn.disabled = true;
        return;
      }

      let matchesByIdx = [];
      try {
        await ensureDbOpen();
        const queries = parsedBlocks.map((b) => ({
          tels: b.tels,
          site: b.site,
          mails: b.mails
        }));
        const res = await api.native.call('contacts.findDuplicates', {
          alias: DB_ALIAS,
          queries
        });
        matchesByIdx = res.matches || [];
      } catch (err) {
        api.native.call('system.toast', { text: 'Ошибка проверки дублей: ' + err.message });
      }

      previewBox.innerHTML = '';
      let hasErrors = false;
      let validCount = 0;

      parsedBlocks.forEach((blk, idx) => {
        const card = document.createElement('div');
        card.className = 'ct-lex-card';

        if (blk.error) {
          hasErrors = true;
          card.style.borderColor = 'var(--danger)';
          card.innerHTML = `<div style="color:#fca5a5;font-size:12px;font-weight:600">Анкета #${idx + 1}: ${esc(blk.error)}</div>`;
          previewBox.appendChild(card);
          return;
        }

        if (!blk.name) {
          hasErrors = true;
          card.style.borderColor = 'var(--danger)';
          card.innerHTML = `<div style="color:#fca5a5;font-size:12px;font-weight:600">Анкета #${idx + 1}: не указано имя</div>`;
          previewBox.appendChild(card);
          return;
        }

        validCount++;
        const tagsWrap = document.createElement('div');
        tagsWrap.className = 'ct-lex-tags';
        for (const tk of blk.tokens) {
          const tEl = document.createElement('span');
          tEl.className = 'ct-lex-tag';
          const bg = LEXER_COLORS[tk.key] || '#374151';
          tEl.innerHTML = `<span class="ct-lex-k" style="background:${bg}">${esc(tk.key)}</span><span class="ct-lex-v">${esc(tk.val)}</span>`;
          tagsWrap.appendChild(tEl);
        }
        card.appendChild(tagsWrap);

        const hits = matchesByIdx[idx] || [];
        for (const h of hits) {
          const viaStr = (h.via || []).join(', ');
          const dupEl = document.createElement('div');
          dupEl.className = 'ct-lex-dup';
          dupEl.textContent = `Уже в БД #${h.id}: ${h.name} [${h.type || '—'}] · ${h.tel} (совпало: ${viaStr})`;
          dupEl.onclick = () => openContactModal(h.id);
          card.appendChild(dupEl);
        }

        previewBox.appendChild(card);
      });

      commitBtn.disabled = hasErrors || validCount === 0;
      commitBtn.textContent = `✓ Добавить в БД (${validCount})`;
      previewBox.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };

    commitBtn.onclick = async () => {
      if (parsedBlocks.length === 0 || parsedBlocks.some((b) => b.error || !b.name)) return;
      try {
        await ensureDbOpen();
        const sql = `INSERT INTO bab (tel, name, birth, mail, site, city, info, type, upd_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`;
        const stmts = parsedBlocks.map((b) => ({
          sql,
          params: [
            JSON.stringify(b.tels),
            b.name,
            b.birth,
            b.mail,
            JSON.stringify(b.site),
            b.city,
            b.info,
            b.type
          ]
        }));
        await api.native.call('db.transaction', { alias: DB_ALIAS, statements: stmts });
        api.native.call('system.toast', { text: `Добавлено анкет: ${stmts.length}` });
        close();
        await loadKnownTypes();
        await runSearch(true);
      } catch (err) {
        api.native.call('system.toast', { text: 'Ошибка вставки: ' + err.message });
      }
    };
  }

  let resultsHost = null;

  function renderResultsOnly() {
    if (!resultsHost) return;
    resultsHost.innerHTML = '';

    const totalPages = Math.max(1, Math.ceil(lastTotal / cfg.pageSize));
    const statLine = document.createElement('div');
    statLine.style.cssText = 'font-size:12px;color:var(--muted);padding:0 2px';
    statLine.textContent = `Найдено: ${lastTotal} · стр. ${searchState.page} из ${totalPages}`;
    resultsHost.appendChild(statLine);

    if (lastRows.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = dbReady ? 'Ничего не найдено' : 'Проверьте путь к bab.sqlite в Настройках';
      resultsHost.appendChild(empty);
      return;
    }

    const list = document.createElement('div');
    list.className = 'ct-list';

    for (const r of lastRows) {
      const tokens = parseTypeTokens(r.type);
      const isDel = tokens.includes('<del>');
      const tels = parseTelArray(r.tel);

      const card = document.createElement('div');
      card.className = 'ct-card' + (isDel ? ' is-del' : '');

      const head = document.createElement('div');
      head.className = 'ct-card-head';
      head.innerHTML = `
        <div class="ct-card-name">${esc(r.name)}</div>
        <div class="ct-card-id">#${r.id}</div>
      `;
      card.appendChild(head);

      if (tokens.length > 0) {
        const chips = document.createElement('div');
        chips.className = 'ct-types-wrap';
        for (const t of tokens) {
          chips.appendChild(renderChipElement(t));
        }
        card.appendChild(chips);
      }

      const sub = document.createElement('div');
      sub.className = 'ct-card-sub';
      const parts = [];
      if (tels.length > 0) parts.push(`📞 ${tels.map(formatTelDisplay).join(', ')}`);
      if (r.city) parts.push(`📍 ${String(r.city).replace(/\s*\n+\s*/g, ', ')}`);
      if (r.birth) parts.push(`🎂 ${r.birth}`);
      sub.textContent = parts.join('   ');
      if (parts.length > 0) card.appendChild(sub);

      card.onclick = () => openContactModal(r.id);
      list.appendChild(card);
    }
    resultsHost.appendChild(list);

    if (totalPages > 1) {
      const pag = document.createElement('div');
      pag.className = 'pagination';

      const goPage = (p) => {
        searchState.page = p;
        window.scrollTo(0, 0);
        runSearch(false);
      };

      if (searchState.page > 1) {
        const prev = document.createElement('button');
        prev.className = 'btn sm';
        prev.textContent = '« Пред';
        prev.onclick = () => goPage(searchState.page - 1);
        pag.appendChild(prev);
      }
      const info = document.createElement('span');
      info.className = 'page-info';
      info.textContent = `${searchState.page} / ${totalPages}`;
      pag.appendChild(info);

      if (searchState.page < totalPages) {
        const next = document.createElement('button');
        next.className = 'btn sm';
        next.textContent = 'След »';
        next.onclick = () => goPage(searchState.page + 1);
        pag.appendChild(next);
      }
      resultsHost.appendChild(pag);
    }
  }

  function renderMainScreen() {
    if (!hostEl) return;
    hostEl.innerHTML = '';

    const page = document.createElement('div');
    page.className = 'screen-page';

    const top = document.createElement('div');
    top.className = 'ct-topbar';
    top.innerHTML = `
      <div class="screen-title-bar" style="padding-right:0">Контакты</div>
      <div class="controls-group">
        <button class="btn sm primary" id="ct-btn-add">+ Добавить</button>
        <button class="btn sm" id="ct-btn-lexer">@ Лексер</button>
      </div>
    `;
    top.querySelector('#ct-btn-add').onclick = () => openContactModal(null);
    top.querySelector('#ct-btn-lexer').onclick = () => openLexerModal();
    page.appendChild(top);

    const searchPanel = document.createElement('div');
    searchPanel.className = 'ct-search-panel';

    const quickRow = document.createElement('div');
    quickRow.className = 'ct-quick-row';

    const searchBox = document.createElement('div');
    searchBox.className = 'ct-search-box';

    const quickIn = document.createElement('input');
    quickIn.className = 'input ct-search-in';
    quickIn.type = 'text';
    quickIn.setAttribute('inputmode', 'search');
    quickIn.setAttribute('enterkeyhint', 'search');
    quickIn.placeholder = 'Быстрый поиск (имя, тел, сайт, город, инфо)...';
    quickIn.value = searchState.quickQuery;

    const clearQuickBtn = document.createElement('button');
    clearQuickBtn.className = 'ct-search-clear';
    clearQuickBtn.type = 'button';
    clearQuickBtn.title = 'Очистить поиск';
    clearQuickBtn.textContent = '✕';
    clearQuickBtn.onclick = () => {
      quickIn.value = '';
      searchState.quickQuery = '';
      clearTimeout(debounceTimer);
      runSearch(true);
      quickIn.focus();
    };

    searchBox.append(quickIn, clearQuickBtn);

    const advToggleBtn = document.createElement('button');
    advToggleBtn.className = 'btn sm' + (searchState.advOpen ? ' active' : '');
    advToggleBtn.textContent = 'Фильтры';

    quickRow.append(searchBox, advToggleBtn);
    searchPanel.appendChild(quickRow);

    quickIn.addEventListener('input', () => {
      searchState.quickQuery = quickIn.value;
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => runSearch(true), 250);
    });

    // Фильтры строго по 9 разрешённым тегам
    const typesBox = document.createElement('div');
    typesBox.className = 'ct-types-wrap';
    for (const tag of ALLOWED_TAGS) {
      const cnt = tagCountMap.has(tag) ? tagCountMap.get(tag) : null;
      typesBox.appendChild(renderChipElement(tag, {
        active: searchState.types.has(tag),
        clickable: true,
        count: cnt,
        onClick: () => {
          if (searchState.types.has(tag)) searchState.types.delete(tag);
          else searchState.types.add(tag);
          renderMainScreen();
          runSearch(true);
        }
      }));
    }
    searchPanel.appendChild(typesBox);

    const optRow = document.createElement('div');
    optRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:12px';
    optRow.innerHTML = `
      <label style="display:flex;align-items:center;gap:5px;cursor:pointer;color:var(--muted)">
        <input type="checkbox" id="ct-show-del" ${searchState.showDeleted ? 'checked' : ''}>
        <span>Показывать удалённые</span>
      </label>
      <div class="controls-group">
        <select class="input" id="ct-sort" style="width:auto;padding:3px 6px;font-size:12px">
          <option value="id_desc" ${searchState.sort === 'id_desc' ? 'selected' : ''}>Новые (id ↓)</option>
          <option value="id_asc" ${searchState.sort === 'id_asc' ? 'selected' : ''}>Старые (id ↑)</option>
          <option value="upd_desc" ${searchState.sort === 'upd_desc' ? 'selected' : ''}>Обновлённые ↓</option>
        </select>
        <button class="btn sm" id="ct-reset">Сброс</button>
      </div>
    `;
    optRow.querySelector('#ct-show-del').onchange = (ev) => {
      searchState.showDeleted = ev.target.checked;
      runSearch(true);
    };
    optRow.querySelector('#ct-sort').onchange = (ev) => {
      searchState.sort = ev.target.value;
      runSearch(true);
    };
    optRow.querySelector('#ct-reset').onclick = () => {
      searchState.quickQuery = '';
      searchState.idExpr = '';
      searchState.name = '';
      searchState.tel = '';
      searchState.site = '';
      searchState.city = '';
      searchState.info = '';
      searchState.types.clear();
      searchState.showDeleted = false;
      searchState.page = 1;
      renderMainScreen();
      runSearch(true);
    };
    searchPanel.appendChild(optRow);

    const advBox = document.createElement('div');
    advBox.className = 'ct-adv-grid';
    advBox.style.display = searchState.advOpen ? 'flex' : 'none';
    advBox.innerHTML = `
      <input class="input" id="f-id" placeholder="id (напр. 123, >=1000, <500)" value="${esc(searchState.idExpr)}">
      <input class="input" id="f-name" placeholder="Имя" value="${esc(searchState.name)}">
      <input class="input" id="f-tel" type="search" placeholder="Телефон" value="${esc(searchState.tel)}">
      <input class="input" id="f-site" placeholder="Сайт / ник (vk, tg, ig...)" value="${esc(searchState.site)}">
      <input class="input" id="f-city" placeholder="Город" value="${esc(searchState.city)}">
      <input class="input" id="f-info" placeholder="Инфо" value="${esc(searchState.info)}">
      <button class="btn sm primary" id="f-go">Искать по полям</button>
    `;
    const applyAdv = () => {
      searchState.idExpr = advBox.querySelector('#f-id').value;
      searchState.name = advBox.querySelector('#f-name').value;
      searchState.tel = advBox.querySelector('#f-tel').value;
      searchState.site = advBox.querySelector('#f-site').value;
      searchState.city = advBox.querySelector('#f-city').value;
      searchState.info = advBox.querySelector('#f-info').value;
      runSearch(true);
    };
    advBox.querySelector('#f-go').onclick = applyAdv;
    advBox.querySelectorAll('input').forEach((inp) => {
      inp.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') applyAdv();
      });
    });
    searchPanel.appendChild(advBox);

    advToggleBtn.onclick = () => {
      searchState.advOpen = !searchState.advOpen;
      advToggleBtn.classList.toggle('active', searchState.advOpen);
      advBox.style.display = searchState.advOpen ? 'flex' : 'none';
    };

    page.appendChild(searchPanel);

    resultsHost = document.createElement('div');
    resultsHost.style.cssText = 'display:flex;flex-direction:column;gap:8px';
    page.appendChild(resultsHost);

    hostEl.appendChild(page);
    renderResultsOnly();
  }

  api.screens.register({
    id: 'contacts',
    title: 'Контакты',
    icon: '📒',
    order: 25,
    mount: async (host) => {
      hostEl = host;
      await loadKnownTypes();
      renderMainScreen();
      if (lastRows.length === 0) {
        await runSearch(false);
      }
      if (savedScrollY > 0) {
        requestAnimationFrame(() => window.scrollTo(0, savedScrollY));
      }
    },
    unmount: () => {
      savedScrollY = window.scrollY || 0;
      hostEl = null;
      resultsHost = null;
    }
  });

  api.settings.registerSection({
    id: 'contacts',
    title: 'Плагин Контакты',
    order: 22,
    render: async (el) => {
      const st = await api.native.call('fs.exists', { path: cfg.dbPath });
      el.innerHTML = `
        <div class="field-label">База данных bab.sqlite ${st.exists ? '✓' : '⚠ НЕ НАЙДЕНА'}</div>
        <input class="input" id="ct-cfg-db" value="${esc(cfg.dbPath)}">
        <div class="field-label">Контактов на странице (10–200)</div>
        <input class="input" id="ct-cfg-ps" type="number" min="10" max="200" value="${cfg.pageSize}">
        <button class="btn primary btn-save-center" id="ct-cfg-save">Сохранить настройки Контактов</button>
      `;
      el.querySelector('#ct-cfg-save').onclick = async () => {
        const nextDb = el.querySelector('#ct-cfg-db').value.trim() || DEFAULTS.dbPath;
        const nextPs = Math.min(200, Math.max(10, Number(el.querySelector('#ct-cfg-ps').value) || 50));
        cfg = { ...cfg, dbPath: nextDb, pageSize: nextPs };
        await api.settings.savePluginConfig('contacts', cfg);
        await api.native.call('system.toast', { text: 'Настройки Контактов сохранены' });
      };
    }
  });

  api.events.on('system:back', (ctx) => {
    if (!ctx.handled && closeEditOverlay) {
      closeEditOverlay();
      ctx.handled = true;
      return;
    }
    if (!ctx.handled && closeLexerHelp) {
      closeLexerHelp();
      ctx.handled = true;
      return;
    }
    if (!ctx.handled && closeLexerOverlay) {
      closeLexerOverlay();
      ctx.handled = true;
    }
  }, 65);
}

function esc(v) {
  return String(v || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}
