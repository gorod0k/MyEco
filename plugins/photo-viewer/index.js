import { TouchController } from './TouchController.js';

export const order = 10;

const SUPPORTED_EXTS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'svg', 'avif', 'bmp', 'heic', 'heif'];

export async function init(api) {
  let active = null;
  let closeMetaModal = null;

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
          <button class="btn sm" id="meta-share">Поделиться</button>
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
    card.querySelector('#meta-share').onclick = () => api.native.call('system.share', { paths: [file.path] });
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

    const infoBtn = document.createElement('button');
    infoBtn.className = 'btn sm';
    infoBtn.textContent = 'ⓘ';
    infoBtn.onclick = () => showExifModal(list[index]);

    const closeBtn = document.createElement('button');
    closeBtn.className = 'btn sm';
    closeBtn.textContent = '✕';
    closeBtn.onclick = () => closeViewer();

    topActions.append(slotTop, infoBtn, closeBtn);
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
      img.src = api.native.mediaUrl(cur.path);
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
