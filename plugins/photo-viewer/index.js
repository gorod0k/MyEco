export const order = 10;
import { TouchController } from './TouchController.js';

const SUPPORTED_EXTS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'svg', 'avif', 'bmp', 'heic', 'heif'];

export async function init(api) {
  if (!api.browser) return;
  let active = null;

  function openViewer(file, files) {
    closeViewer();

    let list = files && files.length ? files : [file];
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

    const closeBtn = document.createElement('button');
    closeBtn.className = 'btn sm';
    closeBtn.textContent = '✕';
    closeBtn.onclick = () => closeViewer();

    topActions.append(slotTop, closeBtn);
    topBar.append(titleEl, topActions);

    const bottomBar = document.createElement('div');
    bottomBar.className = 'viewer-overlay-bottom';

    const slotBottom = document.createElement('div');

    const ctrlRow = document.createElement('div');
    ctrlRow.className = 'viewer-controls-row';

    const zoomGroup = document.createElement('div');
    zoomGroup.className = 'controls-group';
    const zoomModes = [
      { id: 'fit', label: 'Вписать' },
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

    const navGroup = document.createElement('div');
    navGroup.className = 'controls-group';
    const prevBtn = document.createElement('button');
    prevBtn.className = 'btn sm';
    prevBtn.textContent = '‹';
    prevBtn.onclick = () => step(-1);
    const nextBtn = document.createElement('button');
    nextBtn.className = 'btn sm';
    nextBtn.textContent = '›';
    nextBtn.onclick = () => step(1);
    navGroup.append(prevBtn, nextBtn);

    ctrlRow.append(zoomGroup, navGroup);
    bottomBar.append(slotBottom, ctrlRow);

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

    function showAt(idx) {
      index = idx;
      const cur = list[index];
      titleEl.textContent = `${index + 1}/${list.length} · ${cur.name}`;
      prevBtn.disabled = index <= 0;
      nextBtn.disabled = index >= list.length - 1;

      img.style.transition = 'none';
      img.style.transform = 'translate3d(0,0,0) scale(1)';
      img.style.width = '';
      img.style.height = '';
      img.onload = () => controller.recalcLayout(false);
      img.src = api.native.mediaUrl(cur.path);
      if (img.complete && img.naturalWidth > 0) controller.recalcLayout(false);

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
      getCurrentFile: () => list[index]
    };

    active = {
      destroy: () => {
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

  api.browser.registerFileHandler(SUPPORTED_EXTS, (file, ctx) => {
    openViewer(file, ctx.files);
  });

  api.events.on('system:back', (ctx) => {
    if (!ctx.handled && active) {
      closeViewer();
      ctx.handled = true;
    }
  });
}
