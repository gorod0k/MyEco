export const order = 15;

const CACHE_DB_ALIAS = 'dup_cache';
const CACHE_DB_PATH = '/sdcard/MyEco/data/dup_cache.db';
const JOB_FILE = '/sdcard/MyEco/tmp/dup_scan_job.json';
const RESULT_FILE = '/sdcard/MyEco/tmp/dup_scan_result.json';
const DELETE_LOG_PATH = '/sdcard/MyEco/data/dup_deleted.log';

const PRESETS = [
  { id: 'strict', label: 'Точные копии', hint: 'Сжатые / переименованные копии (почти 1-в-1)' },
  { id: 'balance', label: 'Похожие', hint: 'Разные форматы, ресайзы, лёгкие правки' },
  { id: 'soft', label: 'Серии фото', hint: 'Снято подряд, небольшой сдвиг ракурса' },
  { id: 'pano', label: 'Панорамы', hint: 'Склейки с разной шириной, яркостью и обрезкой (aspect ≥ 1.8)' }
];

const DEFAULTS = {
  scanDirs: [],
  preset: 'balance',
  dupTrashDir: '/sdcard/MyEco/dup_trash'
};

function ensureCss() {
  const id = 'myeco-dupfinder-css';
  if (document.getElementById(id)) return;
  const link = document.createElement('link');
  link.id = id;
  link.rel = 'stylesheet';
  link.href = 'https://app.local/plugins/dup_finder/dup_finder.css';
  document.head.appendChild(link);
}

function DUP_SVG() {
  return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
}

function formatNow() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export async function init(api) {
  ensureCss();

  let cfg = await api.settings.loadPluginConfig('dup_finder', DEFAULTS);
  if (!Array.isArray(cfg.scanDirs)) cfg.scanDirs = [];
  if (!PRESETS.some((p) => p.id === cfg.preset)) cfg.preset = 'balance';
  cfg.dupTrashDir = (cfg.dupTrashDir || DEFAULTS.dupTrashDir).replace(/\/+$/, '');

  let hostEl = null;
  let lastResult = null;
  let scanState = { running: false, progress: null };
  let pollTimer = null;

  const selectedToDelete = new Set();
  const expandedCompareGroupIds = new Set();
  const comparePairByGroup = new Map();

  function getAllowedRoots() {
    const roots = new Set();
    const galleryDirs = api.browser?.getAllowedDirs?.() || [];
    galleryDirs.forEach((d) => {
      const clean = String(d || '').trim().replace(/\/+$/, '');
      if (clean) roots.add(clean);
    });
    const vaultDir = api.vault?.getConfig?.()?.vaultDir?.trim().replace(/\/+$/, '');
    if (vaultDir) roots.add(vaultDir);
    return Array.from(roots);
  }

  function isPathAllowed(dirPath) {
    const clean = String(dirPath || '').trim().replace(/\/+$/, '');
    if (!clean) return false;
    return getAllowedRoots().some((root) => clean === root || clean.startsWith(root + '/'));
  }

  async function saveCfg(patch) {
    cfg = { ...cfg, ...patch };
    await api.settings.savePluginConfig('dup_finder', cfg);
  }

  async function addScanDir(dirPath, openScreen = true) {
    const clean = String(dirPath || '').trim().replace(/\/+$/, '');
    if (!isPathAllowed(clean)) {
      api.native.call('system.toast', { text: 'Папка не входит в allowed_sdcard_dirs или vaultDir' });
      return;
    }
    const exists = cfg.scanDirs.some((d) => d.path === clean);
    if (!exists) {
      await saveCfg({
        scanDirs: [...cfg.scanDirs, { path: clean, includeSubdirs: true }]
      });
      api.native.call('system.toast', { text: `Добавлено в поиск дублей: ${clean.split('/').pop() || clean}` });
    } else {
      api.native.call('system.toast', { text: 'Папка уже в списке сканирования' });
    }
    if (openScreen) {
      api.screens.activate('dup_finder', true);
    } else if (hostEl) {
      renderScreen();
    }
  }

  async function loadSavedResult() {
    try {
      const ex = await api.native.call('fs.exists', { path: RESULT_FILE });
      if (!ex.exists) return;
      const res = await api.native.call('fs.readText', { path: RESULT_FILE });
      lastResult = JSON.parse(res.text || 'null');
    } catch (_) {}
  }

  async function syncScanState() {
    try {
      const st = await api.native.call('dup.getState');
      scanState = st || { running: false };
      if (st.running) {
        schedulePoll();
      } else if (!lastResult) {
        await loadSavedResult();
      }
      if (hostEl) renderScreen();
    } catch (_) {}
  }

  function schedulePoll() {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = setTimeout(async () => {
      pollTimer = null;
      await syncScanState();
    }, 1500);
  }

  async function startScan() {
    const validDirs = cfg.scanDirs.filter((d) => isPathAllowed(d.path));
    if (validDirs.length === 0) {
      api.native.call('system.toast', { text: 'Добавьте хотя бы одну папку через Галерею или из списка' });
      return;
    }
    try {
      const perm = await api.native.call('notify.hasPermission');
      if (!perm.granted) await api.native.call('notify.requestPermission');
    } catch (_) {}

    selectedToDelete.clear();
    expandedCompareGroupIds.clear();
    lastResult = null;

    await api.native.call('fs.writeText', {
      path: JOB_FILE,
      text: JSON.stringify({
        dirs: validDirs,
        preset: cfg.preset,
        cacheDbPath: CACHE_DB_PATH
      })
    });
    await api.native.call('dup.startScan');
    await syncScanState();
  }

  async function cancelScan() {
    await api.native.call('dup.cancelScan');
    api.native.call('system.toast', { text: 'Останавливаю сканирование...' });
  }

  async function resolveUniqueTrashDest(dir, stem, ext) {
    let idx = 0;
    while (true) {
      const name = idx === 0
        ? (ext ? `${stem}.${ext}` : stem)
        : (ext ? `${stem}_${idx}.${ext}` : `${stem}_${idx}`);
      const fullPath = `${dir}/${name}`;
      const st = await api.native.call('fs.stat', { path: fullPath });
      if (!st.exists) return fullPath;
      idx++;
    }
  }

  function getGroupStats(list) {
    let maxPixels = 0;
    let minPixels = Infinity;
    let maxSize = 0;
    let minSize = Infinity;
    for (const x of list) {
      const px = (Number(x.width) || 0) * (Number(x.height) || 0);
      const sz = Number(x.size) || 0;
      if (px > maxPixels) maxPixels = px;
      if (px < minPixels) minPixels = px;
      if (sz > maxSize) maxSize = sz;
      if (sz < minSize) minSize = sz;
    }
    return {
      maxPixels,
      hasDiffPixels: list.length > 1 && maxPixels > minPixels,
      maxSize,
      hasDiffSize: list.length > 1 && maxSize > minSize
    };
  }

  function renderMetaHtml(it, stats) {
    const px = (Number(it.width) || 0) * (Number(it.height) || 0);
    const sz = Number(it.size) || 0;
    const resStr = `${it.width}×${it.height}`;
    const sizeStr = api.format.formatSize(it.size);
    const resHtml = (stats.hasDiffPixels && px === stats.maxPixels)
      ? `<span class="df-badge-max">${resStr}</span>`
      : resStr;
    const sizeHtml = (stats.hasDiffSize && sz === stats.maxSize)
      ? `<span class="df-badge-max">${esc(sizeStr)}</span>`
      : esc(sizeStr);
    return `${resHtml} · ${esc(it.ext.toUpperCase())} · ${sizeHtml} · ${esc(it.dateTaken)}`;
  }

  function findOriginalForGroup(group, deletedSet) {
    const remaining = (group.items || []).filter((it) => !deletedSet.has(it.path));
    return remaining[0] || null;
  }

  function normalizePair(item1, item2) {
    const a = item1.path <= item2.path ? item1 : item2;
    const b = item1.path <= item2.path ? item2 : item1;
    return {
      pathA: a.path,
      pathB: b.path,
      sigA: `${a.size}_${a.mtime}`,
      sigB: `${b.size}_${b.mtime}`
    };
  }

  async function saveIgnoredPairs(pairs) {
    if (!pairs || pairs.length === 0) return;
    await api.native.call('db.open', { alias: CACHE_DB_ALIAS, path: CACHE_DB_PATH });
    await api.native.call('db.execute', {
      alias: CACHE_DB_ALIAS,
      sql: `CREATE TABLE IF NOT EXISTS ignored_pairs (
        path_a TEXT NOT NULL,
        path_b TEXT NOT NULL,
        sig_a TEXT NOT NULL DEFAULT '',
        sig_b TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (path_a, path_b)
      );`
    });
    const nowStr = formatNow();
    const sql = `INSERT INTO ignored_pairs (path_a, path_b, sig_a, sig_b, created_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(path_a, path_b) DO UPDATE SET
        sig_a = excluded.sig_a,
        sig_b = excluded.sig_b,
        created_at = excluded.created_at;`;
    const stmts = pairs.map((p) => ({
      sql,
      params: [p.pathA, p.pathB, p.sigA, p.sigB, nowStr]
    }));
    await api.native.call('db.transaction', { alias: CACHE_DB_ALIAS, statements: stmts });
  }

  async function skipGroup(group) {
    const items = group.items || [];
    const pairs = [];
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        pairs.push(normalizePair(items[i], items[j]));
      }
    }
    await saveIgnoredPairs(pairs);
    for (const it of items) selectedToDelete.delete(it.path);
    expandedCompareGroupIds.delete(group.id);
    if (lastResult?.groups) {
      lastResult.groups = lastResult.groups.filter((g) => g.id !== group.id);
      await api.native.call('fs.writeText', {
        path: RESULT_FILE,
        text: JSON.stringify(lastResult)
      });
    }
    api.native.call('system.toast', { text: `Группа пропущена` });
    if (hostEl) renderScreen();
  }

  async function markDeletedInCacheDb(entries) {
    if (entries.length === 0) return;
    await api.native.call('db.open', { alias: CACHE_DB_ALIAS, path: CACHE_DB_PATH });
    const stmts = entries.map((e) => ({
      sql: 'UPDATE media_hashes SET deleted_at = ?, deleted_to = ?, duplicate_of = ? WHERE path = ?',
      params: [e.deletedAt, e.deletedTo, e.duplicateOf, e.path]
    }));
    await api.native.call('db.transaction', { alias: CACHE_DB_ALIAS, statements: stmts });
  }

  async function deleteCheckedDuplicates() {
    const paths = Array.from(selectedToDelete);
    if (paths.length === 0) return;

    const groups = lastResult?.groups || [];
    const itemByPath = new Map();
    const groupByPath = new Map();
    for (const g of groups) {
      for (const it of g.items || []) {
        itemByPath.set(it.path, it);
        groupByPath.set(it.path, g);
      }
    }

    const vaultPaths = paths.filter((p) => api.vault?.isInsideVault?.(p));
    const extPaths = paths.filter((p) => !api.vault?.isInsideVault?.(p));

    if (extPaths.length > 0 && !cfg.dupTrashDir) {
      api.native.call('system.toast', { text: 'Укажите папку корзины для дублей в Настройках' });
      return;
    }

    const totalSize = paths.reduce((s, p) => s + (Number(itemByPath.get(p)?.size) || 0), 0);
    const preview = paths.slice(0, 5).map((p) => p.split('/').pop()).join('\n')
      + (paths.length > 5 ? `\n... и ещё ${paths.length - 5}` : '');
    const ok = await api.ui.confirm({
      title: `Удалить ${paths.length} дублей (${api.format.formatSize(totalSize)})?`,
      text: `${preview}\n\n• Внутри Vault (${vaultPaths.length}) → в корзину Vault (тег "del duplicate")\n• Вне Vault (${extPaths.length}) → в ${cfg.dupTrashDir}`,
      okText: 'Удалить в корзину',
      danger: true
    });
    if (!ok) return;

    const deletedSet = new Set(paths);
    const movedMap = {};
    const scanPaths = [];

    if (vaultPaths.length > 0) {
      const vRes = await api.vault.moveToVaultTrash(vaultPaths, {
        extraTags: ['del', 'duplicate'],
        skipConfirm: true,
        skipToast: true
      });
      if (vRes?.movedMap) {
        Object.assign(movedMap, vRes.movedMap);
      }
    }

    if (extPaths.length > 0) {
      const dayFolder = formatNow().slice(0, 10);
      const baseTrash = `${cfg.dupTrashDir}/${dayFolder}`;
      await api.native.call('fs.mkdir', { path: baseTrash });

      for (const p of extPaths) {
        const name = p.split('/').pop() || p;
        const dot = name.lastIndexOf('.');
        const stem = dot > 0 ? name.slice(0, dot) : name;
        const ext = dot > 0 ? name.slice(dot + 1) : '';
        const dest = await resolveUniqueTrashDest(baseTrash, stem, ext);
        await api.native.call('fs.move', { from: p, to: dest, overwrite: false });
        movedMap[p] = dest;
        scanPaths.push(p, dest);
      }
      if (scanPaths.length > 0) {
        await api.native.call('fs.mediaScan', { paths: scanPaths });
      }
    }

    const nowStr = formatNow();
    const logLines = [];
    const dbUpdates = [];

    for (const p of paths) {
      const dupItem = itemByPath.get(p);
      const grp = groupByPath.get(p);
      const orig = grp ? findOriginalForGroup(grp, deletedSet) : null;
      const trashDest = movedMap[p] || '';

      dbUpdates.push({
        path: p,
        deletedAt: nowStr,
        deletedTo: trashDest,
        duplicateOf: orig ? orig.path : ''
      });

      const dupResStr = dupItem ? `${dupItem.width}x${dupItem.height}` : '?';
      const dupSizeStr = dupItem ? `${dupItem.size} (${api.format.formatSize(dupItem.size)})` : '?';
      const origName = orig ? orig.name : '—';
      const origPath = orig ? orig.path : '—';
      const origResStr = orig ? `${orig.width}x${orig.height}` : '—';
      const origSizeStr = orig ? `${orig.size} (${api.format.formatSize(orig.size)})` : '—';

      logLines.push(
        `[${nowStr}] DUP: name="${dupItem?.name || p.split('/').pop()}" | path="${p}" | size=${dupSizeStr} | res=${dupResStr} | trash="${trashDest}" || ORIG: name="${origName}" | path="${origPath}" | size=${origSizeStr} | res=${origResStr}`
      );
    }

    try {
      await markDeletedInCacheDb(dbUpdates);
    } catch (err) {
      console.warn('dup_cache update error:', err);
    }

    try {
      await api.native.call('fs.appendText', {
        path: DELETE_LOG_PATH,
        text: logLines.join('\n') + '\n'
      });
    } catch (err) {
      console.warn('dup_deleted.log write error:', err);
    }

    // Убрать удалённые элементы из текущих результатов на экране
    if (lastResult?.groups) {
      lastResult.groups = lastResult.groups
        .map((g) => ({
          ...g,
          items: (g.items || []).filter((it) => !deletedSet.has(it.path))
        }))
        .filter((g) => g.items.length >= 2);
      await api.native.call('fs.writeText', {
        path: RESULT_FILE,
        text: JSON.stringify(lastResult)
      });
    }

    selectedToDelete.clear();
    api.native.call('system.toast', { text: `Удалено дублей: ${paths.length}` });

    const curBrowserPath = api.store.get().currentPath;
    if (curBrowserPath) {
      api.browser?.loadDir?.(curBrowserPath);
    }
    if (hostEl) renderScreen();
  }

  async function openDeleteLogModal() {
    let text = '';
    try {
      const ex = await api.native.call('fs.exists', { path: DELETE_LOG_PATH });
      if (ex.exists) {
        const res = await api.native.call('fs.readText', { path: DELETE_LOG_PATH });
        text = res.text || '';
      }
    } catch (_) {}

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const card = document.createElement('div');
    card.className = 'modal-card';
    card.innerHTML = `
      <div class="modal-header">
        <span>Лог удалённых дублей</span>
        <button class="btn sm" id="dfl-close">✕</button>
      </div>
      <div class="modal-body">
        <div style="font-size:11px;color:var(--muted);word-break:break-all">${esc(DELETE_LOG_PATH)}</div>
        <div class="logs-box" style="max-height:55vh">${esc(text || 'Лог пока пуст')}</div>
        <button class="btn primary btn-save-center" id="dfl-ok">Закрыть</button>
      </div>
    `;
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);
    const close = () => backdrop.remove();
    card.querySelector('#dfl-close').onclick = close;
    card.querySelector('#dfl-ok').onclick = close;
    backdrop.onclick = (e) => { if (e.target === backdrop) close(); };
  }

  function renderScreen() {
    if (!hostEl) return;
    hostEl.innerHTML = '';

    const page = document.createElement('div');
    page.className = 'screen-page';
    page.style.paddingBottom = selectedToDelete.size > 0 ? '84px' : '32px';

    const header = document.createElement('div');
    header.className = 'screen-title-bar';
    header.textContent = 'Поиск дублей';
    page.appendChild(header);

    // 1. Папки сканирования
    const dirsSec = document.createElement('section');
    dirsSec.className = 'df-section';
    dirsSec.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
        <span style="font-weight:600;font-size:14px">Папки для сканирования (${cfg.scanDirs.length})</span>
        <div class="controls-group">
          <button class="btn sm" id="df-add-allowed">+ Из разрешённых</button>
          <button class="btn sm" id="df-view-log">Лог</button>
        </div>
      </div>
    `;

    dirsSec.querySelector('#df-view-log').onclick = openDeleteLogModal;
    dirsSec.querySelector('#df-add-allowed').onclick = () => {
      const allowed = getAllowedRoots();
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop';
      const card = document.createElement('div');
      card.className = 'modal-card';
      card.innerHTML = `
        <div class="modal-header">
          <span>Добавить папку</span>
          <button class="btn sm" id="dfa-x">✕</button>
        </div>
        <div class="modal-body" id="dfa-list"></div>
      `;
      const list = card.querySelector('#dfa-list');
      if (allowed.length === 0) {
        list.innerHTML = '<div class="empty-state">Нет папок в настройках Галереи / Vault</div>';
      } else {
        allowed.forEach((p) => {
          const b = document.createElement('button');
          b.className = 'btn';
          b.style.cssText = 'justify-content:flex-start;text-align:left;word-break:break-all';
          b.textContent = p;
          b.onclick = async () => {
            backdrop.remove();
            await addScanDir(p, false);
          };
          list.appendChild(b);
        });
      }
      backdrop.appendChild(card);
      document.body.appendChild(backdrop);
      card.querySelector('#dfa-x').onclick = () => backdrop.remove();
      backdrop.onclick = (e) => { if (e.target === backdrop) backdrop.remove(); };
    };

    const validDirs = cfg.scanDirs.filter((d) => isPathAllowed(d.path));
    if (validDirs.length === 0) {
      const empty = document.createElement('div');
      empty.style.cssText = 'font-size:12px;color:var(--muted)';
      empty.textContent = 'Откройте нужную папку в Галерее → «Информация о папке» → «В поиск дублей» или добавьте из разрешённых.';
      dirsSec.appendChild(empty);
    } else {
      validDirs.forEach((d, idx) => {
        const row = document.createElement('div');
        row.className = 'df-dir-row';
        row.innerHTML = `
          <div class="df-dir-path">${esc(d.path)}</div>
          <label style="display:flex;align-items:center;gap:4px;font-size:11px;white-space:nowrap;color:var(--muted)">
            <input type="checkbox" class="df-sub" ${d.includeSubdirs !== false ? 'checked' : ''}> подпапки
          </label>
          <button class="btn sm icon-btn" title="Убрать">✕</button>
        `;
        row.querySelector('.df-sub').onchange = async (ev) => {
          const next = cfg.scanDirs.map((x) => x.path === d.path ? { ...x, includeSubdirs: ev.target.checked } : x);
          await saveCfg({ scanDirs: next });
        };
        row.querySelector('button').onclick = async () => {
          const next = cfg.scanDirs.filter((x) => x.path !== d.path);
          await saveCfg({ scanDirs: next });
          renderScreen();
        };
        dirsSec.appendChild(row);
      });
    }

    // 2. Пресеты и запуск
    const presetRow = document.createElement('div');
    presetRow.className = 'df-presets';
    PRESETS.forEach((p) => {
      const b = document.createElement('button');
      b.className = 'btn sm' + (cfg.preset === p.id ? ' active' : '');
      b.textContent = p.label;
      b.title = p.hint;
      b.onclick = async () => {
        await saveCfg({ preset: p.id });
        renderScreen();
      };
      presetRow.appendChild(b);
    });
    const curPresetObj = PRESETS.find((p) => p.id === cfg.preset) || PRESETS[1];
    const presetHint = document.createElement('div');
    presetHint.style.cssText = 'font-size:11px;color:var(--muted)';
    presetHint.textContent = curPresetObj.hint;

    const actionRow = document.createElement('div');
    actionRow.className = 'controls-group';
    if (scanState.running) {
      const p = scanState.progress || {};
      const topTxt = p.total > 0 ? `Индексация: ${p.done}/${p.total}` : 'Сканирование...';
      const subTxt = p.currentDir || p.currentFile || '';
      const statusEl = document.createElement('div');
      statusEl.style.cssText = 'flex:1;min-width:0;display:flex;flex-direction:column;gap:2px';
      statusEl.innerHTML = `
        <div style="font-size:12px;color:#93c5fd;font-weight:600">${esc(topTxt)}</div>
        ${subTxt ? `<div style="font-size:11px;color:var(--muted);word-break:break-all">${esc(subTxt)}</div>` : ''}
      `;
      const stopBtn = document.createElement('button');
      stopBtn.className = 'btn sm danger';
      stopBtn.textContent = 'Отмена';
      stopBtn.onclick = cancelScan;
      actionRow.append(statusEl, stopBtn);
    } else {
      const scanBtn = document.createElement('button');
      scanBtn.className = 'btn primary btn-save-center';
      scanBtn.textContent = 'Сканировать дубли';
      scanBtn.disabled = validDirs.length === 0;
      scanBtn.onclick = startScan;
      actionRow.appendChild(scanBtn);
    }

    dirsSec.append(presetRow, presetHint, actionRow);
    page.appendChild(dirsSec);

    // 3. Результаты
    if (lastResult) {
      const infoBar = document.createElement('div');
      infoBar.style.cssText = 'font-size:12px;color:var(--muted);padding:0 2px';
      if (lastResult.error) {
        infoBar.style.color = '#ff7b72';
        infoBar.textContent = `Ошибка сканирования: ${lastResult.error}`;
      } else if (lastResult.canceled) {
        infoBar.textContent = 'Сканирование было отменено.';
      } else {
        const gCount = (lastResult.groups || []).length;
        const failCnt = lastResult.failedCount || 0;
        infoBar.textContent = `Проверено фото: ${lastResult.scannedCount || 0} (кэш: ${lastResult.fromCache || 0}, новых: ${lastResult.newlyIndexed || 0}) · Групп дублей: ${gCount}` + (failCnt > 0 ? ` · Не прочитано: ${failCnt}` : '');
      }
      page.appendChild(infoBar);
      if ((lastResult.failedSamples || []).length > 0) {
        const fd = document.createElement('details');
        fd.style.cssText = 'font-size:11px;color:#fbbf24;padding:0 2px';
        fd.innerHTML = `<summary style="cursor:pointer">Не прочитано файлов: ${lastResult.failedCount} (первые ${(lastResult.failedSamples || []).length})</summary><div class="logs-box" style="max-height:140px;margin-top:4px">${lastResult.failedSamples.map(esc).join('\n')}</div>`;
        page.appendChild(fd);
      }

      const groups = lastResult.groups || [];
      groups.forEach((group) => {
        const gCard = document.createElement('div');
        gCard.className = 'df-group-card';
        const items = group.items || [];
        const isExpanded = expandedCompareGroupIds.has(group.id);

        const gHdr = document.createElement('div');
        gHdr.className = 'df-group-header';
        gHdr.innerHTML = `
          <span>Группа #${group.id} · ${items.length} фото · ~${group.similarity}%</span>
          <div class="controls-group" style="gap:6px">
            <span style="font-size:11px;color:var(--muted)">${isExpanded ? 'Скрыть ▴' : 'Сравнить ▾'}</span>
            <button class="btn sm" id="df-skip-grp">Пропустить</button>
          </div>
        `;
        gHdr.querySelector('#df-skip-grp').onclick = async (ev) => {
          ev.stopPropagation();
          try {
            await skipGroup(group);
          } catch (err) {
            api.native.call('system.toast', { text: 'Ошибка: ' + err.message });
          }
        };
        gHdr.onclick = () => {
          if (expandedCompareGroupIds.has(group.id)) {
            expandedCompareGroupIds.delete(group.id);
          } else {
            expandedCompareGroupIds.add(group.id);
            if (!comparePairByGroup.has(group.id)) {
              comparePairByGroup.set(group.id, [0, Math.min(1, items.length - 1)]);
            }
          }
          renderScreen();
        };
        gCard.appendChild(gHdr);

        // Встроенное вертикальное сравнение двух фото одно над другим
        if (isExpanded && items.length >= 2) {
          const [idxA, idxB] = comparePairByGroup.get(group.id) || [0, 1];
          const safeA = Math.min(idxA, items.length - 1);
          const safeB = Math.min(idxB, items.length - 1);

          const cmpBox = document.createElement('div');
          cmpBox.className = 'df-compare-box';

          if (items.length > 2) {
            const nav = document.createElement('div');
            nav.className = 'df-compare-nav';
            nav.innerHTML = `
              <span style="color:var(--muted)">Пара:</span>
              <select class="input" id="cmp-a" style="width:auto;padding:3px 6px;font-size:12px">
                ${items.map((it, k) => `<option value="${k}" ${k === safeA ? 'selected' : ''}>#${k + 1} ${esc(it.name)}</option>`).join('')}
              </select>
              <span>над</span>
              <select class="input" id="cmp-b" style="width:auto;padding:3px 6px;font-size:12px">
                ${items.map((it, k) => `<option value="${k}" ${k === safeB ? 'selected' : ''}>#${k + 1} ${esc(it.name)}</option>`).join('')}
              </select>
              <button class="btn sm" id="cmp-skip-pair">Пропустить пару</button>
            `;
            nav.querySelector('#cmp-skip-pair').onclick = async () => {
              if (safeA === safeB) return;
              try {
                await saveIgnoredPairs([normalizePair(items[safeA], items[safeB])]);
                api.native.call('system.toast', { text: 'Пара пропущена в БД' });
              } catch (err) {
                api.native.call('system.toast', { text: 'Ошибка: ' + err.message });
              }
            };
            nav.querySelector('#cmp-a').onchange = (ev) => {
              comparePairByGroup.set(group.id, [Number(ev.target.value), safeB]);
              renderScreen();
            };
            nav.querySelector('#cmp-b').onchange = (ev) => {
              comparePairByGroup.set(group.id, [safeA, Number(ev.target.value)]);
              renderScreen();
            };
            cmpBox.appendChild(nav);
          }

          const pairStats = getGroupStats(safeA === safeB ? [items[safeA]] : [items[safeA], items[safeB]]);
          [safeA, safeB].forEach((idx, slotPos) => {
            const it = items[idx];
            const isChecked = selectedToDelete.has(it.path);
            const slot = document.createElement('div');
            slot.className = 'df-compare-slot' + (isChecked ? ' checked' : '');
            slot.innerHTML = `
              <img class="df-compare-img" src="${window.Native.mediaUrl(it.path, 960, `${it.size}_${it.mtime}`)}" loading="lazy">
              <div class="df-compare-meta">
                <div style="min-width:0;flex:1">
                  <div style="font-weight:600;word-break:break-all">#${idx + 1} · ${esc(it.name)}</div>
                  <div style="color:var(--muted);font-size:11px">${renderMetaHtml(it, pairStats)}</div>
                  <div style="color:var(--muted);font-size:10px;word-break:break-all">${esc(it.dir)}</div>
                </div>
                <label style="display:flex;align-items:center;gap:4px;white-space:nowrap;cursor:pointer">
                  <input type="checkbox" ${isChecked ? 'checked' : ''}> Удалить
                </label>
              </div>
            `;
            slot.querySelector('input').onchange = (ev) => {
              if (ev.target.checked) selectedToDelete.add(it.path);
              else selectedToDelete.delete(it.path);
              renderScreen();
            };
            cmpBox.appendChild(slot);
          });

          gCard.appendChild(cmpBox);
        }

        // Список файлов в группе
        const groupStats = getGroupStats(items);
        items.forEach((it, idx) => {
          const isChecked = selectedToDelete.has(it.path);
          const row = document.createElement('div');
          row.className = 'df-item-row' + (isChecked ? ' checked' : '');
          row.innerHTML = `
            <img class="df-thumb" src="${window.Native.mediaUrl(it.path, 320, `${it.size}_${it.mtime}`)}" loading="lazy">
            <div class="df-item-info">
              <div class="df-item-name">#${idx + 1} · ${esc(it.name)}</div>
              <div class="df-item-meta">${renderMetaHtml(it, groupStats)}</div>
              <div class="df-item-path">${esc(it.dir)}</div>
            </div>
            <input type="checkbox" style="width:18px;height:18px;flex-shrink:0" ${isChecked ? 'checked' : ''}>
          `;
          row.querySelector('.df-thumb').onclick = () => {
            if (api.viewer) {
              api.viewer.open(
                { name: it.name, path: it.path },
                items.map((x) => ({ name: x.name, path: x.path }))
              );
            }
          };
          row.querySelector('input').onchange = (ev) => {
            if (ev.target.checked) selectedToDelete.add(it.path);
            else selectedToDelete.delete(it.path);
            renderScreen();
          };
          gCard.appendChild(row);
        });

        page.appendChild(gCard);
      });
    }

    hostEl.appendChild(page);

    if (selectedToDelete.size > 0) {
      const bar = document.createElement('div');
      bar.className = 'df-bottom-bar';
      bar.innerHTML = `
        <span style="font-size:13px;font-weight:600">Выбрано: ${selectedToDelete.size}</span>
        <div class="controls-group">
          <button class="btn sm" id="df-clear-sel">Снять</button>
          <button class="btn sm danger" id="df-del-sel">Удалить в корзину</button>
        </div>
      `;
      bar.querySelector('#df-clear-sel').onclick = () => {
        selectedToDelete.clear();
        renderScreen();
      };
      bar.querySelector('#df-del-sel').onclick = deleteCheckedDuplicates;
      hostEl.appendChild(bar);
    }
  }

  api.screens.register({
    id: 'dup_finder',
    title: 'Поиск дублей',
    icon: '🔍',
    order: 45,
    mount: async (host) => {
      hostEl = host;
      await loadSavedResult();
      await syncScanState();
      renderScreen();
    },
    unmount: () => {
      hostEl = null;
    }
  });

  api.slots.register('browser:folder-info-actions', ({ path, close }) => {
    if (!path || !isPathAllowed(path)) return null;
    const btn = document.createElement('button');
    btn.className = 'btn sm';
    btn.innerHTML = `${DUP_SVG()} <span>В поиск дублей</span>`;
    btn.onclick = async () => {
      close?.();
      await addScanDir(path, true);
    };
    return btn;
  }, 20);

  api.settings.registerSection({
    id: 'dup_finder',
    title: 'Плагин Поиск дублей',
    order: 35,
    render: async (el) => {
      let ignoredCnt = 0;
      try {
        const ex = await api.native.call('fs.exists', { path: CACHE_DB_PATH });
        if (ex.exists) {
          await api.native.call('db.open', { alias: CACHE_DB_ALIAS, path: CACHE_DB_PATH });
          const res = await api.native.call('db.query', {
            alias: CACHE_DB_ALIAS,
            sql: "SELECT COUNT(*) AS cnt FROM ignored_pairs"
          });
          ignoredCnt = Number(res.rows?.[0]?.cnt) || 0;
        }
      } catch (_) {}

      el.innerHTML = `
        <div class="field-label">Корзина для дублей вне Vault (dupTrashDir)</div>
        <input class="input" id="df-trash-dir" value="${esc(cfg.dupTrashDir)}">
        <div class="field-label">Кэш хэшей: ${esc(CACHE_DB_PATH)}</div>
        <div class="field-label">Лог удалений: ${esc(DELETE_LOG_PATH)}</div>
        <button class="btn primary btn-save-center" id="df-save-cfg">Сохранить настройки Поиска дублей</button>
        <button class="btn" id="df-clear-ignored">Сбросить пропущенные пары (${ignoredCnt})</button>
      `;
      el.querySelector('#df-save-cfg').onclick = async () => {
        const nextTrash = el.querySelector('#df-trash-dir').value.trim().replace(/\/+$/, '') || DEFAULTS.dupTrashDir;
        await saveCfg({ dupTrashDir: nextTrash });
        await api.native.call('system.toast', { text: 'Настройки Поиска дублей сохранены' });
      };
      el.querySelector('#df-clear-ignored').onclick = async () => {
        const ok = await api.ui.confirm({
          title: 'Сбросить пропущенные пары?',
          text: 'Ранее пропущенные пары дублей снова будут показываться при следующем сканировании.',
          okText: 'Сбросить',
          danger: true
        });
        if (!ok) return;
        try {
          await api.native.call('db.open', { alias: CACHE_DB_ALIAS, path: CACHE_DB_PATH });
          await api.native.call('db.execute', { alias: CACHE_DB_ALIAS, sql: 'DELETE FROM ignored_pairs' });
          el.querySelector('#df-clear-ignored').textContent = 'Сбросить пропущенные пары (0)';
          await api.native.call('system.toast', { text: 'Список пропущенных пар очищен' });
        } catch (err) {
          await api.native.call('system.toast', { text: 'Ошибка: ' + err.message });
        }
      };
    }
  });

  window.addEventListener('dup:state', (ev) => {
    const st = ev.detail || {};
    scanState = { running: Boolean(st.running), progress: st };
    if (st.running) schedulePoll();
    if (hostEl) renderScreen();
  });

  window.addEventListener('dup:scan-finished', async (ev) => {
    lastResult = ev.detail || null;
    scanState = { running: false, progress: null };
    if (!lastResult) await loadSavedResult();
    if (hostEl) renderScreen();
  });

  window.addEventListener('app:resume', () => {
    if (hostEl) syncScanState();
  });
}

function esc(v) {
  return String(v || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}
