function buildResizeMarkers(cw, ch) {
  const markers = [{ w: cw, h: ch, label: `Ориг (${cw}×${ch})`, isOrig: true }];
  const maxDim = Math.max(cw, ch);
  const ratio = cw / ch;
  const raw = [];
  const maxK = Math.floor((maxDim - 1) / 1000);

  for (let k = maxK; k >= 1; k--) {
    const target = k * 1000;
    if (target < cw) {
      const h = Math.max(2, Math.round(target / ratio / 2) * 2);
      raw.push({ w: target, h, label: `${target} × ${h}` });
    }
    if (target < ch) {
      const w = Math.max(2, Math.round(target * ratio / 2) * 2);
      raw.push({ w, h: target, label: `${w} × ${target}` });
    }
  }

  raw.sort((a, b) => (b.w * b.h) - (a.w * a.h));
  const seen = new Set([`${cw}×${ch}`]);
  let last = markers[0];

  for (const m of raw) {
    const key = `${m.w}×${m.h}`;
    if (seen.has(key) || m.w < 64 || m.h < 64) continue;
    if (Math.abs(m.w - last.w) < 120 && Math.abs(m.h - last.h) < 120) continue;
    seen.add(key);
    markers.push({ ...m, isOrig: false });
    last = m;
  }
  return markers;
}

const ICONS = {
  reset: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>`,
  save: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
  close: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
  resize: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`
};

export function openCropEditor({ file, fileSizeStr = '', imgSrc, naturalWidth, naturalHeight, onSave, onClose }) {
  const nw = naturalWidth;
  const nh = naturalHeight;

  let crop = { x: 0, y: 0, w: nw, h: nh };
  let markers = buildResizeMarkers(nw, nh);
  let selectedMarkerIdx = 0;
  let dropdownOpen = false;

  let viewScale = 1;
  let viewTx = 0;
  let viewTy = 0;
  let fitW = 0;
  let fitH = 0;
  let stageW = 0;
  let stageH = 0;

  const root = document.createElement('div');
  root.className = 'crop-overlay';

  root.innerHTML = `
    <div class="crop-topbar">
      <div class="crop-top-btns">
        <button class="btn sm" id="ce-reset">${ICONS.reset}<span>Сброс</span></button>
        <button class="btn sm primary" id="ce-save">${ICONS.save}<span>Сохранить</span></button>
        <button class="btn sm" id="ce-close">${ICONS.close}<span>Закрыть</span></button>
        <button class="btn sm" id="ce-resize-btn">${ICONS.resize}<span>Ресайз</span></button>
      </div>
    </div>
    <div class="crop-resize-backdrop" id="ce-drop-bg" style="display:none">
      <div class="crop-resize-dropdown" id="ce-markers"></div>
    </div>
    <div class="crop-stage" id="ce-stage">
      <div class="crop-canvas-wrap" id="ce-wrap">
        <img class="crop-img" id="ce-img" src="${imgSrc}">
        <div class="crop-mask-top" id="ce-m-top"></div>
        <div class="crop-mask-bottom" id="ce-m-bot"></div>
        <div class="crop-mask-left" id="ce-m-left"></div>
        <div class="crop-mask-right" id="ce-m-right"></div>
        <div class="crop-box" id="ce-box">
          <div class="crop-grid"></div>
          <div class="crop-handle h-nw" data-h="nw"></div>
          <div class="crop-handle h-ne" data-h="ne"></div>
          <div class="crop-handle h-sw" data-h="sw"></div>
          <div class="crop-handle h-se" data-h="se"></div>
          <div class="crop-handle h-n" data-h="n"></div>
          <div class="crop-handle h-s" data-h="s"></div>
          <div class="crop-handle h-w" data-h="w"></div>
          <div class="crop-handle h-e" data-h="e"></div>
        </div>
      </div>
    </div>
    <div class="crop-bottombar">
      <span id="ce-info">${fileSizeStr ? fileSizeStr + ' · ' : ''}${nw}×${nh} → ${nw}×${nh}</span>
    </div>
  `;

  document.body.appendChild(root);

  const stageEl = root.querySelector('#ce-stage');
  const wrapEl = root.querySelector('#ce-wrap');
  const boxEl = root.querySelector('#ce-box');
  const infoEl = root.querySelector('#ce-info');
  const resizeBtn = root.querySelector('#ce-resize-btn');
  const dropBg = root.querySelector('#ce-drop-bg');
  const markersEl = root.querySelector('#ce-markers');
  const mTop = root.querySelector('#ce-m-top');
  const mBot = root.querySelector('#ce-m-bot');
  const mLeft = root.querySelector('#ce-m-left');
  const mRight = root.querySelector('#ce-m-right');

  function updateInfoLine() {
    const m = markers[selectedMarkerIdx] || markers[0];
    const sizePart = fileSizeStr ? `${fileSizeStr} · ` : '';
    infoEl.textContent = `${sizePart}${nw}×${nh} → ${m.w}×${m.h}`;
  }

  function renderMarkers() {
    const cw = Math.max(1, Math.round(crop.w));
    const ch = Math.max(1, Math.round(crop.h));
    const prevKey = markers[selectedMarkerIdx] ? `${markers[selectedMarkerIdx].w}×${markers[selectedMarkerIdx].h}` : '';
    const wasOrig = markers[selectedMarkerIdx]?.isOrig ?? true;

    markers = buildResizeMarkers(cw, ch);
    if (wasOrig) {
      selectedMarkerIdx = 0;
    } else {
      const match = markers.findIndex((m) => `${m.w}×${m.h}` === prevKey);
      selectedMarkerIdx = match >= 0 ? match : 0;
    }

    markersEl.innerHTML = '';
    markers.forEach((m, idx) => {
      const item = document.createElement('button');
      item.className = 'crop-resize-item' + (idx === selectedMarkerIdx ? ' active' : '');
      item.textContent = m.label;
      item.onclick = () => {
        selectedMarkerIdx = idx;
        toggleDropdown(false);
        updateInfoLine();
      };
      markersEl.appendChild(item);
    });
    updateInfoLine();
  }

  function toggleDropdown(forceState) {
    dropdownOpen = forceState !== undefined ? forceState : !dropdownOpen;
    if (dropdownOpen) renderMarkers();
    dropBg.style.display = dropdownOpen ? 'block' : 'none';
    resizeBtn.classList.toggle('active', dropdownOpen);
  }

  resizeBtn.onclick = () => toggleDropdown();
  dropBg.onclick = (e) => {
    if (e.target === dropBg) toggleDropdown(false);
  };

  function layoutStage() {
    stageW = stageEl.clientWidth;
    stageH = stageEl.clientHeight;
    const availW = Math.max(100, stageW - 24);
    const availH = Math.max(100, stageH - 104);
    const s = Math.min(availW / nw, availH / nh);
    fitW = nw * s;
    fitH = nh * s;
    wrapEl.style.width = `${fitW}px`;
    wrapEl.style.height = `${fitH}px`;
    applyViewTransform();
    renderBox();
  }

  function applyViewTransform() {
    wrapEl.style.transform = `translate3d(${viewTx}px, ${viewTy}px, 0) scale(${viewScale})`;
  }

  function renderBox() {
    const sx = fitW / nw;
    const sy = fitH / nh;
    const bx = crop.x * sx;
    const by = crop.y * sy;
    const bw = crop.w * sx;
    const bh = crop.h * sy;

    boxEl.style.left = `${bx}px`;
    boxEl.style.top = `${by}px`;
    boxEl.style.width = `${bw}px`;
    boxEl.style.height = `${bh}px`;

    mTop.style.cssText = `left:0;top:0;right:0;height:${by}px`;
    mBot.style.cssText = `left:0;top:${by + bh}px;right:0;bottom:0`;
    mLeft.style.cssText = `left:0;top:${by}px;width:${bx}px;height:${bh}px`;
    mRight.style.cssText = `left:${bx + bw}px;top:${by}px;right:0;height:${bh}px`;
    updateInfoLine();
  }

  let activeDrag = null;

  stageEl.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      const [a, b] = e.touches;
      activeDrag = {
        mode: 'pinch',
        d0: Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY),
        m0: { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 },
        s0: viewScale,
        tx0: viewTx,
        ty0: viewTy
      };
      return;
    }
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    const handle = e.target.closest('[data-h]');
    if (handle) {
      activeDrag = {
        mode: 'handle',
        h: handle.dataset.h,
        x0: t.clientX,
        y0: t.clientY,
        crop0: { ...crop }
      };
      return;
    }
    if (e.target.closest('#ce-box')) {
      activeDrag = {
        mode: 'move-box',
        x0: t.clientX,
        y0: t.clientY,
        crop0: { ...crop },
        tx0: viewTx,
        ty0: viewTy
      };
      return;
    }
    activeDrag = {
      mode: 'pan-view',
      x0: t.clientX,
      y0: t.clientY,
      tx0: viewTx,
      ty0: viewTy
    };
  }, { passive: true });

  stageEl.addEventListener('touchmove', (e) => {
    if (!activeDrag) return;
    if (e.cancelable) e.preventDefault();

    if (e.touches.length === 2 && activeDrag.mode === 'pinch') {
      const [a, b] = e.touches;
      const d1 = Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
      const m1 = { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
      const nextScale = Math.min(6, Math.max(1, activeDrag.s0 * (d1 / Math.max(10, activeDrag.d0))));
      const rect = stageEl.getBoundingClientRect();
      const cx = rect.left + stageW / 2;
      const cy = rect.top + stageH / 2;
      const ix = (activeDrag.m0.x - cx - activeDrag.tx0) / activeDrag.s0;
      const iy = (activeDrag.m0.y - cy - activeDrag.ty0) / activeDrag.s0;
      viewScale = nextScale;
      viewTx = (m1.x - cx) - ix * nextScale;
      viewTy = (m1.y - cy) - iy * nextScale;
      if (viewScale <= 1.02) { viewScale = 1; viewTx = 0; viewTy = 0; }
      applyViewTransform();
      return;
    }

    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    const pxPerImgPx = (fitW * viewScale) / nw;
    const dxImg = (t.clientX - activeDrag.x0) / pxPerImgPx;
    const dyImg = (t.clientY - activeDrag.y0) / pxPerImgPx;
    const minImg = 64;

    if (activeDrag.mode === 'handle') {
      const c0 = activeDrag.crop0;
      let left = c0.x;
      let top = c0.y;
      let right = c0.x + c0.w;
      let bottom = c0.y + c0.h;
      const h = activeDrag.h;

      if (h.includes('w')) left = Math.min(right - minImg, Math.max(0, c0.x + dxImg));
      if (h.includes('e')) right = Math.max(left + minImg, Math.min(nw, c0.x + c0.w + dxImg));
      if (h.includes('n')) top = Math.min(bottom - minImg, Math.max(0, c0.y + dyImg));
      if (h.includes('s')) bottom = Math.max(top + minImg, Math.min(nh, c0.y + c0.h + dyImg));

      crop = { x: left, y: top, w: right - left, h: bottom - top };
      renderBox();
      renderMarkers();
    } else if (activeDrag.mode === 'move-box') {
      const c0 = activeDrag.crop0;
      if (c0.w < nw - 1 || c0.h < nh - 1) {
        crop.x = Math.min(nw - c0.w, Math.max(0, c0.x + dxImg));
        crop.y = Math.min(nh - c0.h, Math.max(0, c0.y + dyImg));
        renderBox();
      } else if (viewScale > 1.02) {
        viewTx = activeDrag.tx0 + (t.clientX - activeDrag.x0);
        viewTy = activeDrag.ty0 + (t.clientY - activeDrag.y0);
        applyViewTransform();
      }
    } else if (activeDrag.mode === 'pan-view' && viewScale > 1.02) {
      viewTx = activeDrag.tx0 + (t.clientX - activeDrag.x0);
      viewTy = activeDrag.ty0 + (t.clientY - activeDrag.y0);
      applyViewTransform();
    }
  }, { passive: false });

  const endDrag = (e) => {
    if (e.touches.length === 0) activeDrag = null;
  };
  stageEl.addEventListener('touchend', endDrag, { passive: true });
  stageEl.addEventListener('touchcancel', endDrag, { passive: true });

  root.querySelector('#ce-reset').onclick = () => {
    crop = { x: 0, y: 0, w: nw, h: nh };
    viewScale = 1;
    viewTx = 0;
    viewTy = 0;
    selectedMarkerIdx = 0;
    toggleDropdown(false);
    applyViewTransform();
    renderBox();
    renderMarkers();
  };

  root.querySelector('#ce-close').onclick = () => destroy();

  root.querySelector('#ce-save').onclick = async () => {
    const saveBtn = root.querySelector('#ce-save');
    saveBtn.disabled = true;
    const labelEl = saveBtn.querySelector('span');
    if (labelEl) labelEl.textContent = '...';
    renderMarkers();
    const m = markers[selectedMarkerIdx] || markers[0];
    try {
      await onSave({
        cropX: Math.round(crop.x),
        cropY: Math.round(crop.y),
        cropW: Math.round(crop.w),
        cropH: Math.round(crop.h),
        targetW: m.w,
        targetH: m.h
      });
      destroy();
    } catch (err) {
      saveBtn.disabled = false;
      if (labelEl) labelEl.textContent = 'Сохранить';
      alert('Ошибка сохранения: ' + err.message);
    }
  };

  const onResize = () => layoutStage();
  window.addEventListener('resize', onResize);

  function destroy() {
    window.removeEventListener('resize', onResize);
    root.remove();
    onClose?.();
  }

  requestAnimationFrame(() => {
    layoutStage();
    renderMarkers();
  });

  return {
    destroy,
    handleBack: () => {
      if (dropdownOpen) {
        toggleDropdown(false);
        return true;
      }
      return false;
    }
  };
}
