export const order = 8;

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'svg', 'avif', 'bmp', 'heic', 'heif']);
const EXIF_EXTS = new Set(['jpg', 'jpeg', 'heic', 'heif', 'webp', 'png']);
const AVIF_CONVERT_EXTS = new Set(['jpg', 'jpeg', 'heic', 'heif', 'bmp', 'png', 'webp']);
const VIDEO_EXTS = new Set(['mp4', 'mov', 'mkv', 'm4v', 'avi', '3gp', 'webm', 'mts', 'm2ts', 'ts', 'flv', 'wmv']);
const DB_ALIAS = 'archivarius';

const PHOTO_JOBS_DIR = '/sdcard/MyEco/tmp/photo_jobs';
const VIDEO_JOBS_DIR = '/sdcard/MyEco/tmp/video_jobs';
const SUMMARIES_DIR = '/sdcard/MyEco/tmp/vault_summaries';
const TERMUX_PKG = 'com.termux';
const TERMUX_PERM = 'com.termux.permission.RUN_COMMAND';

const VIDEO_PRESETS = {
  normal: { label: 'Обычный (preset 8, CRF 30)', preset: 8, crf: 30, lp: 4 },
  quality: { label: 'Лучше качество (preset 7, CRF 27)', preset: 7, crf: 27, lp: 4 }
};

const DEFAULTS = {
  vaultDir: '/sdcard/ARHIVARIUS/DATA',
  dbPath: '/sdcard/MyEco/data/archivarius.db',
  vaultTrashDir: '/sdcard/MyEco/vault_trash',
  compressAvif: true,
  avifQuality: 75,
  compressVideo: true,
  videoPreset: 'normal',
  videoAudioCodec: 'libopus',
  trashOriginalsOnCompress: true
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

function VAULT_SVG() {
  return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block"><path d="M21 8v13H3V8"/><path d="M1 3h22v5H1z"/><path d="M10 12h4"/></svg>`;
}

function COMPRESS_SVG() {
  return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block"><line x1="4" y1="12" x2="20" y2="12"/><polyline points="9 6 12 9 15 6"/><line x1="12" y1="3" x2="12" y2="9"/><polyline points="9 18 12 15 15 18"/><line x1="12" y1="21" x2="12" y2="15"/></svg>`;
}

function TRASH_SVG() {
  return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>`;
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
  const m = String(str).match(/^(\d{4})[:\-](\d{2})[:\-](\d{2})[T\s]+(\d{2}):(\d{2}):(\d{2})/);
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

function buildFolderTags(relPath) {
  const segs = String(relPath || '').replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
  if (segs.length > 0 && segs[0].toLowerCase() === 'фото') segs.shift();
  return prepareTags(segs.join(' '));
}

function prepareTags(rawStr) {
  const cleaned = String(rawStr || '').replace(/[^\p{L}\p{N}_\s]/gu, ' ');
  const parts = cleaned.split(/\s+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  return Array.from(new Set(parts)).join(' ');
}

function escapeSqlLike(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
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

function sanitizeTsvField(v) {
  return String(v ?? '').replace(/[\t\r\n]/g, ' ');
}

export async function init(api) {
  if (!api.browser) return;
  ensureCss();

  let cfg = await api.settings.loadPluginConfig('to_vault', DEFAULTS);
  cfg.avifQuality = Math.min(100, Math.max(1, Number(cfg.avifQuality) || 75));
  cfg.compressAvif = cfg.compressAvif !== false;
  cfg.compressVideo = cfg.compressVideo !== false;
  cfg.videoPreset = VIDEO_PRESETS[cfg.videoPreset] ? cfg.videoPreset : 'normal';
  cfg.videoAudioCodec = cfg.videoAudioCodec === 'aac' ? 'aac' : 'libopus';
  cfg.vaultTrashDir = (cfg.vaultTrashDir || DEFAULTS.vaultTrashDir).replace(/\/+$/, '');
  cfg.trashOriginalsOnCompress = cfg.trashOriginalsOnCompress !== false;

  let closeOverlayFn = null;
  let activeFormHooks = null;
  let formSubmitted = false;
  let closeSummaryFn = null;
  let closeCompressModalFn = null;
  let cancelLoadFn = null;

  let bgBarEl = null;
  let bgPollTimer = null;
  const pendingSummaries = [];

  function flushSummaries() {
    if (pendingSummaries.length === 0) return;
    if (document.querySelector('.tv-overlay, .crop-overlay, .modal-backdrop')) return;
    const stats = pendingSummaries.shift();
    if (stats) showSummaryModal(stats);
  }

  function formatProgressCounter(done, total, origBytes, finalBytes) {
    if (origBytes > 0) {
      const pct = Math.round((finalBytes / origBytes) * 100);
      return `${done}/${total} (${api.format.formatSize(origBytes)} > ${api.format.formatSize(finalBytes)} / ${pct}%)`;
    }
    return `${done}/${total}`;
  }

  function isInsideVault(p) {
    if (!p || !cfg.vaultDir) return false;
    const cleanV = cfg.vaultDir.replace(/\/+$/, '');
    const cleanP = String(p).replace(/\/+$/, '');
    return cleanP === cleanV || cleanP.startsWith(cleanV + '/');
  }

  function getRelDirFromVault(dirPath) {
    const cleanVault = cfg.vaultDir.replace(/\/+$/, '');
    const cleanDir = String(dirPath || '').replace(/\/+$/, '');
    if (!cleanDir.startsWith(cleanVault)) return '';
    return cleanDir.slice(cleanVault.length).replace(/^\/+/, '');
  }

  function getPathCandidates(relDir) {
    if (!relDir) return ['', '/'];
    return [`${relDir}/`, `/${relDir}/`, relDir];
  }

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

  async function resolveUniqueDest(targetDir, stem, ext, origSize) {
    let idx = 0;
    while (true) {
      const name = idx === 0
        ? (ext ? `${stem}.${ext}` : stem)
        : (ext ? `${stem}_${idx}.${ext}` : `${stem}_$idx`);
      const fullPath = `${targetDir}/${name}`;
      const st = await api.native.call('fs.stat', { path: fullPath });
      if (!st.exists) return { skippedDisk: false, fileName: name, destPath: fullPath, renamed: idx > 0 };
      if (idx === 0 && origSize !== null && Number(st.size) === Number(origSize)) {
        return { skippedDisk: true, fileName: name, destPath: fullPath };
      }
      idx++;
    }
  }

  async function insertArchiveRow(tableCols, { finalName, relPath, finalSize, createdStr, changedStr, addedStr, tagsStr }) {
    const dbRelPath = relPath ? `${relPath}/` : '';
    const cols = ['name', 'path', 'size', 'created', 'changed', 'added', 'tags'];
    const vals = [finalName, dbRelPath, finalSize, createdStr, changedStr, addedStr, tagsStr];

    if (tableCols.has('old_file_name')) { cols.push('old_file_name'); vals.push(''); }
    if (tableCols.has('title')) { cols.push('title'); vals.push(''); }
    if (tableCols.has('upd_at')) { cols.push('upd_at'); vals.push(addedStr); }

    await api.native.call('db.execute', {
      alias: DB_ALIAS,
      sql: `INSERT INTO archivarius (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
      params: vals
    });
  }

  async function moveToVaultTrash(paths, opts = {}) {
    const vaultPaths = (paths || []).filter((p) => isInsideVault(p));
    if (vaultPaths.length === 0) return null;

    if (!cfg.vaultTrashDir) {
      api.native.call('system.toast', { text: 'Укажите папку корзины в Настройках → To Vault' });
      return null;
    }

    if (!opts.skipConfirm) {
      const previewNames = vaultPaths.slice(0, 5).map((p) => p.split('/').pop()).join('\n')
        + (vaultPaths.length > 5 ? `\n... и ещё ${vaultPaths.length - 5}` : '');
      const ok = await api.ui.confirm({
        title: `Удалить ${vaultPaths.length} ${pluralFiles(vaultPaths.length)} в корзину?`,
        text: previewNames,
        okText: 'В корзину',
        danger: true
      });
      if (!ok) return null;
    }

    let tableCols = null;
    try {
      tableCols = await openDb();
    } catch (err) {
      api.native.call('system.toast', { text: 'БД: ' + err.message });
      return null;
    }

    const extraTags = Array.isArray(opts.extraTags) && opts.extraTags.length > 0
      ? opts.extraTags
      : ['del'];
    const cleanVault = cfg.vaultDir.replace(/\/+$/, '');
    const cleanTrash = cfg.vaultTrashDir.replace(/\/+$/, '');
    const updStr = formatSqlDate(Date.now());
    const scanPaths = [];
    const movedPaths = [];
    const movedMap = {};

    for (const srcPath of vaultPaths) {
      const rel = srcPath.slice(cleanVault.length).replace(/^\/+/, '');
      const parts = rel.split('/');
      const fileName = parts.pop();
      const relDir = parts.join('/');

      const destDir = relDir ? `${cleanTrash}/${relDir}` : cleanTrash;
      await api.native.call('fs.mkdir', { path: destDir });

      const { stem, ext } = getStemAndExt(fileName);
      const unique = await resolveUniqueDest(destDir, stem, ext, null);
      await api.native.call('fs.move', { from: srcPath, to: unique.destPath, overwrite: false });

      movedPaths.push(srcPath);
      movedMap[srcPath] = unique.destPath;
      scanPaths.push(srcPath, unique.destPath);

      const pathCands = getPathCandidates(relDir);
      const placeholders = pathCands.map(() => '?').join(',');
      const res = await api.native.call('db.query', {
        alias: DB_ALIAS,
        sql: `SELECT id, tags FROM archivarius WHERE name = ? AND path IN (${placeholders})`,
        params: [fileName, ...pathCands]
      });

      for (const row of res.rows || []) {
        const curTags = String(row.tags || '').split(/\s+/).map((s) => s.trim()).filter(Boolean);
        for (const tag of extraTags) {
          if (!curTags.some((t) => t.toLowerCase() === tag.toLowerCase())) curTags.push(tag);
        }
        const nextTags = curTags.join(' ');
        if (tableCols.has('upd_at')) {
          await api.native.call('db.execute', {
            alias: DB_ALIAS,
            sql: 'UPDATE archivarius SET tags = ?, upd_at = ? WHERE id = ?',
            params: [nextTags, updStr, row.id]
          });
        } else {
          await api.native.call('db.execute', {
            alias: DB_ALIAS,
            sql: 'UPDATE archivarius SET tags = ? WHERE id = ?',
            params: [nextTags, row.id]
          });
        }
      }
    }

    if (scanPaths.length > 0) {
      await api.native.call('fs.mediaScan', { paths: scanPaths });
    }
    if (!opts.skipToast) {
      api.native.call('system.toast', { text: `В корзину перемещено: ${movedPaths.length}` });
    }
    return { movedCount: movedPaths.length, movedPaths, movedMap };
  }

  function removeBgBar() {
    bgBarEl?.remove();
    bgBarEl = null;
  }

  function renderVideoBgBar(videoInfo) {
    if (!videoInfo) {
      removeBgBar();
      return;
    }
    if (!bgBarEl) {
      bgBarEl = document.createElement('div');
      bgBarEl.className = 'tv-bg-bar';
      document.body.appendChild(bgBarEl);
    }
    const prog = formatProgressCounter(
      videoInfo.curIdx || 1,
      videoInfo.total || 1,
      videoInfo.origBytes || 0,
      videoInfo.finalBytes || 0
    );
    const totalRem = videoInfo.totalRemaining || 0;
    const qSuffix = totalRem > (videoInfo.total || 0) ? ` · очередь ${totalRem}` : '';
    const title = `AV1 видео ${prog}${qSuffix}`;
    const sub = `${videoInfo.curName || 'видео'} · кодирование в Termux`;
    const isCanceling = Boolean(videoInfo.isCanceling);

    bgBarEl.innerHTML = `
      <div class="tv-bg-info">
        <div class="tv-bg-title">${esc(title)}</div>
        <div class="tv-bg-sub">${esc(sub)}</div>
      </div>
      <button class="btn sm danger" id="tv-bg-cancel">${isCanceling ? 'Остановка...' : 'Отмена'}</button>
    `;
    const cancelBtn = bgBarEl.querySelector('#tv-bg-cancel');
    cancelBtn.onclick = async () => {
      if (isCanceling) {
        const force = await api.ui.confirm({
          title: 'Задача не отвечает',
          text: 'Остановка уже запрошена. Принудительно сбросить зависшую задачу?',
          okText: 'Сбросить',
          danger: true
        });
        if (force) {
          await api.native.call('vault.cancelCompressService', { force: true });
        }
        return;
      }
      cancelBtn.textContent = 'Остановка...';
      await api.native.call('vault.cancelCompressService', { force: false });
      api.native.call('system.toast', { text: 'Останавливаю кодирование...' });
    };
  }

  async function syncServiceState() {
    try {
      const state = await api.native.call('vault.getServiceState');
      if (state.videoActive && state.videoInfo) {
        renderVideoBgBar(state.videoInfo);
      } else {
        removeBgBar();
      }
      if (state.running) {
        scheduleBgPoll(2000);
      }
    } catch (_) {}
  }

  function scheduleBgPoll(ms = 2000) {
    if (bgPollTimer) clearTimeout(bgPollTimer);
    bgPollTimer = setTimeout(() => {
      bgPollTimer = null;
      syncServiceState();
    }, ms);
  }

  async function consumePendingSummaries() {
    try {
      const ex = await api.native.call('fs.exists', { path: SUMMARIES_DIR });
      if (!ex.exists) return;
      const list = await api.native.call('fs.listDir', { path: SUMMARIES_DIR });
      const files = (list.items || [])
        .filter((f) => !f.isDir && f.name.endsWith('.json'))
        .sort((a, b) => a.name.localeCompare(b.name));
      for (const f of files) {
        try {
          const txt = await api.native.call('fs.readText', { path: f.path });
          const summary = JSON.parse(txt.text);
          pendingSummaries.push(summary);
        } catch (_) {}
        try {
          await api.native.call('fs.delete', { path: f.path, recursive: false });
        } catch (_) {}
      }
      flushSummaries();
    } catch (_) {}
  }

  async function ensureNotifyPermission() {
    try {
      const perm = await api.native.call('notify.hasPermission');
      if (!perm.granted) {
        await api.native.call('notify.requestPermission');
      }
    } catch (_) {}
  }

  async function ensureTermuxReady() {
    const inst = await api.native.call('intent.isInstalled', { packageName: TERMUX_PKG });
    if (!inst.installed) {
      throw new Error('Termux не установлен');
    }
    const perm = await api.native.call('intent.hasPermission', { permission: TERMUX_PERM });
    if (!perm.granted) {
      await api.native.call('intent.requestPermission', { permission: TERMUX_PERM, requestCode: 1003 });
      throw new Error('Выдайте разрешение на запуск команд Termux и повторите');
    }
  }

  api.vault = {
    getConfig: () => ({ ...cfg }),
    isInsideVault,
    getPathCandidates,
    openDb,
    moveToVaultTrash,
    openVaultForm
  };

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
        <div class="field-label">Корзина для файлов из Vault (vaultTrashDir)</div>
        <input class="input" id="tv-trash-dir" value="${esc(cfg.vaultTrashDir)}">
        <div class="field-label">Качество сжатия AVIF (1–100, по умолч. 75)</div>
        <input class="input" id="tv-avif-q" type="number" min="1" max="100" value="${Number(cfg.avifQuality) || 75}">
        <div class="field-label">Пресет сжатия видео AV1 (Termux SVT-AV1)</div>
        <select class="input" id="tv-vid-preset">
          <option value="normal" ${cfg.videoPreset === 'normal' ? 'selected' : ''}>${esc(VIDEO_PRESETS.normal.label)}</option>
          <option value="quality" ${cfg.videoPreset === 'quality' ? 'selected' : ''}>${esc(VIDEO_PRESETS.quality.label)}</option>
        </select>
        <div class="field-label">Аудио при несовместимом с MP4 кодеке (остальные копируются)</div>
        <select class="input" id="tv-vid-audio">
          <option value="libopus" ${cfg.videoAudioCodec === 'libopus' ? 'selected' : ''}>Opus 96 kbps (libopus)</option>
          <option value="aac" ${cfg.videoAudioCodec === 'aac' ? 'selected' : ''}>AAC 128 kbps (макс. совместимость)</option>
        </select>
        <button class="btn primary btn-save-center" id="tv-save-cfg">Сохранить настройки To Vault</button>
      `;
      el.querySelector('#tv-save-cfg').onclick = async () => {
        const q = Math.min(100, Math.max(1, Number(el.querySelector('#tv-avif-q').value) || 75));
        const next = {
          ...cfg,
          vaultDir: el.querySelector('#tv-vault-dir').value.trim().replace(/\/+$/, ''),
          dbPath: el.querySelector('#tv-db-path').value.trim(),
          vaultTrashDir: el.querySelector('#tv-trash-dir').value.trim().replace(/\/+$/, ''),
          avifQuality: q,
          videoPreset: el.querySelector('#tv-vid-preset').value,
          videoAudioCodec: el.querySelector('#tv-vid-audio').value
        };
        await api.settings.savePluginConfig('to_vault', next);
        cfg = next;
        await api.native.call('system.toast', { text: 'Настройки To Vault сохранены' });
      };
    }
  });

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

  function createSpinnerModal(titleText, totalCount, onCancel) {
    const loadBackdrop = document.createElement('div');
    loadBackdrop.className = 'modal-backdrop';
    loadBackdrop.innerHTML = `
      <div class="modal-card" style="max-width:300px;align-items:center;padding:20px;gap:12px;text-align:center">
        <div class="tv-spinner"></div>
        <div id="tv-spin-title" style="font-size:14px;font-weight:600">${esc(titleText)}</div>
        <div id="tv-spin-counter" style="font-size:13px;color:var(--muted);font-variant-numeric:tabular-nums">0 / ${totalCount}</div>
        ${onCancel ? '<button class="btn sm" id="tv-spin-cancel">Отмена</button>' : ''}
      </div>
    `;
    document.body.appendChild(loadBackdrop);
    if (onCancel) {
      loadBackdrop.querySelector('#tv-spin-cancel').onclick = onCancel;
    }
    return {
      setCounter: (txt) => {
        const el = loadBackdrop.querySelector('#tv-spin-counter');
        if (el) el.textContent = txt;
      },
      close: () => loadBackdrop.remove()
    };
  }

  async function loadVaultTagsMap(baseRelDir, includeSubdirs) {
    const map = new Map();
    try {
      await openDb();
      let rows = [];
      if (includeSubdirs) {
        if (!baseRelDir) {
          const res = await api.native.call('db.query', {
            alias: DB_ALIAS,
            sql: 'SELECT name, path, tags FROM archivarius'
          });
          rows = res.rows || [];
        } else {
          const res = await api.native.call('db.query', {
            alias: DB_ALIAS,
            sql: `SELECT name, path, tags FROM archivarius WHERE path IN (?, ?, ?) OR path LIKE ? ESCAPE '\\' OR path LIKE ? ESCAPE '\\'`,
            params: [
              ...getPathCandidates(baseRelDir),
              `${escapeSqlLike(baseRelDir)}/%`,
              `/${escapeSqlLike(baseRelDir)}/%`
            ]
          });
          rows = res.rows || [];
        }
      } else {
        const cands = getPathCandidates(baseRelDir);
        const res = await api.native.call('db.query', {
          alias: DB_ALIAS,
          sql: `SELECT name, path, tags FROM archivarius WHERE path IN (${cands.map(() => '?').join(',')})`,
          params: cands
        });
        rows = res.rows || [];
      }
      for (const r of rows) {
        const cleanRel = String(r.path || '').replace(/^\/+|\/+$/g, '');
        const key = cleanRel ? `${cleanRel}/${r.name}` : r.name;
        map.set(key, String(r.tags || '').toLowerCase());
      }
    } catch (_) {}
    return map;
  }

  async function scanCompressCandidates({ mode, paths, baseDir, includeSubdirs }) {
    const cleanVault = cfg.vaultDir.replace(/\/+$/, '');
    const baseRelDir = getRelDirFromVault(baseDir);
    let rawFiles = [];

    if (mode === 'selection') {
      const rawMap = new Map(api.store.get().rawItems.map((i) => [i.path, i]));
      for (const p of paths) {
        const cached = rawMap.get(p);
        if (cached) {
          if (!cached.isDir) rawFiles.push(cached);
        } else {
          const st = await api.native.call('fs.stat', { path: p });
          if (st.exists && !st.isDir) {
            rawFiles.push({
              name: p.split('/').pop() || p,
              path: p,
              size: Number(st.size) || 0,
              mtime: Number(st.mtime) || Date.now()
            });
          }
        }
      }
    } else if (includeSubdirs) {
      const res = await api.native.call('fs.walk', {
        path: baseDir,
        includeHidden: false,
        includeDirs: false,
        maxDepth: 12,
        maxItems: 20000
      });
      rawFiles = (res.items || []).filter((i) => !i.isDir);
    } else {
      const st = api.store.get();
      if (st.currentPath === baseDir && Array.isArray(st.rawItems) && st.rawItems.length > 0) {
        rawFiles = st.rawItems.filter((i) => !i.isDir);
      } else {
        const res = await api.native.call('fs.listDir', { path: baseDir });
        rawFiles = (res.items || []).filter((i) => !i.isDir && i.name !== '.' && i.name !== '..');
      }
    }

    const tagsMap = await loadVaultTagsMap(baseRelDir, mode === 'folder' && includeSubdirs);
    const images = [];
    const videos = [];
    let skippedCount = 0;

    for (const f of rawFiles) {
      const { ext } = getStemAndExt(f.name);
      const relFile = f.path.startsWith(cleanVault + '/') ? f.path.slice(cleanVault.length + 1) : f.name;
      const tags = tagsMap.get(relFile) || '';
      const tagList = tags.split(/\s+/).filter(Boolean);

      if (AVIF_CONVERT_EXTS.has(ext)) {
        if (tagList.includes('avif_limit')) {
          skippedCount++;
        } else {
          images.push(f);
        }
      } else if (VIDEO_EXTS.has(ext)) {
        videos.push(f);
      } else {
        skippedCount++;
      }
    }

    const imgBytes = images.reduce((s, x) => s + (Number(x.size) || 0), 0);
    const vidBytes = videos.reduce((s, x) => s + (Number(x.size) || 0), 0);

    return { images, videos, skippedCount, imgBytes, vidBytes };
  }

  function buildInPlaceVideoPayload({ videos, baseRel, moveOrigToTrash, trashDirDisplay }) {
    const presetSpec = VIDEO_PRESETS[cfg.videoPreset] || VIDEO_PRESETS.normal;
    const tasks = videos.map((f, idx) => {
      const targetDir = f.path.slice(0, f.path.lastIndexOf('/'));
      const relPath = getRelDirFromVault(targetDir);
      const { stem, ext } = getStemAndExt(f.name);
      return {
        idx,
        inPlace: true,
        moveOrigToTrash,
        srcPath: f.path,
        origName: f.name,
        targetDir,
        relPath,
        stem,
        ext,
        origSize: Number(f.size) || 0,
        mtimeMs: Number(f.mtime) || Date.now()
      };
    });
    const tsvLines = tasks.map((t) => [
      t.idx,
      sanitizeTsvField(t.srcPath),
      presetSpec.preset,
      presetSpec.crf,
      presetSpec.lp,
      '0.90',
      cfg.videoAudioCodec
    ].join('\t'));
    return {
      inPlace: true,
      dbPath: cfg.dbPath,
      vaultDir: cfg.vaultDir,
      vaultTrashDir: cfg.vaultTrashDir,
      baseRelPath: baseRel,
      trashDirDisplay,
      tasks,
      tsvText: tsvLines.join('\n') + '\n'
    };
  }

  async function startNativePhotoJob({
    tasks,
    inPlace,
    useAvif,
    moveOrigToTrash,
    baseDir,
    baseRelPath,
    trashDirDisplay,
    skippedUser = 0,
    followUpVideosPayload = null
  }) {
    await ensureNotifyPermission();
    const jobId = `pjob_${Date.now()}`;
    const jobDir = `${PHOTO_JOBS_DIR}/${jobId}`;
    await api.native.call('fs.mkdir', { path: jobDir });
    const manifest = {
      jobId,
      inPlace,
      useAvif,
      quality: cfg.avifQuality,
      maxRatio: 0.90,
      dbPath: cfg.dbPath,
      vaultDir: cfg.vaultDir,
      vaultTrashDir: cfg.vaultTrashDir,
      moveOrigToTrash,
      baseDir,
      baseRelPath,
      trashDirDisplay,
      skippedUser,
      tasks
    };
    if (followUpVideosPayload) {
      manifest.followUpVideos = followUpVideosPayload;
    }
    await api.native.call('fs.writeText', {
      path: `${jobDir}/manifest.json`,
      text: JSON.stringify(manifest)
    });
    await api.native.call('vault.startCompressService');
  }

  async function startNativeVideoJob(payload) {
    await ensureNotifyPermission();
    await ensureTermuxReady();
    const jobId = `job_${Date.now()}`;
    const jobDir = `${VIDEO_JOBS_DIR}/${jobId}`;
    await api.native.call('fs.mkdir', { path: jobDir });
    await api.native.call('fs.writeText', {
      path: `${jobDir}/manifest.json`,
      text: JSON.stringify({
        jobId,
        createdAt: Date.now(),
        inPlace: payload.inPlace,
        dbPath: cfg.dbPath,
        vaultDir: cfg.vaultDir,
        vaultTrashDir: cfg.vaultTrashDir,
        baseRelPath: payload.baseRelPath,
        trashDirDisplay: payload.trashDirDisplay,
        tasks: payload.tasks
      })
    });
    await api.native.call('fs.writeText', {
      path: `${jobDir}/tasks.tsv`,
      text: payload.tsvText
    });
    await api.native.call('vault.startCompressService');
    await syncServiceState();
  }

  async function openVaultCompressModal({ mode, paths = [], baseDir }) {
    closeCompressModalFn?.();
    if (!isInsideVault(baseDir)) {
      api.native.call('system.toast', { text: 'Доступно только внутри папки Vault' });
      return;
    }

    const baseRel = getRelDirFromVault(baseDir);

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const card = document.createElement('div');
    card.className = 'modal-card';

    const presetInfo = VIDEO_PRESETS[cfg.videoPreset] || VIDEO_PRESETS.normal;
    card.innerHTML = `
      <div class="modal-header">
        <span>to AVIF · ${mode === 'selection' ? `Выбрано (${paths.length})` : 'Текущая папка'}</span>
        <button class="btn sm" id="tvc-close">✕</button>
      </div>
      <div class="modal-body">
        <div style="font-size:12px;color:var(--muted);word-break:break-all">Папка: <b style="color:var(--text)">${esc(baseRel || '/')}</b></div>
        <div class="logs-box" id="tvc-summary" style="max-height:130px;font-family:inherit;font-size:13px">Анализ файлов...</div>
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer">
          <input type="checkbox" id="tvc-do-img" checked>
          <span>Сжимать фото в AVIF (качество ${cfg.avifQuality})</span>
        </label>
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer">
          <input type="checkbox" id="tvc-do-vid" checked>
          <span>Сжимать видео в AV1 (${esc(presetInfo.label)})</span>
        </label>
        ${mode === 'folder' ? `
          <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer">
            <input type="checkbox" id="tvc-subdirs">
            <span>Включая подпапки</span>
          </label>
        ` : ''}
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer">
          <input type="checkbox" id="tvc-trash" ${cfg.trashOriginalsOnCompress ? 'checked' : ''}>
          <span>оригиналы в корзину</span>
        </label>
        <div id="tvc-warn" style="font-size:12px;color:#fbbf24;display:none"></div>
        <div class="controls-group" style="justify-content:flex-end;margin-top:6px;gap:8px">
          <button class="btn" id="tvc-cancel">Отмена</button>
          <button class="btn primary" id="tvc-start" disabled>Начать</button>
        </div>
      </div>
    `;
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    const summaryEl = card.querySelector('#tvc-summary');
    const doImgCb = card.querySelector('#tvc-do-img');
    const doVidCb = card.querySelector('#tvc-do-vid');
    const subdirsCb = card.querySelector('#tvc-subdirs');
    const trashCb = card.querySelector('#tvc-trash');
    const warnEl = card.querySelector('#tvc-warn');
    const startBtn = card.querySelector('#tvc-start');

    let scanData = null;

    const close = () => {
      backdrop.remove();
      closeCompressModalFn = null;
      flushSummaries();
    };
    closeCompressModalFn = close;
    card.querySelector('#tvc-close').onclick = close;
    card.querySelector('#tvc-cancel').onclick = close;
    backdrop.onclick = (e) => { if (e.target === backdrop) close(); };

    function syncStartState() {
      if (!scanData) {
        startBtn.disabled = true;
        return;
      }
      const imgCount = doImgCb.checked ? scanData.images.length : 0;
      const vidCount = doVidCb.checked ? scanData.videos.length : 0;
      const needTrashErr = trashCb.checked && !cfg.vaultTrashDir;
      if (needTrashErr) {
        warnEl.style.display = 'block';
        warnEl.textContent = 'Укажите папку корзины (vaultTrashDir) в Настройках → To Vault.';
      } else {
        warnEl.style.display = 'none';
      }
      startBtn.disabled = (imgCount + vidCount === 0) || needTrashErr;
      startBtn.textContent = (imgCount + vidCount > 0) ? `Начать (${imgCount + vidCount})` : 'Нет файлов';
    }

    async function refreshScan() {
      startBtn.disabled = true;
      summaryEl.textContent = 'Анализ файлов...';
      try {
        scanData = await scanCompressCandidates({
          mode,
          paths,
          baseDir,
          includeSubdirs: Boolean(subdirsCb?.checked)
        });
        summaryEl.innerHTML = [
          `Фото к сжатию: <b>${scanData.images.length}</b> (${api.format.formatSize(scanData.imgBytes)})`,
          `Видео к сжатию: <b>${scanData.videos.length}</b> (${api.format.formatSize(scanData.vidBytes)})`,
          `Пропущено (AVIF / лимит / прочие): <b>${scanData.skippedCount}</b>`
        ].join('\n');
        doImgCb.disabled = scanData.images.length === 0;
        if (scanData.images.length === 0) doImgCb.checked = false;
        else if (!doImgCb.disabled && !doImgCb.dataset.touched) doImgCb.checked = true;

        doVidCb.disabled = scanData.videos.length === 0;
        if (scanData.videos.length === 0) doVidCb.checked = false;
        else if (!doVidCb.disabled && !doVidCb.dataset.touched) doVidCb.checked = true;

        syncStartState();
      } catch (err) {
        summaryEl.textContent = 'Ошибка анализа: ' + err.message;
      }
    }

    doImgCb.onchange = () => { doImgCb.dataset.touched = '1'; syncStartState(); };
    doVidCb.onchange = () => { doVidCb.dataset.touched = '1'; syncStartState(); };
    trashCb.onchange = async () => {
      cfg = { ...cfg, trashOriginalsOnCompress: trashCb.checked };
      await api.settings.savePluginConfig('to_vault', cfg);
      syncStartState();
    };
    if (subdirsCb) subdirsCb.onchange = refreshScan;

    await refreshScan();

    startBtn.onclick = async () => {
      if (!scanData) return;
      const imagesToRun = doImgCb.checked ? scanData.images : [];
      const videosToRun = doVidCb.checked ? scanData.videos : [];
      const moveOrigToTrash = trashCb.checked;

      if (videosToRun.length > 0) {
        try {
          await ensureTermuxReady();
        } catch (err) {
          api.native.call('system.toast', { text: err.message });
          return;
        }
      }

      close();
      if (mode === 'selection') api.browser.clearSelection();

      const cleanTrash = cfg.vaultTrashDir.replace(/\/+$/, '');
      const trashDirDisplay = baseRel ? `${cleanTrash}/${baseRel}` : cleanTrash;

      try {
        const videoPayload = videosToRun.length > 0
          ? buildInPlaceVideoPayload({ videos: videosToRun, baseRel, moveOrigToTrash, trashDirDisplay })
          : null;

        if (imagesToRun.length > 0) {
          const photoTasks = imagesToRun.map((f) => {
            const { stem, ext } = getStemAndExt(f.name);
            return {
              srcPath: f.path,
              origName: f.name,
              stem,
              ext,
              origSize: Number(f.size) || 0,
              mtimeMs: Number(f.mtime) || Date.now()
            };
          });
          await startNativePhotoJob({
            tasks: photoTasks,
            inPlace: true,
            useAvif: true,
            moveOrigToTrash,
            baseDir,
            baseRelPath: baseRel,
            trashDirDisplay,
            followUpVideosPayload: videoPayload
          });
          api.native.call('system.toast', { text: `Запущено в фоне: фото ${imagesToRun.length}${videosToRun.length ? `, видео ${videosToRun.length}` : ''} (прогресс в шторке)` });
        } else if (videoPayload) {
          await startNativeVideoJob(videoPayload);
          api.native.call('system.toast', { text: `Видео в очереди AV1: ${videosToRun.length}` });
        }
      } catch (err) {
        api.native.call('system.toast', { text: 'Ошибка запуска: ' + err.message });
      }
    };
  }

  async function openVaultForm(paths, opts = {}) {
    activeFormHooks = opts || null;
    formSubmitted = false;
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
      activeFormHooks?.onCancel?.();
      activeFormHooks = null;
      return;
    }

    const rawItemsMap = new Map(api.store.get().rawItems.map((i) => [i.path, i]));
    const entries = [];

    let canceled = false;
    const spinner = createSpinnerModal('Подготовка файлов...', paths.length, () => {
      canceled = true;
      spinner.close();
      cancelLoadFn = null;
    });
    cancelLoadFn = () => {
      canceled = true;
      spinner.close();
      cancelLoadFn = null;
    };

    try {
      for (let idx = 0; idx < paths.length; idx++) {
        if (canceled) return;
        const p = paths[idx];
        spinner.setCounter(`${idx + 1} / ${paths.length}`);

        const st = rawItemsMap.get(p) || await api.native.call('fs.stat', { path: p });
        const origName = p.split('/').pop() || p;
        const { stem: origStem, ext } = getStemAndExt(origName);
        const normStem = normalizeStem(origStem);

        let exifInfo = null;
        if (EXIF_EXTS.has(ext)) {
          try { exifInfo = await api.native.call('media.getExif', { path: p }); } catch (_) {}
        } else if (VIDEO_EXTS.has(ext)) {
          try { exifInfo = await api.native.call('media.getVideoMeta', { path: p }); } catch (_) {}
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

        const dupRes = await api.native.call('db.query', {
          alias: DB_ALIAS,
          sql: `SELECT id, name, path, size FROM archivarius
                WHERE name = ? OR name LIKE ? ESCAPE '\\' OR name = ? OR name LIKE ? ESCAPE '\\'`,
          params: [origStem, `${escapeSqlLike(origStem)}.%`, normStem, `${escapeSqlLike(normStem)}.%`]
        });

        const origLower = origStem.toLowerCase();
        const normLower = normStem.toLowerCase();
        const stemMatches = (dupRes.rows || []).filter((r) => {
          const rStem = getStemAndExt(r.name).stem.toLowerCase();
          return rStem === origLower || rStem === normLower;
        });

        entries.push({
          srcPath: p,
          origName,
          ext,
          editStem: normStem,
          size: st.size,
          mtimeMs: st.mtime || Date.now(),
          createdStr,
          changedStr,
          gpsTag,
          indivTags: '',
          skipSelected: false,
          stemMatches
        });
      }
    } finally {
      spinner.close();
      cancelLoadFn = null;
    }

    if (canceled) {
      activeFormHooks?.onCancel?.();
      activeFormHooks = null;
      return;
    }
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

    const footer = document.createElement('div');
    footer.className = 'tv-footer';
    const submitBtn = document.createElement('button');
    submitBtn.className = 'btn primary btn-save-center';
    submitBtn.style.marginTop = '0';
    footer.appendChild(submitBtn);

    function updateSubmitBtn() {
      const activeCount = entries.filter((e) => !e.skipSelected).length;
      submitBtn.disabled = activeCount === 0;
      submitBtn.textContent = activeCount > 0 ? `Перенести в Vault (${activeCount})` : 'Нет выбранных файлов';
    }

    const dupItems = entries.filter((e) => e.stemMatches.length > 0);
    const rowEls = new Map();

    if (dupItems.length > 0) {
      const dupsBox = document.createElement('div');
      dupsBox.className = 'tv-dups';
      dupsBox.innerHTML = `<div class="tv-block-title" style="color:#fbbf24">Возможные дубли по имени в БД</div>`;

      dupItems.forEach((e) => {
        const box = document.createElement('div');
        box.className = 'tv-dup-item';

        const linksHtml = e.stemMatches.map((r, i) => {
          const dbRel = (r.path || '') + r.name;
          return `<span class="tv-link" data-db-idx="${i}">В архиве: ${esc(dbRel)} (${api.format.formatSize(r.size)})</span>`;
        }).join('<br>');

        box.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
            <span>⚠️ <b>${esc(e.origName)}</b> (${api.format.formatSize(e.size)})</span>
            <label style="display:flex;align-items:center;gap:4px;font-size:12px;white-space:nowrap">
              <input type="checkbox" class="tv-dup-skip"> Пропустить
            </label>
          </div>
          <div><span class="tv-link" data-open="src">Открыть исходник</span></div>
          <div>${linksHtml}</div>
        `;

        box.querySelector('[data-open="src"]').onclick = () => {
          const firstDb = joinArchivePath(cfg.vaultDir, e.stemMatches[0].path, e.stemMatches[0].name);
          openComparePair(e.srcPath, firstDb);
        };
        box.querySelectorAll('[data-db-idx]').forEach((el) => {
          const r = e.stemMatches[Number(el.dataset.dbIdx)];
          const dbFull = joinArchivePath(cfg.vaultDir, r.path, r.name);
          el.onclick = () => openComparePair(dbFull, e.srcPath);
        });

        box.querySelector('.tv-dup-skip').onchange = (ev) => {
          e.skipSelected = ev.target.checked;
          rowEls.get(e)?.classList.toggle('skipped', e.skipSelected);
          updateSubmitBtn();
        };

        dupsBox.appendChild(box);
      });

      body.appendChild(dupsBox);
    }

    const dirBlock = document.createElement('div');
    dirBlock.className = 'tv-block';
    dirBlock.innerHTML = `<div class="tv-block-title">Целевая папка (${esc(cfg.vaultDir)})</div>`;

    const autoTagsHint = document.createElement('div');
    autoTagsHint.className = 'tv-auto-tags';

    function updateAutoTagsHint(relPath) {
      const tags = buildFolderTags(relPath);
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
    tagsBlock.innerHTML = `<div class="tv-block-title">Общие теги и сжатие</div>`;

    const commonTagsInput = document.createElement('input');
    commonTagsInput.className = 'input';
    commonTagsInput.placeholder = 'Теги через пробел...';

    const avifToggleRow = document.createElement('label');
    avifToggleRow.style.cssText = 'display:flex;align-items:center;gap:8px;font-size:13px;margin-top:2px;cursor:pointer';
    const avifCb = document.createElement('input');
    avifCb.type = 'checkbox';
    avifCb.checked = Boolean(cfg.compressAvif);
    avifCb.onchange = async () => {
      cfg = { ...cfg, compressAvif: avifCb.checked };
      await api.settings.savePluginConfig('to_vault', cfg);
      updateExtBadges();
    };
    const avifLbl = document.createElement('span');
    avifLbl.textContent = `Сжимать фото в AVIF (качество ${cfg.avifQuality})`;
    avifToggleRow.append(avifCb, avifLbl);

    const videoToggleRow = document.createElement('label');
    videoToggleRow.style.cssText = 'display:flex;align-items:center;gap:8px;font-size:13px;margin-top:2px;cursor:pointer';
    const videoCb = document.createElement('input');
    videoCb.type = 'checkbox';
    videoCb.checked = Boolean(cfg.compressVideo);
    videoCb.onchange = async () => {
      cfg = { ...cfg, compressVideo: videoCb.checked };
      await api.settings.savePluginConfig('to_vault', cfg);
      updateExtBadges();
    };
    const presetInfo = VIDEO_PRESETS[cfg.videoPreset] || VIDEO_PRESETS.normal;
    const videoLbl = document.createElement('span');
    videoLbl.textContent = `Сжимать видео в AV1 в фоне (${presetInfo.label})`;
    videoToggleRow.append(videoCb, videoLbl);

    tagsBlock.append(commonTagsInput, autoTagsHint, avifToggleRow, videoToggleRow);
    body.appendChild(tagsBlock);

    const filesBlock = document.createElement('div');
    filesBlock.className = 'tv-block';
    filesBlock.innerHTML = `<div class="tv-block-title">Файлы</div>`;

    const extBadges = [];
    function updateExtBadges() {
      const useAvif = avifCb.checked;
      const useVideoAv1 = videoCb.checked;
      extBadges.forEach(({ entry, badge }) => {
        if (!badge) return;
        let targetExt = entry.ext;
        if (useAvif && AVIF_CONVERT_EXTS.has(entry.ext)) targetExt = 'avif';
        else if (useVideoAv1 && VIDEO_EXTS.has(entry.ext)) targetExt = 'mp4';
        badge.textContent = `.${targetExt}`;
      });
    }

    entries.forEach((entry) => {
      const row = document.createElement('div');
      row.className = 'tv-file-row';
      rowEls.set(entry, row);

      const nameWrap = document.createElement('div');
      nameWrap.className = 'tv-name-wrap';

      const nameInput = document.createElement('input');
      nameInput.className = 'input';
      nameInput.value = entry.editStem;
      nameInput.oninput = (ev) => { entry.editStem = ev.target.value; };
      nameWrap.appendChild(nameInput);

      let extBadge = null;
      if (entry.ext) {
        extBadge = document.createElement('span');
        extBadge.className = 'tv-ext-badge';
        nameWrap.appendChild(extBadge);
      }
      extBadges.push({ entry, badge: extBadge });

      const srcInfo = activeFormHooks?.sourceInfoMap?.get(entry.srcPath);
      const srcBadge = srcInfo
        ? (srcInfo.isOriginal
            ? ' · <span style="color:#3fb950">Оригинал</span>'
            : ' · <span style="color:#fbbf24">Копия (буфер)</span>')
        : '';
      const meta = document.createElement('div');
      meta.className = 'tv-file-meta';
      meta.innerHTML = `
        <span>${api.format.formatSize(entry.size)} · ${entry.createdStr}${srcBadge}</span>
        <span>${entry.gpsTag || '+ инд. теги'}</span>
      `;

      const indivInput = document.createElement('input');
      indivInput.className = 'input';
      indivInput.placeholder = 'Индивидуальные теги через пробел...';
      indivInput.style.display = 'none';
      indivInput.oninput = (ev) => { entry.indivTags = ev.target.value; };

      meta.onclick = () => {
        const open = indivInput.style.display === 'none';
        indivInput.style.display = open ? 'block' : 'none';
        if (open) indivInput.focus();
      };

      row.append(nameWrap, meta, indivInput);
      filesBlock.appendChild(row);
    });
    updateExtBadges();
    updateSubmitBtn();
    body.appendChild(filesBlock);

    overlay.append(header, body, footer);
    document.body.appendChild(overlay);

    const close = () => {
      overlay.remove();
      closeOverlayFn = null;
      if (!formSubmitted) {
        const hooks = activeFormHooks;
        activeFormHooks = null;
        hooks?.onCancel?.();
      }
      flushSummaries();
    };
    closeOverlayFn = close;
    header.querySelector('#tv-close').onclick = close;

    submitBtn.onclick = async () => {
      const relPath = (treeWidget ? treeWidget.getPath() : fallbackInput.value).trim().replace(/^\/+|\/+$/g, '');
      const cleanVault = cfg.vaultDir.replace(/\/+$/, '');
      const targetDir = relPath ? `${cleanVault}/${relPath}` : cleanVault;

      const dirStat = await api.native.call('fs.stat', { path: targetDir });
      if (!dirStat.exists || !dirStat.isDir) {
        const okCreate = await api.ui.confirm({
          title: 'Новая папка',
          text: `Создать папку?\n${targetDir}`,
          okText: 'Создать',
          cancelText: 'Отмена'
        });
        if (!okCreate) return;
        await api.native.call('fs.mkdir', { path: targetDir });
        await api.dirTree?.addPathToCache(cleanVault, relPath);
      }

      submitBtn.disabled = true;
      const useAvif = avifCb.checked;
      const useVideoAv1 = videoCb.checked;

      try {
        const stats = await executeTransfer({
          entries,
          targetDir,
          relPath,
          commonTags: commonTagsInput.value,
          tableCols,
          useAvif,
          useVideoAv1
        });
        formSubmitted = true;
        const hooks = activeFormHooks;
        activeFormHooks = null;
        close();
        if (stats.showModalNow) {
          showSummaryModal(stats, () => hooks?.onSubmitted?.(entries, stats));
        } else {
          hooks?.onSubmitted?.(entries, stats);
        }
        api.browser.clearSelection();
        const curPath = api.store.get().currentPath;
        if (curPath && stats.showModalNow) await api.browser.loadDir(curPath);
      } catch (err) {
        api.native.call('system.toast', { text: 'Ошибка переноса: ' + err.message });
        updateSubmitBtn();
      }
    };
  }

  function buildTransferVideoPayload({ videoEntries, targetDir, relPath, commonTags }) {
    const presetSpec = VIDEO_PRESETS[cfg.videoPreset] || VIDEO_PRESETS.normal;
    const folderTags = buildFolderTags(relPath);
    const tasks = videoEntries.map((entry, idx) => ({
      idx,
      inPlace: false,
      srcPath: entry.srcPath,
      origName: entry.origName,
      targetDir,
      relPath,
      stem: (entry.editStem || '').trim() || getStemAndExt(entry.origName).stem,
      ext: entry.ext,
      origSize: entry.size,
      mtimeMs: entry.mtimeMs || Date.now(),
      createdStr: entry.createdStr,
      changedStr: entry.changedStr,
      commonTags,
      folderTags,
      indivTags: entry.indivTags || '',
      gpsTag: entry.gpsTag || ''
    }));
    const tsvLines = tasks.map((t) => [
      t.idx,
      sanitizeTsvField(t.srcPath),
      presetSpec.preset,
      presetSpec.crf,
      presetSpec.lp,
      '0.90',
      cfg.videoAudioCodec
    ].join('\t'));
    return {
      inPlace: false,
      baseRelPath: relPath,
      trashDirDisplay: '',
      tasks,
      tsvText: tsvLines.join('\n') + '\n'
    };
  }

  async function executeTransfer({ entries, targetDir, relPath, commonTags, tableCols, useAvif, useVideoAv1 }) {
    const activeEntries = entries.filter((e) => !e.skipSelected);
    const videoEntries = useVideoAv1 ? activeEntries.filter((e) => VIDEO_EXTS.has(e.ext)) : [];
    const syncEntries = useVideoAv1 ? activeEntries.filter((e) => !VIDEO_EXTS.has(e.ext)) : activeEntries;
    const skippedUser = entries.length - activeEntries.length;

    if (videoEntries.length > 0) {
      await ensureTermuxReady();
    }

    const hasAvifWork = useAvif && syncEntries.some((e) => AVIF_CONVERT_EXTS.has(e.ext));
    const folderTags = buildFolderTags(relPath);

    if (hasAvifWork) {
      const photoTasks = syncEntries.map((entry) => ({
        srcPath: entry.srcPath,
        origName: entry.origName,
        targetDir,
        relPath,
        stem: (entry.editStem || '').trim() || getStemAndExt(entry.origName).stem,
        ext: entry.ext,
        origSize: entry.size,
        mtimeMs: entry.mtimeMs || Date.now(),
        createdStr: entry.createdStr,
        changedStr: entry.changedStr,
        commonTags,
        folderTags,
        indivTags: entry.indivTags || '',
        gpsTag: entry.gpsTag || ''
      }));
      const followUpVideos = videoEntries.length > 0
        ? buildTransferVideoPayload({ videoEntries, targetDir, relPath, commonTags })
        : null;

      await startNativePhotoJob({
        tasks: photoTasks,
        inPlace: false,
        useAvif: true,
        moveOrigToTrash: false,
        baseDir: targetDir,
        baseRelPath: relPath,
        trashDirDisplay: '',
        skippedUser,
        followUpVideosPayload: followUpVideos
      });
      api.native.call('system.toast', { text: `Перенос в фоне запущен (прогресс в шторке)` });
      return { showModalNow: false };
    }

    let moved = 0;
    let skippedDisk = 0;
    const movedNames = [];
    const notes = [];
    const scanPaths = [];
    const addedStr = formatSqlDate(Date.now());

    if (syncEntries.length > 0) {
      const spinner = createSpinnerModal('Перенос файлов...', syncEntries.length, null);
      try {
        for (let i = 0; i < syncEntries.length; i++) {
          const entry = syncEntries[i];
          spinner.setCounter(`${i + 1} / ${syncEntries.length}`);
          const stem = (entry.editStem || '').trim() || getStemAndExt(entry.origName).stem;
          const origTarget = await resolveUniqueDest(targetDir, stem, entry.ext, entry.size);
          if (origTarget.skippedDisk) {
            skippedDisk++;
            notes.push(`Пропущен (есть на диске с тем же размером): ${origTarget.fileName}`);
            continue;
          }
          if (origTarget.renamed) notes.push(`Переименован при конфликте: ${origTarget.fileName}`);

          await api.native.call('fs.move', { from: entry.srcPath, to: origTarget.destPath, overwrite: false });
          let tagsStr = prepareTags(`${commonTags} ${folderTags} ${entry.indivTags}`);
          if (entry.gpsTag) tagsStr = tagsStr ? `${tagsStr} ${entry.gpsTag}` : entry.gpsTag;

          await insertArchiveRow(tableCols, {
            finalName: origTarget.fileName,
            relPath,
            finalSize: entry.size,
            createdStr: entry.createdStr,
            changedStr: entry.changedStr,
            addedStr,
            tagsStr
          });

          scanPaths.push(origTarget.destPath, entry.srcPath);
          movedNames.push(origTarget.fileName);
          moved++;
        }
      } finally {
        spinner.close();
        if (scanPaths.length > 0) {
          await api.native.call('fs.mediaScan', { paths: scanPaths });
        }
      }
    }

    if (videoEntries.length > 0) {
      const vPayload = buildTransferVideoPayload({ videoEntries, targetDir, relPath, commonTags });
      await startNativeVideoJob(vPayload);
      notes.push(`В фоновую очередь сжатия видео (AV1) добавлено: ${videoEntries.length}`);
    }

    return {
      showModalNow: syncEntries.length > 0,
      moved,
      skippedUser,
      skippedDisk,
      avifCount: 0,
      codecLabel: 'AVIF',
      totalOrigBytes: 0,
      totalFinalBytes: 0,
      relPath,
      movedNames,
      notes
    };
  }

  function showSummaryModal({
    titleText,
    moved,
    skippedUser,
    skippedDisk,
    avifCount,
    codecLabel = 'AVIF',
    totalOrigBytes,
    totalFinalBytes,
    relPath,
    movedNames,
    trashDir = '',
    notes
  }, onAfterClose = null) {
    closeSummaryFn?.();
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const card = document.createElement('div');
    card.className = 'modal-card';

    let savingsHtml = '';
    if (avifCount > 0 && totalOrigBytes > 0) {
      const pct = Math.round((totalFinalBytes / totalOrigBytes) * 100);
      savingsHtml = `<div>Сжато ${esc(codecLabel)} (${avifCount}): <b>${api.format.formatSize(totalOrigBytes)} &gt; ${api.format.formatSize(totalFinalBytes)} / ${pct}%</b></div>`;
    }

    const trashHtml = trashDir
      ? `<div style="font-size:12px;color:var(--muted);word-break:break-all">оригиналы в корзине (${esc(trashDir)})</div>`
      : '';

    const skippedHtml = [
      skippedUser > 0 ? `<div>Пропущено вручную: <b>${skippedUser}</b></div>` : '',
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
        <span>${esc(titleText || `Перенос ${moved} ${pluralFiles(moved)}`)}</span>
        <button class="btn sm" id="tvs-close">✕</button>
      </div>
      <div class="modal-body">
        <div>Папка: <b>${esc(relPath || '/')}</b></div>
        ${savingsHtml}
        ${trashHtml}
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
      flushSummaries();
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

  api.slots.register('browser:bulk-actions', ({ paths }) => {
    const curPath = api.store.get().currentPath;
    if (!paths || paths.length === 0 || !isInsideVault(curPath)) return null;
    const btn = document.createElement('button');
    btn.className = 'btn sm';
    btn.innerHTML = `${COMPRESS_SVG()} <span>to AVIF</span>`;
    btn.onclick = () => openVaultCompressModal({ mode: 'selection', paths, baseDir: curPath });
    return btn;
  }, 90);

  api.slots.register('browser:folder-info-actions', ({ path, close }) => {
    if (!path || !isInsideVault(path)) return null;
    const btn = document.createElement('button');
    btn.className = 'btn sm';
    btn.innerHTML = `${COMPRESS_SVG()} <span>to AVIF</span>`;
    btn.onclick = () => {
      close?.();
      openVaultCompressModal({ mode: 'folder', baseDir: path });
    };
    return btn;
  }, 10);

  api.slots.register('browser:bulk-row1', ({ paths }) => {
    const curPath = api.store.get().currentPath;
    if (!isInsideVault(curPath)) return null;
    const btn = document.createElement('button');
    btn.className = 'btn sm icon-btn';
    btn.title = 'Удалить в корзину';
    btn.innerHTML = TRASH_SVG();
    btn.onclick = async () => {
      const res = await moveToVaultTrash(paths);
      if (res && res.movedCount > 0) {
        api.browser.clearSelection();
        await api.browser.loadDir(curPath);
      }
    };
    return btn;
  }, 20);

  api.slots.register('viewer:overlay-top', ({ file, viewer }) => {
    if (!file || !isInsideVault(file.path)) return null;
    const btn = document.createElement('button');
    btn.className = 'btn sm icon-btn';
    btn.title = 'Удалить в корзину';
    btn.innerHTML = TRASH_SVG();
    btn.onclick = async () => {
      const res = await moveToVaultTrash([file.path]);
      if (res && res.movedCount > 0) {
        viewer.removeCurrent?.();
        const curPath = api.store.get().currentPath;
        if (curPath) api.browser.loadDir(curPath);
      }
    };
    return btn;
  }, 3);

  api.events.on('screen:changed', ({ to }) => {
    if (to !== 'browser') {
      cancelLoadFn?.();
      closeCompressModalFn?.();
      closeSummaryFn?.();
      closeOverlayFn?.();
    }
  });

  api.events.on('system:back', (ctx) => {
    if (!ctx.handled && cancelLoadFn) {
      cancelLoadFn();
      ctx.handled = true;
      return;
    }
    if (!ctx.handled && closeCompressModalFn) {
      closeCompressModalFn();
      ctx.handled = true;
      return;
    }
    if (!ctx.handled && closeSummaryFn) {
      closeSummaryFn();
      ctx.handled = true;
      return;
    }
    if (!ctx.handled && closeOverlayFn) {
      closeOverlayFn();
      ctx.handled = true;
    }
  }, 70);

  window.addEventListener('vault:state', (ev) => {
    const st = ev.detail || {};
    if (st.videoActive && st.videoInfo) {
      renderVideoBgBar(st.videoInfo);
    } else {
      removeBgBar();
    }
    if (st.running) scheduleBgPoll(2000);
  });

  window.addEventListener('vault:dir-touched', async (ev) => {
    const dirs = ev.detail?.dirs || [];
    const st = api.store.get();
    if (st.currentPath && dirs.includes(st.currentPath) && (!st.selection || st.selection.size === 0)) {
      await api.browser.loadDir(st.currentPath);
    }
  });

  window.addEventListener('vault:job-finished', () => {
    consumePendingSummaries();
  });

  window.addEventListener('app:resume', () => {
    syncServiceState();
    consumePendingSummaries();
  });

  await syncServiceState();
  await consumePendingSummaries();
}

function esc(v) {
  return String(v || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}
