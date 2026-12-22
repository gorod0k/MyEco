function buildResizeMarkers(cw, ch) {
  const markers = [{ w: cw, h: ch, label: 'Ориг', isOrig: true }];
  const maxDim = Math.max(cw, ch);
  const ratio = cw / ch;
  const raw = [];
  const maxK = Math.floor((maxDim - 1) / 1000);

  for (let k = maxK; k >= 1; k--) {
    const target = k * 1000;
    if (target < cw) {
      const h = Math.max(2, Math.round(target / ratio / 2) * 2);
      raw.push({ w: target, h, label: `${target}×${h}` });
    }
    if (target < ch) {
      const w = Math.max(2, Math.round(target * ratio / 2) * 2);
      raw.push({ w, h: target, label: `${w}×${target}` });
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

export function openCropEditor({ file, imgSrc, naturalWidth, naturalHeight, onSave, onClose }) {
  const nw = naturalWidth;
  const nh = naturalHeight;

  let crop = { x: 0, y: 0, w: nw, h: nh };
  let markers = buildResizeMarkers(nw, nh);
  let selectedMarkerIdx = 0;

  // Зум/пан рабочей области для точной подгонки краёв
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
      <div class="crop-dims" id="ce-dims">${nw} × ${nh}</div>
      <div class="controls-group">
        <button class="btn sm" id="ce-reset">Сброс</button>
        <button class="btn sm primary" id="ce-save">Сохранить</button>
        <button class="btn sm" id="ce-close">✕</button>
      </div>
    </div>
    <div class="crop-workspace">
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
      <div class="resize-rail" id="ce-rail">
        <div class="resize-rail-title">Ресайз</div>
        <div class="resize-markers" id="ce-markers"></div>
      </div>
    </div>
  `;

  document.body.appendChild(root);

  const stageEl = root.querySelector('#ce-stage');
  const wrapEl = root.querySelector('#ce-wrap');
  const boxEl = root.querySelector('#ce-box');
  const dimsEl = root.querySelector('#ce-dims');
  const markersEl = root.querySelector('#ce-markers');
  const mTop = root.querySelector('#ce-m-top');
  const mBot = root.querySelector('#ce-m-bot');
  const mLeft = root.querySelector('#ce-m-left');
  const mRight = root.querySelector('#ce-m-right');

  function updateDimsLabel() {
    const cw = Math.round(crop.w);
    const ch = Math.round(crop.h);
    const m = markers[selectedMarkerIdx] || markers[0];
    dimsEl.textContent = m.isOrig ? `${cw} × ${ch}` : `${cw}×${ch} → ${m.w}×${m.h}`;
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
      const pill = document.createElement('div');
      pill.className = 'resize-marker' + (idx === selectedMarkerIdx ? ' active' : '');
      pill.dataset.idx = String(idx);
      pill.textContent = m.isOrig ? `Ориг\n${m.w}×${m.h}` : m.label;
      pill.onclick = () => {
        selectedMarkerIdx = idx;
        renderMarkerHighlight();
        updateDimsLabel();
      };
      markersEl.appendChild(pill);
    });
    updateDimsLabel();
  }

  function renderMarkerHighlight() {
    markersEl.querySelectorAll('.resize-marker').forEach((el) => {
      el.classList.toggle('active', Number(el.dataset.idx) === selectedMarkerIdx);
    });
  }

  // Вертикальное ведение пальцем по ползунку-шкале маркеров
  function selectMarkerAtY(clientY) {
    const children = Array.from(markersEl.querySelectorAll('.resize-marker'));
    if (!children.length) return;
    let bestIdx = 0;
    let bestDist = Infinity;
    children.forEach((el, i) => {
      const r = el.getBoundingClientRect();
      const cy = (r.top + r.bottom) / 2;
      const d = Math.abs(clientY - cy);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    });
    if (bestIdx !== selectedMarkerIdx) {
      selectedMarkerIdx = bestIdx;
      renderMarkerHighlight();
      updateDimsLabel();
    }
  }

  markersEl.addEventListener('touchstart', (e) => {
    if (e.touches.length === 1) selectMarkerAtY(e.touches[0].clientY);
  }, { passive: true });
  markersEl.addEventListener('touchmove', (e) => {
    if (e.touches.length === 1) {
      if (e.cancelable) e.preventDefault();
      selectMarkerAtY(e.touches[0].clientY);
    }
  }, { passive: false });

  function layoutStage() {
    stageW = stageEl.clientWidth;
    stageH = stageEl.clientHeight;
    const pad = 12;
    const availW = Math.max(100, stageW - pad * 2);
    const availH = Math.max(100, stageH - pad * 2);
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
    updateDimsLabel();
  }

  // Тач-логика для углов/граней рамки, перемещения рамки и 2-пальцевого зума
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
    applyViewTransform();
    renderBox();
    renderMarkers();
  };

  root.querySelector('#ce-close').onclick = () => destroy();

  root.querySelector('#ce-save').onclick = async () => {
    const saveBtn = root.querySelector('#ce-save');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Сохранение...';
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
      saveBtn.textContent = 'Сохранить';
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

  return { destroy };
}
