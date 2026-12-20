export const order = 30;

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'svg', 'avif', 'bmp', 'heic', 'heif']);
const EXIF_EXTS = new Set(['jpg', 'jpeg', 'heic', 'heif', 'webp', 'png']);
const DB_ALIAS = 'archivarius';

const DEFAULTS = {
  vaultDir: '/sdcard/ARHIVARIUS/DATA',
  dbPath: '/sdcard/MyEco/data/archivarius.db'
};

function ensureCss() {
  const id = 'myeco-tovault-css';
  if (document.getElementById(id)) return;
  const link = document.createElement('link');
  link.id = id;
  link.rel = 'stylesheet';
  link.href = 'https://app.local/plugins/to_vault/to_vault.css';
  document.head.appendChild(link);
}

function getStemAndExt(filename) {
  const idx = filename.lastIndexOf('.');
  if (idx <= 0) return { stem: filename, ext: '' };
  return { stem: filename.slice(0, idx), ext: filename.slice(idx + 1).toLowerCase() };
}

function normalizeStem(stem) {
  const wrong = /((?:IMG|PANO)_20\d{6}_\d{6})[~_-]\(?0?\d{3,}\)?/i;
  const pattern = /((?:IMG|PANO)_20\d{6}_\d{6})[~_-]\(?0?\d\)?/i;
  if (wrong.test(stem)) return stem;
  return stem.replace(pattern, '$1');
}

function formatSqlDate(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function parseExifDateStr(str) {
  if (!str) return null;
  const m = String(str).match(/^(\d{4}):(\d{2}):(\d{2})\s+(\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}`;
}

function parseDateFromFilename(name) {
  let m = name.match(/(?:IMG|PANO|VID|MVIMG)_?(20\d{2})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})/i);
  if (m) return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}`;
  m = name.match(/Screenshot_(20\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})/i);
  if (m) return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}`;
  return null;
}

function prepareTags(rawStr) {
  const cleaned = String(rawStr || '').replace(/[^\p{L}\p{N}_\s]/gu, ' ');
  const parts = cleaned.split(/\s+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  return Array.from(new Set(parts)).join(' ');
}

function joinArchivePath(vaultDir, dbRelPath, fileName) {
  const cleanRoot = vaultDir.replace(/\/+$/, '');
  const cleanRel = String(dbRelPath || '').replace(/^\/+|\/+$/g, '');
  return cleanRel ? `${cleanRoot}/${cleanRel}/${fileName}` : `${cleanRoot}/${fileName}`;
}

function pluralFiles(n) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return 'файл';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return 'файла';
  return 'файлов';
}

function VAULT_SVG() {
  return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block"><path d="M21 8v13H3V8"/><path d="M1 3h22v5H1z"/><path d="M10 12h4"/></svg>`;
}

export async function init(api) {
  if (!api.browser) return;
  ensureCss();

  let cfg = await api.settings.loadPluginConfig('to_vault', DEFAULTS);
  let closeOverlayFn = null;
  let closeSummaryFn = null;
  let cancelLoadFn = null;

  api.settings.registerSection({
    id: 'to_vault',
    title: 'Плагин To Vault',
    order: 28,
    render: async (el) => {
      const [vSt, dSt] = await Promise.all([
        api.native.call('fs.stat', { path: cfg.vaultDir }),
        api.native.call('fs.exists', { path: cfg.dbPath })
      ]);
      el.innerHTML = `
        <div class="field-label">Корневая папка хранилища (vaultDir) ${vSt.exists && vSt.isDir ? '✓' : '⚠ не найдена'}</div>
        <input class="input" id="tv-vault-dir" value="${esc(cfg.vaultDir)}">
        <div class="field-label">База данных SQLite (archivarius) ${dSt.exists ? '✓' : '⚠ НЕ НАЙДЕНА'}</div>
        <input class="input" id="tv-db-path" value="${esc(cfg.dbPath)}">
        <button class="btn primary btn-save-center" id="tv-save-cfg">Сохранить настройки To Vault</button>
      `;
      el.querySelector('#tv-save-cfg').onclick = async () => {
        const next = {
          vaultDir: el.querySelector('#tv-vault-dir').value.trim().replace(/\/+$/, ''),
          dbPath: el.querySelector('#tv-db-path').value.trim()
        };
        await api.settings.savePluginConfig('to_vault', next);
        cfg = next;
        await api.native.call('system.toast', { text: 'Настройки To Vault сохранены' });
      };
    }
  });

  async function openDb() {
    const ex = await api.native.call('fs.exists', { path: cfg.dbPath });
    if (!ex.exists) throw new Error(`БД не найдена: ${cfg.dbPath}`);
    await api.native.call('db.open', { alias: DB_ALIAS, path: cfg.dbPath });
    const schema = await api.native.call('db.query', {
      alias: DB_ALIAS,
      sql: 'PRAGMA table_info(archivarius)'
    });
    const cols = new Set((schema.rows || []).map((r) => r.name));
    if (!cols.size) throw new Error('Таблица archivarius не найдена в БД');
    return cols;
  }

  function openComparePair(clickedPath, otherPath) {
    const toObj = (p) => ({ name: p.split('/').pop() || p, path: p });
    const ext = getStemAndExt(clickedPath).ext;
    if (IMAGE_EXTS.has(ext) && api.viewer) {
      const list = [toObj(clickedPath)];
      if (otherPath && IMAGE_EXTS.has(getStemAndExt(otherPath).ext)) {
        list.push(toObj(otherPath));
      }
      api.viewer.open(list[0], list);
    } else {
      api.native.call('system.openExternal', { path: clickedPath });
    }
  }

  async function openVaultForm(paths) {
    if (!cfg.vaultDir || !cfg.dbPath) {
      api.native.call('system.toast', { text: 'Настройте vaultDir и dbPath в Настройках' });
      api.screens.activate('settings', true);
      return;
    }

    let tableCols;
    try {
      tableCols = await openDb();
    } catch (err) {
      api.native.call('system.toast', { text: err.message });
      return;
    }

    const rawItemsMap = new Map(api.store.get().rawItems.map((i) => [i.path, i]));
    const entries = [];

    let canceled = false;
    const loadBackdrop = document.createElement('div');
    loadBackdrop.className = 'modal-backdrop';
    loadBackdrop.innerHTML = `
      <div class="modal-card" style="max-width:300px;align-items:center;padding:20px;gap:12px;text-align:center">
        <div class="tv-spinner"></div>
        <div style="font-size:14px;font-weight:600">Подготовка файлов...</div>
        <div id="tv-load-counter" style="font-size:13px;color:var(--muted);font-variant-numeric:tabular-nums">0 / ${paths.length}</div>
        <button class="btn sm" id="tv-load-cancel">Отмена</button>
      </div>
    `;
    document.body.appendChild(loadBackdrop);
    const counterEl = loadBackdrop.querySelector('#tv-load-counter');
    const closeLoad = () => {
      canceled = true;
      loadBackdrop.remove();
      cancelLoadFn = null;
    };
    cancelLoadFn = closeLoad;
    loadBackdrop.querySelector('#tv-load-cancel').onclick = closeLoad;

    try {
      for (let idx = 0; idx < paths.length; idx++) {
        if (canceled) return;
        const p = paths[idx];
        counterEl.textContent = `${idx + 1} / ${paths.length}`;
      const st = rawItemsMap.get(p) || await api.native.call('fs.stat', { path: p });
      const origName = p.split('/').pop() || p;
      const { stem, ext } = getStemAndExt(origName);
      const normStem = normalizeStem(stem);
      const normName = ext ? `${normStem}.${ext}` : normStem;

      let exifInfo = null;
      if (EXIF_EXTS.has(ext)) {
        try { exifInfo = await api.native.call('media.getExif', { path: p }); } catch (_) {}
      }

      const createdStr =
        parseExifDateStr(exifInfo?.dateTime) ||
        parseDateFromFilename(origName) ||
        formatSqlDate(st.mtime || Date.now());
      const changedStr = formatSqlDate(st.mtime || Date.now());

      let gpsTag = '';
      if (exifInfo && typeof exifInfo.gpsLat === 'number' && typeof exifInfo.gpsLon === 'number') {
        const lon = Math.round(exifInfo.gpsLon * 100000) / 100000;
        const lat = Math.round(exifInfo.gpsLat * 100000) / 100000;
        if (lon !== 0 || lat !== 0) gpsTag = `@gps:(${lon},${lat})`;
      }

      // Проверка дублей в БД только по имени (полный: имя+размер; неполный: имя)
      const dupRes = await api.native.call('db.query', {
        alias: DB_ALIAS,
        sql: 'SELECT id, name, path, size FROM archivarius WHERE name = ? OR name = ?',
        params: [origName, normName]
      });

      const matches = dupRes.rows || [];
      const fullDup = matches.find((r) => Number(r.size) === Number(st.size));
      const nameOnly = !fullDup ? matches : [];

      entries.push({
        srcPath: p,
        origName,
        ext,
        editStem: normStem,
        size: st.size,
        createdStr,
        changedStr,
        gpsTag,
        indivTags: '',
        skipDuplicate: Boolean(fullDup),
        fullDup,
        nameOnly
      });
      }
    } finally {
      loadBackdrop.remove();
      cancelLoadFn = null;
    }

    if (canceled) return;
    renderOverlay(entries, tableCols);
  }

  function renderOverlay(entries, tableCols) {
    closeOverlayFn?.();

    const overlay = document.createElement('div');
    overlay.className = 'tv-overlay';

    const header = document.createElement('div');
    header.className = 'tv-header';
    header.innerHTML = `
      <div class="tv-title">В Vault (${entries.length})</div>
      <button class="btn sm" id="tv-close">✕</button>
    `;

    const body = document.createElement('div');
    body.className = 'tv-body';

    const dupItems = entries.filter((e) => e.fullDup || e.nameOnly.length);
    if (dupItems.length > 0) {
      const dupsBox = document.createElement('div');
      dupsBox.className = 'tv-dups';
      dupsBox.innerHTML = `<div class="tv-block-title" style="color:#ff7b72">Найдены дубли в БД</div>`;

      dupItems.forEach((e) => {
        if (e.fullDup) {
          const dbFull = joinArchivePath(cfg.vaultDir, e.fullDup.path, e.fullDup.name);
          const row = document.createElement('div');
          row.className = 'tv-dup-item';
          row.innerHTML = `
            <div>⛔ <b>Полный дубль (пропущен):</b> ${esc(e.origName)} (${api.format.formatSize(e.size)})</div>
            <div><span class="tv-link" data-open="src">Открыть исходник</span> · <span class="tv-link" data-open="db">В архиве: ${esc((e.fullDup.path || '') + e.fullDup.name)}</span></div>
          `;
          row.querySelector('[data-open="src"]').onclick = () => openComparePair(e.srcPath, dbFull);
          row.querySelector('[data-open="db"]').onclick = () => openComparePair(dbFull, e.srcPath);
          dupsBox.appendChild(row);
        }
        e.nameOnly.forEach((r) => {
          const dbFull = joinArchivePath(cfg.vaultDir, r.path, r.name);
          const row = document.createElement('div');
          row.className = 'tv-dup-item';
          row.innerHTML = `
            <div>⚠️ <b>Совпадение имени:</b> ${esc(e.origName)} (${api.format.formatSize(e.size)} vs в БД ${api.format.formatSize(r.size)})</div>
            <div><span class="tv-link" data-open="src">Открыть исходник</span> · <span class="tv-link" data-open="db">В архиве: ${esc((r.path || '') + r.name)}</span></div>
          `;
          row.querySelector('[data-open="src"]').onclick = () => openComparePair(e.srcPath, dbFull);
          row.querySelector('[data-open="db"]').onclick = () => openComparePair(dbFull, e.srcPath);
          dupsBox.appendChild(row);
        });
      });

      body.appendChild(dupsBox);
    }

    const dirBlock = document.createElement('div');
    dirBlock.className = 'tv-block';
    dirBlock.innerHTML = `<div class="tv-block-title">Целевая папка (${esc(cfg.vaultDir)})</div>`;

    const autoTagsHint = document.createElement('div');
    autoTagsHint.className = 'tv-auto-tags';

    function updateAutoTagsHint(relPath) {
      const tags = prepareTags(String(relPath || '').replace(/\//g, ' '));
      autoTagsHint.textContent = tags ? `Авто-теги папки: ${tags}` : 'Авто-теги папки: —';
    }

    const treeWidget = api.dirTree
      ? api.dirTree.createWidget({
          rootPath: cfg.vaultDir,
          initialPath: '',
          onPathChange: updateAutoTagsHint
        })
      : null;

    let fallbackInput = null;
    if (treeWidget) {
      dirBlock.appendChild(treeWidget.el);
    } else {
      fallbackInput = document.createElement('input');
      fallbackInput.className = 'input';
      fallbackInput.placeholder = 'Относительный путь в архиве';
      fallbackInput.oninput = (e) => updateAutoTagsHint(e.target.value);
      dirBlock.appendChild(fallbackInput);
    }
    updateAutoTagsHint('');
    body.appendChild(dirBlock);

    const tagsBlock = document.createElement('div');
    tagsBlock.className = 'tv-block';
    tagsBlock.innerHTML = `<div class="tv-block-title">Общие теги</div>`;
    const commonTagsInput = document.createElement('input');
    commonTagsInput.className = 'input';
    commonTagsInput.placeholder = 'Теги через пробел...';
    tagsBlock.append(commonTagsInput, autoTagsHint);
    body.appendChild(tagsBlock);

    const filesBlock = document.createElement('div');
    filesBlock.className = 'tv-block';
    filesBlock.innerHTML = `<div class="tv-block-title">Файлы</div>`;

    entries.forEach((entry) => {
      const row = document.createElement('div');
      row.className = 'tv-file-row' + (entry.skipDuplicate ? ' skipped' : '');

      const nameWrap = document.createElement('div');
      nameWrap.className = 'tv-name-wrap';

      const nameInput = document.createElement('input');
      nameInput.className = 'input';
      nameInput.value = entry.editStem;
      nameInput.disabled = entry.skipDuplicate;
      nameInput.oninput = (ev) => { entry.editStem = ev.target.value; };
      nameWrap.appendChild(nameInput);

      if (entry.ext) {
        const extBadge = document.createElement('span');
        extBadge.className = 'tv-ext-badge';
        extBadge.textContent = `.${entry.ext}`;
        nameWrap.appendChild(extBadge);
      }

      const meta = document.createElement('div');
      meta.className = 'tv-file-meta';
      meta.innerHTML = `
        <span>${api.format.formatSize(entry.size)} · ${entry.createdStr}</span>
        <span>${entry.skipDuplicate ? 'Пропущен (дубль)' : (entry.gpsTag || '+ инд. теги')}</span>
      `;

      const indivInput = document.createElement('input');
      indivInput.className = 'input';
      indivInput.placeholder = 'Индивидуальные теги через пробел...';
      indivInput.style.display = 'none';
      indivInput.oninput = (ev) => { entry.indivTags = ev.target.value; };

      if (!entry.skipDuplicate) {
        meta.onclick = () => {
          const open = indivInput.style.display === 'none';
          indivInput.style.display = open ? 'block' : 'none';
          if (open) indivInput.focus();
        };
      }

      row.append(nameWrap, meta, indivInput);
      filesBlock.appendChild(row);
    });
    body.appendChild(filesBlock);

    const activeCount = entries.filter((e) => !e.skipDuplicate).length;
    const footer = document.createElement('div');
    footer.className = 'tv-footer';
    const submitBtn = document.createElement('button');
    submitBtn.className = 'btn primary btn-save-center';
    submitBtn.style.marginTop = '0';
    submitBtn.textContent = activeCount > 0 ? `Перенести в Vault (${activeCount})` : 'Нет новых файлов для переноса';
    submitBtn.disabled = activeCount === 0;
    footer.appendChild(submitBtn);

    overlay.append(header, body, footer);
    document.body.appendChild(overlay);

    const close = () => {
      overlay.remove();
      closeOverlayFn = null;
    };
    closeOverlayFn = close;
    header.querySelector('#tv-close').onclick = close;

    submitBtn.onclick = async () => {
      const relPath = (treeWidget ? treeWidget.getPath() : fallbackInput.value).trim().replace(/^\/+|\/+$/g, '');
      const cleanVault = cfg.vaultDir.replace(/\/+$/, '');
      const targetDir = relPath ? `${cleanVault}/${relPath}` : cleanVault;

      const dirStat = await api.native.call('fs.stat', { path: targetDir });
      if (!dirStat.exists || !dirStat.isDir) {
        const okCreate = confirm(`Папка "${targetDir}" не существует.\nСоздать её и перенести файлы?`);
        if (!okCreate) return;
        await api.native.call('fs.mkdir', { path: targetDir });
        await api.dirTree?.addPathToCache(cleanVault, relPath);
      }

      submitBtn.disabled = true;
      submitBtn.textContent = 'Перенос...';

      try {
        const stats = await executeTransfer({
          entries,
          targetDir,
          relPath,
          commonTags: commonTagsInput.value,
          tableCols
        });
        close();
        showSummaryModal(stats);
        api.browser.clearSelection();
        const curPath = api.store.get().currentPath;
        if (curPath) await api.browser.loadDir(curPath);
      } catch (err) {
        api.native.call('system.toast', { text: 'Ошибка переноса: ' + err.message });
        submitBtn.disabled = false;
        submitBtn.textContent = `Перенести в Vault (${activeCount})`;
      }
    };
  }

  async function executeTransfer({ entries, targetDir, relPath, commonTags, tableCols }) {
    let moved = 0;
    let skippedDb = 0;
    let skippedDisk = 0;
    const movedNames = [];
    const notes = [];
    const movedPaths = [];
    const folderTags = relPath.replace(/\//g, ' ');
    const addedStr = formatSqlDate(Date.now());

    for (const entry of entries) {
      if (entry.skipDuplicate) {
        skippedDb++;
        continue;
      }

      const stem = (entry.editStem || '').trim() || getStemAndExt(entry.origName).stem;
      let targetName = entry.ext ? `${stem}.${entry.ext}` : stem;
      let destPath = `${targetDir}/${targetName}`;

      const existSt = await api.native.call('fs.stat', { path: destPath });
      if (existSt.exists) {
        if (Number(existSt.size) === Number(entry.size)) {
          skippedDisk++;
          notes.push(`Пропущен (есть на диске с тем же размером): ${targetName}`);
          continue;
        }
        let i = 1;
        while (true) {
          const alt = entry.ext ? `${stem}_${i}.${entry.ext}` : `${stem}_${i}`;
          const altPath = `${targetDir}/${alt}`;
          const st2 = await api.native.call('fs.stat', { path: altPath });
          if (!st2.exists) {
            targetName = alt;
            destPath = altPath;
            notes.push(`Переименован при конфликте имени: ${targetName}`);
            break;
          }
          i++;
        }
      }

      await api.native.call('fs.move', { from: entry.srcPath, to: destPath, overwrite: false });
      movedPaths.push(destPath);
      movedNames.push(targetName);

      let tagsStr = prepareTags(`${commonTags} ${folderTags} ${entry.indivTags}`);
      if (entry.gpsTag) {
        tagsStr = tagsStr ? `${tagsStr} ${entry.gpsTag}` : entry.gpsTag;
      }

      const dbRelPath = relPath ? `${relPath}/` : '';
      const cols = ['name', 'path', 'size', 'created', 'changed', 'added', 'tags'];
      const vals = [targetName, dbRelPath, entry.size, entry.createdStr, entry.changedStr, addedStr, tagsStr];

      if (tableCols.has('old_file_name')) { cols.push('old_file_name'); vals.push(''); }
      if (tableCols.has('title')) { cols.push('title'); vals.push(''); }
      if (tableCols.has('upd_at')) { cols.push('upd_at'); vals.push(addedStr); }

      await api.native.call('db.execute', {
        alias: DB_ALIAS,
        sql: `INSERT INTO archivarius (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
        params: vals
      });
      moved++;
    }

    if (movedPaths.length > 0) {
      await api.native.call('fs.mediaScan', { paths: movedPaths });
    }

    return { moved, skippedDb, skippedDisk, relPath, movedNames, notes };
  }

  function showSummaryModal({ moved, skippedDb, skippedDisk, relPath, movedNames, notes }) {
    closeSummaryFn?.();
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const card = document.createElement('div');
    card.className = 'modal-card';

    const skippedHtml = [
      skippedDb > 0 ? `<div>Пропущено (дубли в БД): <b>${skippedDb}</b></div>` : '',
      skippedDisk > 0 ? `<div>Пропущено (есть на диске): <b>${skippedDisk}</b></div>` : ''
    ].filter(Boolean).join('');

    const filesHtml = movedNames.length > 0
      ? `<div class="logs-box" style="max-height:180px">${movedNames.map(esc).join('\n')}</div>`
      : '';

    const notesHtml = notes.length > 0
      ? `<div class="logs-box" style="max-height:120px;color:#fbbf24">${notes.map(esc).join('\n')}</div>`
      : '';

    card.innerHTML = `
      <div class="modal-header">
        <span>Перенос ${moved} ${pluralFiles(moved)}</span>
        <button class="btn sm" id="tvs-close">✕</button>
      </div>
      <div class="modal-body">
        <div>Папка: <b>${esc(relPath || '/')}</b></div>
        ${filesHtml}
        ${skippedHtml}
        ${notesHtml}
        <button class="btn primary btn-save-center" id="tvs-ok">Готово</button>
      </div>
    `;
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    const close = () => {
      backdrop.remove();
      closeSummaryFn = null;
    };
    closeSummaryFn = close;
    card.querySelector('#tvs-close').onclick = close;
    card.querySelector('#tvs-ok').onclick = close;
    backdrop.onclick = (e) => { if (e.target === backdrop) close(); };
  }

  api.slots.register('browser:bulk-actions', ({ paths }) => {
    if (!paths || paths.length === 0) return null;
    const btn = document.createElement('button');
    btn.className = 'btn sm';
    btn.innerHTML = `${VAULT_SVG()} <span>Vault</span>`;
    btn.onclick = () => openVaultForm(paths);
    return btn;
  }, 2);

  api.events.on('system:back', (ctx) => {
    if (!ctx.handled && cancelLoadFn) {
      cancelLoadFn();
      ctx.handled = true;
      return;
    }
    if (!ctx.handled && closeSummaryFn) {
      closeSummaryFn();
      ctx.handled = true;
    }
  }, 90);

  api.events.on('system:back', (ctx) => {
    if (!ctx.handled && closeOverlayFn) {
      closeOverlayFn();
      ctx.handled = true;
    }
  }, 70);
}

function esc(v) {
  return String(v || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}
