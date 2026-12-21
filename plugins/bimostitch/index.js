export const order = 25;

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif', 'bmp', 'gif', 'avif']);
const PENDING_KEY = 'myeco_bimostitch_pending';

const DEFAULTS = {
  panoDir: '/sdcard/PICTURES/Панорама',
  trashDir: '/sdcard/MyEco/pano_trash',
  packageName: '',
  autoProcess: false
};

function PANO_SVG() {
  return `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" style="display:block"><path d="M23 6c-3.5 1.5-7.2 2.2-11 2.2S4.5 7.5 1 6c-.6-.2-1 .2-1 .8v10.4c0 .6.4 1 1 .8 3.5-1.5 7.2-2.2 11-2.2s7.5.7 11 2.2c.6.2 1-.2 1-.8V6.8c0-.6-.4-1-1-.8zm-1 9.4c-3.1-1-6.5-1.6-10-1.6s-6.9.5-10 1.6V8.6c3.1 1 6.5 1.6 10 1.6s6.9-.5 10-1.6v6.8z"/></svg>`;
}

export async function init(api) {
  if (!api.browser) return;

  let closeModalFn = null;
  let pluginCfg = await api.settings.loadPluginConfig('bimostitch', DEFAULTS);

  function getPending() {
    try { return JSON.parse(localStorage.getItem(PENDING_KEY) || 'null'); }
    catch (_) { return null; }
  }

  function setPending(job) {
    if (job) localStorage.setItem(PENDING_KEY, JSON.stringify(job));
    else localStorage.removeItem(PENDING_KEY);
  }

  function getExt(name) {
    const idx = name.lastIndexOf('.');
    return idx > 0 ? name.slice(idx + 1).toLowerCase() : '';
  }

  function stripExt(name) {
    return name.replace(/\.[^.]+$/, '');
  }

  function baseName(path) {
    return path.split('/').pop() || path;
  }

  async function waitStableFile(path) {
    const s1 = await api.native.call('fs.stat', { path });
    if (!s1.exists || s1.isDir || s1.size <= 0) return false;
    await new Promise((r) => setTimeout(r, 300));
    const s2 = await api.native.call('fs.stat', { path });
    return s2.exists && !s2.isDir && s2.size > 0 && s2.size === s1.size;
  }

  async function detectBimostitchTarget(preferredPkg) {
    if (preferredPkg) {
      const appsRes = await api.native.call('intent.queryApps', {
        action: 'android.intent.action.SEND_MULTIPLE',
        type: 'image/*',
        packageName: preferredPkg
      });
      if (appsRes.apps?.length) return appsRes.apps[0];
      return { packageName: preferredPkg };
    }

    const candidates = [
      'com.facebook.rethinkvision.Bimostitch.pro',
      'com.facebook.rethinkvision.Bimostitch'
    ];
    for (const pkg of candidates) {
      const chk = await api.native.call('intent.isInstalled', { packageName: pkg });
      if (chk.installed) {
        const appsRes = await api.native.call('intent.queryApps', {
          action: 'android.intent.action.SEND_MULTIPLE',
          type: 'image/*',
          packageName: pkg
        });
        if (appsRes.apps?.length) return appsRes.apps[0];
        return { packageName: pkg };
      }
    }
    return null;
  }

  async function launchPanorama(paths) {
    if (!pluginCfg.panoDir || !pluginCfg.trashDir) {
      api.native.call('system.toast', { text: 'Укажите папки в Настройках → Плагин Bimostitch' });
      api.screens.activate('settings', true);
      return;
    }

    const target = await detectBimostitchTarget(pluginCfg.packageName);
    if (!target) {
      api.native.call('system.toast', { text: 'Bimostitch не найден на устройстве' });
      return;
    }

    const orderedSet = new Set(paths);
    const orderedPaths = api.browser.getSortedOpenableFiles()
      .map((f) => f.path)
      .filter((p) => orderedSet.has(p));
    const finalPaths = orderedPaths.length === paths.length ? orderedPaths : paths;

    setPending({
      sentAt: Date.now(),
      sourcePaths: finalPaths,
      panoDir: pluginCfg.panoDir.replace(/\/+$/, ''),
      trashDir: pluginCfg.trashDir.replace(/\/+$/, '')
    });

    const intentParams = {
      action: 'android.intent.action.SEND_MULTIPLE',
      type: 'image/*',
      packageName: target.packageName,
      uriExtras: {
        'android.intent.extra.STREAM': finalPaths
      },
      clipData: {
        mimeTypes: ['image/*'],
        paths: finalPaths
      },
      flags: [
        'FLAG_GRANT_READ_URI_PERMISSION',
        'FLAG_ACTIVITY_NEW_TASK',
        'FLAG_ACTIVITY_CLEAR_TASK'
      ]
    };
    if (target.className) {
      intentParams.component = {
        packageName: target.packageName,
        className: target.className
      };
    }

    await api.native.call('intent.start', intentParams);
  }

  async function findClosestPanorama(job) {
    const res = await api.native.call('fs.listDir', { path: job.panoDir });
    const minTs = Math.floor(job.sentAt / 1000) * 1000;
    const srcSet = new Set(job.sourcePaths);

    const candidates = (res.items || [])
      .filter((item) =>
        !item.isDir &&
        item.size > 0 &&
        !srcSet.has(item.path) &&
        IMAGE_EXTS.has(getExt(item.name)) &&
        item.mtime >= minTs
      )
      .sort((a, b) => a.mtime - b.mtime);

    return candidates[0] || null;
  }

  function buildTargetName(job, panoFile) {
    const stems = job.sourcePaths.map((p) => stripExt(baseName(p)));
    const ext = getExt(panoFile.name) || 'jpg';
    return `${stems.join(' ')} pano.${ext}`;
  }

  async function uniqueDestPath(dir, fileName) {
    let candidate = `${dir}/${fileName}`;
    const check = await api.native.call('fs.exists', { path: candidate });
    if (!check.exists) return candidate;

    const stem = stripExt(fileName);
    const ext = getExt(fileName);
    let i = 1;
    while (true) {
      const nextName = ext ? `${stem}_${i}.${ext}` : `${stem}_${i}`;
      candidate = `${dir}/${nextName}`;
      const ex = await api.native.call('fs.exists', { path: candidate });
      if (!ex.exists) return candidate;
      i++;
    }
  }

  function formatSqlDate(ms) {
    const d = new Date(ms);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  async function markVaultSourcesAsPanoDeleted(vaultPaths) {
    if (!vaultPaths.length || !api.vault) return;
    try {
      const tableCols = await api.vault.openDb();
      const vRoot = api.vault.getConfig().vaultDir.replace(/\/+$/, '');
      const updStr = formatSqlDate(Date.now());
      const hasUpdAt = tableCols.has('upd_at');
      const tagsToAdd = ['панорама', 'склеил', 'del'];

      for (const sPath of vaultPaths) {
        const rel = sPath.slice(vRoot.length).replace(/^\/+/, '');
        const parts = rel.split('/');
        const fileName = parts.pop();
        const relDir = parts.join('/');
        const cands = api.vault.getPathCandidates(relDir);
        const ph = cands.map(() => '?').join(',');

        const res = await api.native.call('db.query', {
          alias: 'archivarius',
          sql: `SELECT id, tags FROM archivarius WHERE name = ? AND path IN (${ph})`,
          params: [fileName, ...cands]
        });

        for (const row of res.rows || []) {
          const curTags = String(row.tags || '').split(/\s+/).map((s) => s.trim()).filter(Boolean);
          for (const t of tagsToAdd) {
            if (!curTags.some((x) => x.toLowerCase() === t)) curTags.push(t);
          }
          const nextTags = curTags.join(' ');
          if (hasUpdAt) {
            await api.native.call('db.execute', {
              alias: 'archivarius',
              sql: 'UPDATE archivarius SET tags = ?, upd_at = ? WHERE id = ?',
              params: [nextTags, updStr, row.id]
            });
          } else {
            await api.native.call('db.execute', {
              alias: 'archivarius',
              sql: 'UPDATE archivarius SET tags = ? WHERE id = ?',
              params: [nextTags, row.id]
            });
          }
        }
      }
    } catch (err) {
      console.error('Bimostitch Vault DB update error:', err);
      api.native.call('system.toast', { text: 'Ошибка обновления тегов в БД: ' + err.message });
    }
  }

  async function applyPanoramaPostProcess(job, panoFile) {
    const stable = await waitStableFile(panoFile.path);
    if (!stable) throw new Error('Файл панорамы ещё записывается или недоступен');

    const targetName = buildTargetName(job, panoFile);
    const newPanoPath = panoFile.name === targetName
      ? panoFile.path
      : await uniqueDestPath(job.panoDir, targetName);

    if (newPanoPath !== panoFile.path) {
      await api.native.call('fs.move', { from: panoFile.path, to: newPanoPath, overwrite: false });
    }

    await api.native.call('fs.mkdir', { path: job.trashDir });
    const trashStat = await api.native.call('fs.stat', { path: job.trashDir });
    if (!trashStat.exists || !trashStat.isDir) {
      throw new Error(`Не удалось создать папку корзины: ${job.trashDir}`);
    }

    const movedSources = [];
    const movedVaultSrcs = [];
    for (const src of job.sourcePaths) {
      const ex = await api.native.call('fs.exists', { path: src });
      if (!ex.exists) continue;
      const srcDir = src.replace(/\/[^/]+$/, '');
      if (srcDir === job.trashDir) continue;
      const trashPath = await uniqueDestPath(job.trashDir, baseName(src));
      await api.native.call('fs.move', { from: src, to: trashPath, overwrite: false });
      movedSources.push(trashPath);
      if (api.vault?.isInsideVault(src)) movedVaultSrcs.push(src);
    }

    await markVaultSourcesAsPanoDeleted(movedVaultSrcs);
    await api.native.call('fs.mediaScan', { paths: [newPanoPath, ...movedSources] });
    setPending(null);

    api.native.call('system.toast', { text: `Панорама: ${baseName(newPanoPath)}` });
    api.browser.clearSelection();
    const curPath = api.store.get().currentPath;
    if (curPath) await api.browser.loadDir(curPath);
  }

  let checkingResume = false;
  async function checkPendingJob() {
    if (checkingResume || closeModalFn) return;
    const job = getPending();
    if (!job) return;

    checkingResume = true;
    try {
      const panoFile = await findClosestPanorama(job);
      if (!panoFile) return;

      const stable = await waitStableFile(panoFile.path);
      if (!stable) return;

      if (pluginCfg.autoProcess) {
        await applyPanoramaPostProcess(job, panoFile);
      } else {
        openConfirmModal(job, panoFile);
      }
    } catch (err) {
      console.warn('Bimostitch check error:', err);
    } finally {
      checkingResume = false;
    }
  }

  function openConfirmModal(job, panoFile) {
    closeModalFn?.();
    const newName = buildTargetName(job, panoFile);

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const card = document.createElement('div');
    card.className = 'modal-card';
    card.innerHTML = `
      <div class="modal-header">
        <span>Панорама готова</span>
        <button class="btn sm" id="bm-close">✕</button>
      </div>
      <div class="modal-body">
        <img src="${api.native.mediaUrl(panoFile.path, 600)}" style="width:100%;max-height:180px;object-fit:contain;background:#090b0e;border-radius:6px">
        <div style="font-size:12px;color:var(--muted)">Найден файл:</div>
        <div style="font-size:13px;word-break:break-all">${panoFile.name}</div>
        <div style="font-size:12px;color:var(--muted)">Новое имя:</div>
        <div style="font-size:13px;color:#93c5fd;word-break:break-all">${newName}</div>
        <div style="font-size:12px;color:var(--muted)">Переместить в корзину (${job.trashDir}): ${job.sourcePaths.length} шт.</div>
        <div class="controls-group" style="margin-top:8px">
          <button class="btn primary" id="bm-apply">Переименовать и в корзину</button>
          <button class="btn" id="bm-discard">Отменить задачу</button>
        </div>
      </div>
    `;
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    const close = () => {
      backdrop.remove();
      closeModalFn = null;
    };
    closeModalFn = close;

    card.querySelector('#bm-close').onclick = close;
    card.querySelector('#bm-discard').onclick = () => {
      setPending(null);
      close();
    };
    card.querySelector('#bm-apply').onclick = async () => {
      try {
        await applyPanoramaPostProcess(job, panoFile);
        close();
      } catch (err) {
        api.native.call('system.toast', { text: 'Ошибка: ' + err.message });
      }
    };
  }

  api.settings.registerSection({
    id: 'bimostitch',
    title: 'Плагин Bimostitch',
    order: 20,
    render: async (el) => {
      const panoSt = await api.native.call('fs.stat', { path: pluginCfg.panoDir });
      el.innerHTML = `
        <div class="field-label">Папка сохранения панорам ${panoSt.exists ? '✓' : '⚠ (не найдена)'}</div>
        <input class="input" id="bms-pano" value="${pluginCfg.panoDir}">
        <div class="field-label">Папка-корзина для исходников</div>
        <input class="input" id="bms-trash" value="${pluginCfg.trashDir}">
        <div class="field-label">Пакет (пусто = авто Lite/Pro)</div>
        <input class="input" id="bms-pkg" placeholder="com.facebook.rethinkvision.Bimostitch.pro" value="${pluginCfg.packageName}">
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;margin-top:4px">
          <input type="checkbox" id="bms-auto" ${pluginCfg.autoProcess ? 'checked' : ''}>
          Переименовывать и переносить автоматически при возврате
        </label>
        <button class="btn primary btn-save-center" id="bms-save">Сохранить настройки Bimostitch</button>
      `;

      el.querySelector('#bms-save').onclick = async () => {
        const next = {
          panoDir: el.querySelector('#bms-pano').value.trim().replace(/\/+$/, ''),
          trashDir: el.querySelector('#bms-trash').value.trim().replace(/\/+$/, ''),
          packageName: el.querySelector('#bms-pkg').value.trim(),
          autoProcess: el.querySelector('#bms-auto').checked
        };
        await api.settings.savePluginConfig('bimostitch', next);
        pluginCfg = next;
        api.native.call('system.toast', { text: 'Настройки Bimostitch сохранены' });
      };
    }
  });

  api.slots.register('browser:bulk-actions', ({ paths }) => {
    const imgs = paths.filter((p) => IMAGE_EXTS.has(getExt(p)));
    if (imgs.length < 2) return null;

    const panoBtn = document.createElement('button');
    panoBtn.className = 'btn sm';
    panoBtn.title = 'Сшить панораму в Bimostitch';
    panoBtn.innerHTML = `${PANO_SVG()} <span>Пано</span>`;
    panoBtn.onclick = () => launchPanorama(imgs);
    return panoBtn;
  }, 5);

  window.addEventListener('app:resume', checkPendingJob);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) checkPendingJob();
  });

  api.events.on('system:back', (ctx) => {
    if (!ctx.handled && closeModalFn) {
      closeModalFn();
      ctx.handled = true;
    }
  }, 85);
}
