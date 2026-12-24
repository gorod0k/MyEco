export const order = 8;

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'svg', 'avif', 'bmp', 'heic', 'heif']);
const EXIF_EXTS = new Set(['jpg', 'jpeg', 'heic', 'heif', 'webp', 'png']);
const AVIF_CONVERT_EXTS = new Set(['jpg', 'jpeg', 'heic', 'heif', 'bmp', 'png', 'webp']);
const VIDEO_EXTS = new Set(['mp4', 'mov', 'mkv', 'm4v', 'avi', '3gp', 'webm', 'mts', 'm2ts', 'ts', 'flv', 'wmv']);
const DB_ALIAS = 'archivarius';

const VIDEO_JOBS_DIR = '/sdcard/MyEco/tmp/video_jobs';
const TERMUX_PKG = 'com.termux';
const TERMUX_SERVICE = 'com.termux.app.RunCommandService';
const TERMUX_BASH = '/data/data/com.termux/files/usr/bin/bash';
const TERMUX_HOME = '/data/data/com.termux/files/home';
const TERMUX_WORKER_SCRIPT = `${TERMUX_HOME}/.myeco/vault_video_worker.sh`;
const TERMUX_PERM = 'com.termux.permission.RUN_COMMAND';
const VIDEO_NOTIFY_ID = 48102;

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
  videoAudioCodec: 'libopus'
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

  let closeOverlayFn = null;
  let closeSummaryFn = null;
  let cancelLoadFn = null;

  let pollTimer = null;
  let pollingBusy = false;
  let bgBarEl = null;
  const pendingVideoSummaries = [];

  function flushVideoSummaries() {
    if (pendingVideoSummaries.length === 0) return;
    if (document.querySelector('.tv-overlay, .crop-overlay, .modal-backdrop')) return;
    const stats = pendingVideoSummaries.shift();
    if (stats) showSummaryModal(stats);
  }

  function isInsideVault(p) {
    if (!p || !cfg.vaultDir) return false;
    const cleanV = cfg.vaultDir.replace(/\/+$/, '');
    const cleanP = String(p).replace(/\/+$/, '');
    return cleanP === cleanV || cleanP.startsWith(cleanV + '/');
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
        : (ext ? `${stem}_${idx}.${ext}` : `${stem}_${idx}`);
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

  async function moveToVaultTrash(paths) {
    const vaultPaths = (paths || []).filter((p) => isInsideVault(p));
    if (vaultPaths.length === 0) return null;

    if (!cfg.vaultTrashDir) {
      api.native.call('system.toast', { text: 'Укажите папку корзины в Настройках → To Vault' });
      return null;
    }

    const previewNames = vaultPaths.slice(0, 5).map((p) => p.split('/').pop()).join('\n')
      + (vaultPaths.length > 5 ? `\n... и ещё ${vaultPaths.length - 5}` : '');
    const ok = await api.ui.confirm({
      title: `Удалить ${vaultPaths.length} ${pluralFiles(vaultPaths.length)} в корзину?`,
      text: previewNames,
      okText: 'В корзину',
      danger: true
    });
    if (!ok) return null;

    let tableCols = null;
    try {
      tableCols = await openDb();
    } catch (err) {
      api.native.call('system.toast', { text: 'БД: ' + err.message });
      return null;
    }

    const cleanVault = cfg.vaultDir.replace(/\/+$/, '');
    const cleanTrash = cfg.vaultTrashDir.replace(/\/+$/, '');
    const updStr = formatSqlDate(Date.now());
    const scanPaths = [];
    const movedPaths = [];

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
        if (!curTags.some((t) => t.toLowerCase() === 'del')) curTags.push('del');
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
    api.native.call('system.toast', { text: `В корзину перемещено: ${movedPaths.length}` });
    return { movedCount: movedPaths.length, movedPaths };
  }

  function removeBgBar() {
    bgBarEl?.remove();
    bgBarEl = null;
  }

  function renderBgBar({ title, sub, activeJobDir, isCanceling }) {
    if (!bgBarEl) {
      bgBarEl = document.createElement('div');
      bgBarEl.className = 'tv-bg-bar';
      document.body.appendChild(bgBarEl);
    }
    bgBarEl.innerHTML = `
      <div class="tv-bg-info">
        <div class="tv-bg-title">${esc(title)}</div>
        <div class="tv-bg-sub">${esc(sub)}</div>
      </div>
      <button class="btn sm danger" id="tv-bg-cancel">${isCanceling ? 'Остановка...' : 'Отмена'}</button>
    `;
    const cancelBtn = bgBarEl.querySelector('#tv-bg-cancel');
    cancelBtn.onclick = async () => {
      if (!activeJobDir) return;
      const flagPath = `${activeJobDir}/cancel.flag`;
      const ex = await api.native.call('fs.exists', { path: flagPath });
      if (ex.exists) {
        const force = await api.ui.confirm({
          title: 'Задача не отвечает',
          text: 'Отмена уже запрошена. Убрать зависшую задачу из очереди? (Уже готовые файлы сохранятся в Vault.)',
          okText: 'Убрать',
          danger: true
        });
        if (force) {
          await api.native.call('fs.writeText', {
            path: `${activeJobDir}/job_finished.json`,
            text: JSON.stringify({ canceled: true, forced: true })
          });
          await processVideoJobs();
        }
        return;
      }
      cancelBtn.disabled = true;
      cancelBtn.textContent = 'Остановка...';
      await api.native.call('fs.writeText', { path: flagPath, text: String(Date.now()) });
      api.native.call('system.toast', { text: 'Останавливаю кодирование текущего видео...' });
    };
  }

  async function updateVideoNotification({ active, title, text }) {
    try {
      const perm = await api.native.call('notify.hasPermission');
      if (!perm.granted) return;
      await api.native.call('notify.show', {
        id: VIDEO_NOTIFY_ID,
        title,
        text,
        ongoing: Boolean(active),
        autoCancel: !active
      });
    } catch (_) {}
  }

  async function processVideoJobs() {
    if (pollingBusy) return;
    pollingBusy = true;

    try {
      const dirEx = await api.native.call('fs.exists', { path: VIDEO_JOBS_DIR });
      if (!dirEx.exists) {
        removeBgBar();
        return;
      }

      const rootList = await api.native.call('fs.listDir', { path: VIDEO_JOBS_DIR });
      const jobDirs = (rootList.items || [])
        .filter((i) => i.isDir && !i.name.startsWith('.'))
        .sort((a, b) => a.name.localeCompare(b.name));

      if (jobDirs.length === 0) {
        removeBgBar();
        return;
      }

      let tableCols = null;
      let totalRemainingTasks = 0;
      let activeDisplay = null;
      let touchedDirs = new Set();

      for (const jd of jobDirs) {
        const jobDir = jd.path;
        const manifestPath = `${jobDir}/manifest.json`;
        const manEx = await api.native.call('fs.exists', { path: manifestPath });
        if (!manEx.exists) continue;

        let manifest;
        try {
          const mRes = await api.native.call('fs.readText', { path: manifestPath });
          manifest = JSON.parse(mRes.text);
        } catch (_) {
          continue;
        }

        const tasks = manifest.tasks || [];
        const listRes = await api.native.call('fs.listDir', { path: jobDir });
        const fileNames = new Set((listRes.items || []).map((f) => f.name));

        const doneFiles = (listRes.items || [])
          .filter((f) => !f.isDir && /^done_\d+\.json$/.test(f.name))
          .sort((a, b) => a.name.localeCompare(b.name));

        for (const df of doneFiles) {
          let res;
          try {
            const txt = await api.native.call('fs.readText', { path: df.path });
            res = JSON.parse(txt.text);
          } catch (_) {
            continue;
          }

          const task = tasks[res.idx];
          if (!task) {
            await api.native.call('fs.delete', { path: df.path, recursive: false });
            continue;
          }

          if (!tableCols) tableCols = await openDb();
          const addedStr = formatSqlDate(Date.now());
          manifest.movedNames = manifest.movedNames || [];
          manifest.notes = manifest.notes || [];
          manifest.skippedDisk = manifest.skippedDisk || 0;
          manifest.totalOrigBytes = manifest.totalOrigBytes || 0;
          manifest.totalFinalBytes = manifest.totalFinalBytes || 0;

          let finalName = '';
          let finalPath = '';
          let finalSize = task.origSize;
          let extraTag = '';
          let skippedDisk = false;
          let movedOk = false;
          let renamedName = '';

          if (res.status === 'converted' && res.outPath) {
            const outSt = await api.native.call('fs.stat', { path: res.outPath });
            if (outSt.exists && outSt.size > 0) {
              const unique = await resolveUniqueDest(task.targetDir, task.stem, 'mp4', null);
              await api.native.call('fs.move', { from: res.outPath, to: unique.destPath, overwrite: false });
              finalName = unique.fileName;
              finalPath = unique.destPath;
              finalSize = outSt.size;
              if (unique.renamed) renamedName = unique.fileName;
              movedOk = true;
            }
          }

          if (!movedOk) {
            const srcSt = await api.native.call('fs.stat', { path: task.srcPath });
            if (srcSt.exists) {
              const unique = await resolveUniqueDest(task.targetDir, task.stem, task.ext, task.origSize);
              if (unique.skippedDisk) {
                skippedDisk = true;
                manifest.skippedDisk++;
                manifest.notes.push(`Пропущен (есть на диске с тем же размером): ${unique.fileName}`);
              } else {
                await api.native.call('fs.move', { from: task.srcPath, to: unique.destPath, overwrite: false });
                finalName = unique.fileName;
                finalPath = unique.destPath;
                finalSize = srcSt.size;
                if (unique.renamed) renamedName = unique.fileName;
                movedOk = true;
              }
            }
            if (res.status === 'error') extraTag = 'av1_err';
          }

          if (movedOk && !skippedDisk) {
            let tagsStr = prepareTags(`${task.commonTags} ${task.folderTags} ${task.indivTags} ${extraTag}`);
            if (task.gpsTag) {
              tagsStr = tagsStr ? `${tagsStr} ${task.gpsTag}` : task.gpsTag;
            }
            await insertArchiveRow(tableCols, {
              finalName,
              relPath: task.relPath,
              finalSize,
              createdStr: task.createdStr,
              changedStr: task.changedStr,
              addedStr,
              tagsStr
            });

            if (res.status === 'converted') {
              try {
                await api.native.call('fs.delete', { path: task.srcPath, recursive: false });
              } catch (_) {}
              manifest.convertedCount = (manifest.convertedCount || 0) + 1;
              manifest.totalOrigBytes += task.origSize;
              manifest.totalFinalBytes += finalSize;
              manifest.savedBytes = (manifest.savedBytes || 0) + Math.max(0, task.origSize - finalSize);
              if (renamedName) manifest.notes.push(`Переименован: ${renamedName}`);
            } else {
              if (res.status === 'skip_av1') {
                manifest.notes.push(`Уже в AV1 (перенесён оригинал): ${task.origName}`);
              } else if (res.status === 'skip_ratio') {
                manifest.notes.push(`AV1 > 90% (перенесён оригинал): ${task.origName}`);
              } else if (res.status === 'error') {
                manifest.notes.push(`${res.note || 'Ошибка кодирования'} (перенесён оригинал, тег av1_err): ${task.origName}`);
              }
              if (renamedName) manifest.notes.push(`Переименован при конфликте: ${renamedName}`);
            }

            await api.native.call('fs.mediaScan', { paths: [finalPath, task.srcPath] });
            const srcDir = task.srcPath.slice(0, task.srcPath.lastIndexOf('/'));
            touchedDirs.add(srcDir);
            touchedDirs.add(task.targetDir);
            manifest.processedCount = (manifest.processedCount || 0) + 1;
            manifest.movedNames.push(finalName);
          }

          manifest.finishedIndices = Array.from(new Set([...(manifest.finishedIndices || []), res.idx]));
          await api.native.call('fs.writeText', {
            path: manifestPath,
            text: JSON.stringify(manifest)
          });
          await api.native.call('fs.delete', { path: df.path, recursive: false });
        }

        const isJobFinished = fileNames.has('job_finished.json');
        if (isJobFinished) {
          let finInfo = {};
          try {
            const finTxt = await api.native.call('fs.readText', { path: `${jobDir}/job_finished.json` });
            finInfo = JSON.parse(finTxt.text);
          } catch (_) {}

          const doneTotal = manifest.processedCount || 0;
          const convTotal = manifest.convertedCount || 0;
          const savedStr = manifest.savedBytes > 0 ? `, экономия ${api.format.formatSize(manifest.savedBytes)}` : '';
          const msg = finInfo.canceled
            ? `Отменено: в Vault перенесено ${doneTotal} из ${tasks.length}`
            : `Видео в Vault готовы: ${doneTotal} (AV1: ${convTotal}${savedStr})`;

          const notes = [...(manifest.notes || [])];
          if (finInfo.canceled) {
            notes.push(`Очередь остановлена (перенесено ${doneTotal} из ${tasks.length})`);
          }

          pendingVideoSummaries.push({
            moved: doneTotal,
            skippedUser: 0,
            skippedDisk: manifest.skippedDisk || 0,
            avifCount: convTotal,
            codecLabel: 'AV1',
            totalOrigBytes: manifest.totalOrigBytes || 0,
            totalFinalBytes: manifest.totalFinalBytes || 0,
            relPath: tasks[0]?.relPath || '',
            movedNames: manifest.movedNames || [],
            notes
          });

          await updateVideoNotification({ active: false, title: 'To Vault: готово', text: msg });
          await api.native.call('fs.delete', { path: jobDir, recursive: true });
        } else {
          const left = tasks.length - (manifest.finishedIndices?.length || 0);
          totalRemainingTasks += Math.max(1, left);

          if (!activeDisplay) {
            let statusObj = null;
            if (fileNames.has('status.json')) {
              try {
                const stTxt = await api.native.call('fs.readText', { path: `${jobDir}/status.json` });
                statusObj = JSON.parse(stTxt.text);
              } catch (_) {}
            }
            const curIdx = statusObj?.index ? statusObj.index : ((manifest.finishedIndices?.length || 0) + 1);
            const curName = statusObj?.name || tasks[0]?.origName || 'видео';
            activeDisplay = {
              jobDir,
              curIdx,
              total: tasks.length,
              curName,
              isCanceling: fileNames.has('cancel.flag')
            };
          }
        }
      }

      if (touchedDirs.size > 0) {
        const st = api.store.get();
        if (st.currentPath && touchedDirs.has(st.currentPath) && (!st.selectedPaths || st.selectedPaths.length === 0)) {
          await api.browser.loadDir(st.currentPath);
        }
      }

      if (activeDisplay) {
        const title = `Видео в Vault (${activeDisplay.curIdx}/${activeDisplay.total}${totalRemainingTasks > activeDisplay.total ? ` · очередь ${totalRemainingTasks}` : ''})`;
        const sub = `${activeDisplay.curName} · кодирование AV1 в Termux`;
        renderBgBar({ title, sub, activeJobDir: activeDisplay.jobDir, isCanceling: activeDisplay.isCanceling });
        schedulePoll();
      } else {
        removeBgBar();
      }
      flushVideoSummaries();
    } catch (err) {
      console.warn('Video queue poll error:', err);
      schedulePoll(4000);
    } finally {
      pollingBusy = false;
    }
  }

  function schedulePoll(ms = 2000) {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = setTimeout(() => {
      pollTimer = null;
      processVideoJobs();
    }, ms);
  }

  async function ensureTermuxReady() {
    const inst = await api.native.call('intent.isInstalled', { packageName: TERMUX_PKG });
    if (!inst.installed) {
      throw new Error('Termux не установлен');
    }
    const perm = await api.native.call('intent.hasPermission', { permission: TERMUX_PERM });
    if (!perm.granted) {
      await api.native.call('intent.requestPermission', { permission: TERMUX_PERM, requestCode: 1003 });
      throw new Error('Выдайте разрешение на запуск команд Termux и повторите перенос');
    }
  }

  async function triggerTermuxWorker() {
    await api.native.call('intent.start', {
      mode: 'foregroundService',
      action: 'com.termux.RUN_COMMAND',
      packageName: TERMUX_PKG,
      component: {
        packageName: TERMUX_PKG,
        className: TERMUX_SERVICE
      },
      extras: {
        'com.termux.RUN_COMMAND_PATH': TERMUX_BASH,
        'com.termux.RUN_COMMAND_WORKDIR': TERMUX_HOME,
        'com.termux.RUN_COMMAND_BACKGROUND': true
      },
      stringArrayExtras: {
        'com.termux.RUN_COMMAND_ARGUMENTS': [TERMUX_WORKER_SCRIPT]
      }
    });
  }

  api.vault = {
    getConfig: () => ({ ...cfg }),
    isInsideVault,
    getPathCandidates,
    openDb,
    moveToVaultTrash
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

      const meta = document.createElement('div');
      meta.className = 'tv-file-meta';
      meta.innerHTML = `
        <span>${api.format.formatSize(entry.size)} · ${entry.createdStr}</span>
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
      flushVideoSummaries();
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
        close();
        if (stats.immediateCount > 0) {
          showSummaryModal(stats);
        } else if (stats.queuedVideos > 0) {
          api.native.call('system.toast', { text: `Видео отправлено в фоновую очередь: ${stats.queuedVideos}` });
        }
        api.browser.clearSelection();
        const curPath = api.store.get().currentPath;
        if (curPath && stats.immediateCount > 0) await api.browser.loadDir(curPath);
      } catch (err) {
        api.native.call('system.toast', { text: 'Ошибка переноса: ' + err.message });
        updateSubmitBtn();
      }
    };
  }

  async function enqueueVideoJob({ videoEntries, targetDir, relPath, commonTags }) {
    await ensureTermuxReady();

    const presetSpec = VIDEO_PRESETS[cfg.videoPreset] || VIDEO_PRESETS.normal;
    const jobId = `job_${Date.now()}`;
    const jobDir = `${VIDEO_JOBS_DIR}/${jobId}`;
    await api.native.call('fs.mkdir', { path: jobDir });

    const folderTags = relPath.replace(/\//g, ' ');
    const tasks = videoEntries.map((entry, idx) => ({
      idx,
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

    await api.native.call('fs.writeText', {
      path: `${jobDir}/manifest.json`,
      text: JSON.stringify({ jobId, createdAt: Date.now(), tasks })
    });
    await api.native.call('fs.writeText', {
      path: `${jobDir}/tasks.tsv`,
      text: tsvLines.join('\n') + '\n'
    });

    await triggerTermuxWorker();
    await updateVideoNotification({
      active: true,
      title: 'To Vault: сжатие видео AV1',
      text: `В очереди: ${tasks.length} ${pluralFiles(tasks.length)}`
    });
    await processVideoJobs();
    return tasks.length;
  }

  async function executeTransfer({ entries, targetDir, relPath, commonTags, tableCols, useAvif, useVideoAv1 }) {
    const activeEntries = entries.filter((e) => !e.skipSelected);
    const videoEntries = useVideoAv1 ? activeEntries.filter((e) => VIDEO_EXTS.has(e.ext)) : [];
    const syncEntries = useVideoAv1 ? activeEntries.filter((e) => !VIDEO_EXTS.has(e.ext)) : activeEntries;

    if (videoEntries.length > 0) {
      await ensureTermuxReady();
    }

    let moved = 0;
    let skippedUser = entries.length - activeEntries.length;
    let skippedDisk = 0;
    let avifCount = 0;
    let totalOrigBytes = 0;
    let totalFinalBytes = 0;
    const movedNames = [];
    const notes = [];
    const scanPaths = [];
    const folderTags = relPath.replace(/\//g, ' ');
    const addedStr = formatSqlDate(Date.now());

    if (syncEntries.length > 0) {
      const spinner = createSpinnerModal(
        useAvif ? 'Кодирование AVIF и перенос...' : 'Перенос файлов...',
        syncEntries.length,
        null
      );

      try {
        for (let i = 0; i < syncEntries.length; i++) {
          const entry = syncEntries[i];
          spinner.setCounter(`${i + 1} / ${syncEntries.length}`);

          const stem = (entry.editStem || '').trim() || getStemAndExt(entry.origName).stem;
          let finalName = '';
          let finalPath = '';
          let finalSize = entry.size;
          let extraAutoTag = '';
          let wasConverted = false;

          if (useAvif && AVIF_CONVERT_EXTS.has(entry.ext)) {
            const avifTarget = await resolveUniqueDest(targetDir, stem, 'avif', null);
            const conv = await api.native.call('media.convertToAvif', {
              srcPath: entry.srcPath,
              destPath: avifTarget.destPath,
              quality: cfg.avifQuality,
              maxRatio: 0.90
            });

            if (conv.converted) {
              wasConverted = true;
              avifCount++;
              finalName = avifTarget.fileName;
              finalPath = conv.destPath;
              finalSize = conv.avifSize;
              totalOrigBytes += entry.size;
              totalFinalBytes += finalSize;
              if (avifTarget.renamed) notes.push(`Переименован: ${finalName}`);
            } else {
              if (conv.reason === 'limit') {
                extraAutoTag = conv.tag || 'avif_limit';
                notes.push(`Лимит AVIF (перенесён оригинал, тег ${extraAutoTag}): ${entry.origName}`);
              } else if (conv.reason === 'ratio') {
                notes.push(`AVIF > 90% (перенесён оригинал): ${entry.origName}`);
              } else if (conv.reason === 'animated') {
                notes.push(`Анимация (перенесён оригинал): ${entry.origName}`);
              } else if (conv.error) {
                notes.push(`${conv.error} (перенесён оригинал): ${entry.origName}`);
              }
            }
          }

          if (!wasConverted) {
            const origTarget = await resolveUniqueDest(targetDir, stem, entry.ext, entry.size);
            if (origTarget.skippedDisk) {
              skippedDisk++;
              notes.push(`Пропущен (есть на диске с тем же размером): ${origTarget.fileName}`);
              continue;
            }
            if (origTarget.renamed) notes.push(`Переименован при конфликте: ${origTarget.fileName}`);

            await api.native.call('fs.move', { from: entry.srcPath, to: origTarget.destPath, overwrite: false });
            finalName = origTarget.fileName;
            finalPath = origTarget.destPath;
            finalSize = entry.size;
          }

          let tagsStr = prepareTags(`${commonTags} ${folderTags} ${entry.indivTags} ${extraAutoTag}`);
          if (entry.gpsTag) {
            tagsStr = tagsStr ? `${tagsStr} ${entry.gpsTag}` : entry.gpsTag;
          }

          await insertArchiveRow(tableCols, {
            finalName,
            relPath,
            finalSize,
            createdStr: entry.createdStr,
            changedStr: entry.changedStr,
            addedStr,
            tagsStr
          });

          if (wasConverted) {
            await api.native.call('fs.delete', { path: entry.srcPath, recursive: false });
          }

          scanPaths.push(finalPath, entry.srcPath);
          movedNames.push(finalName);
          moved++;
        }
      } finally {
        spinner.close();
        if (scanPaths.length > 0) {
          await api.native.call('fs.mediaScan', { paths: scanPaths });
        }
      }
    }

    let queuedVideos = 0;
    if (videoEntries.length > 0) {
      queuedVideos = await enqueueVideoJob({ videoEntries, targetDir, relPath, commonTags });
      notes.push(`В фоновую очередь сжатия видео (AV1) добавлено: ${queuedVideos}`);
    }

    return {
      immediateCount: syncEntries.length,
      queuedVideos,
      moved,
      skippedUser,
      skippedDisk,
      avifCount,
      totalOrigBytes,
      totalFinalBytes,
      relPath,
      movedNames,
      notes
    };
  }

  function showSummaryModal({ moved, skippedUser, skippedDisk, avifCount, codecLabel = 'AVIF', totalOrigBytes, totalFinalBytes, relPath, movedNames, notes }) {
    closeSummaryFn?.();
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const card = document.createElement('div');
    card.className = 'modal-card';

    let savingsHtml = '';
    if (avifCount > 0 && totalOrigBytes > 0) {
      const pct = Math.round((1 - totalFinalBytes / totalOrigBytes) * 100);
      savingsHtml = `<div>Сжато ${esc(codecLabel)} (${avifCount}): <b>${api.format.formatSize(totalOrigBytes)} → ${api.format.formatSize(totalFinalBytes)}</b> (${pct >= 0 ? '-' + pct : '+' + (-pct)}%)</div>`;
    }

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
        <span>Перенос ${moved} ${pluralFiles(moved)}</span>
        <button class="btn sm" id="tvs-close">✕</button>
      </div>
      <div class="modal-body">
        <div>Папка: <b>${esc(relPath || '/')}</b></div>
        ${savingsHtml}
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
      flushVideoSummaries();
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

  window.addEventListener('app:resume', () => {
    processVideoJobs();
  });

  processVideoJobs();
}

function esc(v) {
  return String(v || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}
