import { openCropEditor } from './CropEditor.js';
import { TouchController } from './TouchController.js';

export const order = 10;

function SHARE_SVG() {
  return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>`;
}

function CROP_SVG() {
  return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block"><path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/></svg>`;
}

const SUPPORTED_EXTS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'svg', 'avif', 'bmp', 'heic', 'heif'];

export async function init(api) {
  let active = null;
  let closeMetaModal = null;
  let activeCropEditor = null;

  async function showExifModal(file) {
    closeMetaModal?.();
    let info;
    try {
      info = await api.native.call('media.getExif', { path: file.path });
    } catch (err) {
      api.native.call('system.toast', { text: 'Ошибка EXIF: ' + err.message });
      return;
    }

    const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));

    const rows = [
      ['Имя', file.name],
      ['Путь', file.path],
      ['Размер', `${api.format.formatSize(info.size)} (${info.size} Б)`],
      ['Разрешение', info.width && info.height ? `${info.width} × ${info.height}` : '—'],
      ['Изменен', api.format.formatDate(info.mtime)],
      ['Дата съемки', info.dateTime || '—'],
      ['Устройство', [info.make, info.model].filter(Boolean).join(' ') || '—'],
      ['Параметры', [
        info.fNumber ? `f/${info.fNumber}` : '',
        info.exposureTime ? `${info.exposureTime}s` : '',
        info.iso ? `ISO ${info.iso}` : '',
        info.focalLength ? `${info.focalLength}mm` : ''
      ].filter(Boolean).join(' · ') || '—']
    ];

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';

    const card = document.createElement('div');
    card.className = 'modal-card';
    card.innerHTML = `
      <div class="modal-header">
        <span>Информация о файле</span>
        <button class="btn sm" id="meta-close">✕</button>
      </div>
      <div class="modal-body">
        <table class="meta-table">
          ${rows.map(([k, v]) => `<tr><td>${k}</td><td>${esc(v)}</td></tr>`).join('')}
        </table>
        <div class="controls-group" style="margin-top:6px">
          <button class="btn sm" id="meta-open">Открыть внешним...</button>
        </div>
      </div>
    `;

    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    const close = () => {
      backdrop.remove();
      closeMetaModal = null;
    };
    closeMetaModal = close;

    card.querySelector('#meta-close').onclick = close;
    backdrop.onclick = (e) => { if (e.target === backdrop) close(); };
    card.querySelector('#meta-open').onclick = () => api.native.call('system.openExternal', { path: file.path });
  }

  function openViewer(file, files) {
    closeViewer();

    let list = files && files.length ? [...files] : [file];
    let index = Math.max(0, list.findIndex((f) => f.path === file.path));

    const root = document.createElement('div');
    root.className = 'viewer-root';

    const stage = document.createElement('div');
    stage.className = 'viewer-stage';
    const img = document.createElement('img');
    img.className = 'viewer-img';
    stage.appendChild(img);

    const topBar = document.createElement('div');
    topBar.className = 'viewer-overlay-top';

    const titleEl = document.createElement('div');
    titleEl.className = 'viewer-title';

    const topActions = document.createElement('div');
    topActions.className = 'controls-group';
    const slotTop = document.createElement('div');
    slotTop.className = 'controls-group';

    const shareBtn = document.createElement('button');
    shareBtn.className = 'btn sm icon-btn';
    shareBtn.title = 'Поделиться';
    shareBtn.innerHTML = SHARE_SVG();
    shareBtn.onclick = () => api.native.call('system.share', { paths: [list[index].path] });

    const cropBtn = document.createElement('button');
    cropBtn.className = 'btn sm icon-btn';
    cropBtn.title = 'Обрезать / Ресайз';
    cropBtn.innerHTML = CROP_SVG();
    cropBtn.onclick = () => startCrop(list[index]);

    const infoBtn = document.createElement('button');
    infoBtn.className = 'btn sm';
    infoBtn.textContent = 'ⓘ';
    infoBtn.onclick = () => showExifModal(list[index]);

    const closeBtn = document.createElement('button');
    closeBtn.className = 'btn sm';
    closeBtn.textContent = '✕';
    closeBtn.onclick = () => closeViewer();

    topActions.append(slotTop, shareBtn, cropBtn, infoBtn, closeBtn);
    topBar.append(titleEl, topActions);

    const bottomBar = document.createElement('div');
    bottomBar.className = 'viewer-overlay-bottom';

    const slotBottom = document.createElement('div');

    const metaLine = document.createElement('div');
    metaLine.className = 'viewer-meta-line';

    const ctrlRow = document.createElement('div');
    ctrlRow.className = 'viewer-controls-row';
    ctrlRow.style.justifyContent = 'center';

    const zoomGroup = document.createElement('div');
    zoomGroup.className = 'controls-group';
    const zoomModes = [
      { id: 'width', label: 'По ширине' },
      { id: 'height', label: 'По высоте' },
      { id: '100', label: '100%' }
    ];
    const zoomBtns = {};
    zoomModes.forEach((z) => {
      const b = document.createElement('button');
      b.className = 'btn sm';
      b.textContent = z.label;
      b.onclick = () => controller.setMode(z.id, true);
      zoomBtns[z.id] = b;
      zoomGroup.appendChild(b);
    });

    ctrlRow.appendChild(zoomGroup);
    bottomBar.append(slotBottom, metaLine, ctrlRow);

    root.append(stage, topBar, bottomBar);
    document.body.appendChild(root);

    const controller = new TouchController(stage, img, {
      onSingleTap: () => root.classList.toggle('overlays-hidden'),
      onNext: () => step(1),
      onPrev: () => step(-1),
      onClose: () => closeViewer(),
      onModeChange: (m) => {
        Object.entries(zoomBtns).forEach(([id, btn]) => {
          btn.classList.toggle('active', id === m);
        });
      }
    });

    function formatSqlDate(ms) {
      const d = new Date(ms);
      const p = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    }

    function startCrop(cur) {
      if (!img.naturalWidth || !img.naturalHeight) return;
      const curVerUrl = api.native.mediaUrl(cur.path, 0, `${cur.size || 0}_${cur.mtime || 0}`);
      const sizeStr = cur.size != null ? api.format.formatSize(cur.size) : '';
      activeCropEditor = openCropEditor({
        file: cur,
        fileSizeStr: sizeStr,
        imgSrc: curVerUrl,
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
        onClose: () => { activeCropEditor = null; },
        onSave: async ({ cropX, cropY, cropW, cropH, targetW, targetH }) => {
          const oldPath = cur.path;
          const oldName = cur.name;
          const dot = oldName.lastIndexOf('.');
          const stem = dot > 0 ? oldName.slice(0, dot) : oldName;
          const dir = oldPath.replace(/\/[^/]+$/, '');
          let destName = `${stem}.avif`;
          let destPath = `${dir}/${destName}`;

          if (destPath !== oldPath) {
            let idx = 1;
            while (true) {
              const ex = await api.native.call('fs.exists', { path: destPath });
              if (!ex.exists) break;
              destName = `${stem}_${idx}.avif`;
              destPath = `${dir}/${destName}`;
              idx++;
            }
          }

          const quality = Number(api.vault?.getConfig()?.avifQuality) || 75;
          const res = await api.native.call('media.editImage', {
            srcPath: oldPath,
            destPath,
            cropX,
            cropY,
            cropW,
            cropH,
            targetW,
            targetH,
            quality
          });

          if (api.vault?.isInsideVault(oldPath)) {
            const cols = await api.vault.openDb();
            const vRoot = api.vault.getConfig().vaultDir.replace(/\/+$/, '');
            const rel = oldPath.slice(vRoot.length).replace(/^\/+/, '');
            const parts = rel.split('/');
            parts.pop();
            const relDir = parts.join('/');
            const cands = api.vault.getPathCandidates(relDir);
            const ph = cands.map(() => '?').join(',');

            const dbRes = await api.native.call('db.query', {
              alias: 'archivarius',
              sql: `SELECT id, tags FROM archivarius WHERE name = ? AND path IN (${ph})`,
              params: [oldName, ...cands]
            });

            const nowSql = formatSqlDate(Date.now());
            for (const row of dbRes.rows || []) {
              const tList = String(row.tags || '').split(/\s+/).map((s) => s.trim()).filter(Boolean);
              if (!tList.some((t) => t.toLowerCase() === 'resized')) tList.push('Resized');
              const nextTags = tList.join(' ');
              if (cols.has('upd_at')) {
                await api.native.call('db.execute', {
                  alias: 'archivarius',
                  sql: 'UPDATE archivarius SET name = ?, size = ?, changed = ?, upd_at = ?, tags = ? WHERE id = ?',
                  params: [destName, res.size, nowSql, nowSql, nextTags, row.id]
                });
              } else {
                await api.native.call('db.execute', {
                  alias: 'archivarius',
                  sql: 'UPDATE archivarius SET name = ?, size = ?, changed = ?, tags = ? WHERE id = ?',
                  params: [destName, res.size, nowSql, nextTags, row.id]
                });
              }
            }
          }

          await api.native.call('fs.mediaScan', { paths: [oldPath, destPath] });
          cur.path = destPath;
          cur.name = destName;
          cur.size = res.size;
          cur.mtime = res.mtime;
          if (!Array.isArray(cur.tags)) cur.tags = [];
          if (!cur.tags.some((t) => t.toLowerCase() === 'resized')) cur.tags.push('Resized');

          api.events.emit('media:edited', {
            oldPath,
            oldName,
            newPath: destPath,
            newName: destName,
            size: res.size,
            mtime: res.mtime
          });
          showAt(index);
          const curDir = api.store.get().currentPath;
          if (curDir) api.browser?.loadDir(curDir);
          api.native.call('system.toast', { text: `Сохранено: ${destName} (${res.width}×${res.height})` });
        }
      });
    }

    async function updateMetaLine(cur) {
      let sz = cur.size;
      if (sz == null) {
        try {
          const st = await api.native.call('fs.stat', { path: cur.path });
          sz = st.size;
          cur.size = sz;
        } catch (_) {}
      }
      if (list[index]?.path !== cur.path) return;
      const sizeStr = sz != null ? api.format.formatSize(sz) : '';
      const resStr = (img.naturalWidth && img.naturalHeight) ? `${img.naturalWidth} × ${img.naturalHeight}` : '';
      metaLine.textContent = [sizeStr, resStr].filter(Boolean).join(' · ');
    }

    function showAt(idx) {
      index = idx;
      const cur = list[index];
      titleEl.textContent = `${index + 1}/${list.length} · ${cur.name}`;
      metaLine.textContent = cur.size != null ? api.format.formatSize(cur.size) : '';

      img.style.transition = 'none';
      img.style.transform = 'translate3d(0,0,0) scale(1)';
      img.style.width = '';
      img.style.height = '';
      img.onload = () => {
        controller.recalcLayout(false);
        updateMetaLine(cur);
      };
      const ver = `${cur.size || 0}_${cur.mtime || 0}`;
      img.onerror = () => {
        if (!img.dataset.decodedFallback && cur.name.toLowerCase().endsWith('.avif')) {
          img.dataset.decodedFallback = '1';
          img.src = api.native.mediaUrl(cur.path, 0, ver) + '&decode=1';
        }
      };
      delete img.dataset.decodedFallback;
      img.src = api.native.mediaUrl(cur.path, 0, ver);
      if (img.complete && img.naturalWidth > 0) {
        controller.recalcLayout(false);
        updateMetaLine(cur);
      }

      api.slots.renderInto('viewer:overlay-top', slotTop, { file: cur, viewer: activeApi });
      api.slots.renderInto('viewer:overlay-bottom', slotBottom, { file: cur, viewer: activeApi });
      api.events.emit('viewer:photo-changed', { file: cur, index, total: list.length });
    }

    function step(delta) {
      const nextIdx = index + delta;
      if (nextIdx >= 0 && nextIdx < list.length) {
        showAt(nextIdx);
      } else {
        controller.tx = 0;
        controller.applyTransform(true);
      }
    }

    const onResize = () => controller.recalcLayout(true);
    window.addEventListener('resize', onResize);

    const activeApi = {
      close: closeViewer,
      getCurrentFile: () => list[index],
      removeCurrent: () => {
        list.splice(index, 1);
        if (list.length === 0) {
          closeViewer();
          return;
        }
        if (index >= list.length) index = list.length - 1;
        showAt(index);
      }
    };

    active = {
      destroy: () => {
        activeCropEditor?.destroy();
        closeMetaModal?.();
        window.removeEventListener('resize', onResize);
        controller.destroy();
        root.remove();
      }
    };

    showAt(index);
  }

  function closeViewer() {
    if (!active) return;
    active.destroy();
    active = null;
    api.events.emit('viewer:closed', {});
  }

  api.viewer = { open: openViewer, close: closeViewer };

  api.events.on('screen:changed', ({ to }) => {
    if (to !== 'browser') closeViewer();
  });

  if (api.browser) {
    api.browser.registerFileHandler(SUPPORTED_EXTS, (file, ctx) => {
      openViewer(file, ctx.files);
    });
  }

  api.events.on('system:back', (ctx) => {
    if (!ctx.handled && activeCropEditor) {
      if (!activeCropEditor.handleBack()) {
        activeCropEditor.destroy();
      }
      ctx.handled = true;
      return;
    }
    if (!ctx.handled && closeMetaModal) {
      closeMetaModal();
      ctx.handled = true;
      return;
    }
    if (!ctx.handled && active) {
      closeViewer();
      ctx.handled = true;
    }
  }, 80);
}
