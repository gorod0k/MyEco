export class TouchController {
  constructor(stageEl, imgEl, callbacks) {
    this.stage = stageEl;
    this.img = imgEl;
    this.cb = callbacks;

    this.mode = 'width'; // 'width' | 'height' | '100' | 'free'
    this.scale = 1;
    this.tx = 0;
    this.ty = 0;
    this.baseW = 0;
    this.baseH = 0;
    this.vw = 0;
    this.vh = 0;

    this.pointers = new Map();
    this.gesture = null;
    this.lastTapTime = 0;
    this.lastTapPos = { x: 0, y: 0 };
    this.tapTimer = null;

    this.bindEvents();
  }

  autoFitMode() {
    const nw = this.img.naturalWidth || 1;
    const nh = this.img.naturalHeight || 1;
    const vw = this.vw || 1;
    const vh = this.vh || 1;
    return (nw / nh >= vw / vh) ? 'width' : 'height';
  }

  recalcLayout(preserveMode = false) {
    const nw = this.img.naturalWidth;
    const nh = this.img.naturalHeight;
    if (!nw || !nh) return;

    this.vw = this.stage.clientWidth;
    this.vh = this.stage.clientHeight;
    const containScale = Math.min(this.vw / nw, this.vh / nh);
    this.baseW = nw * containScale;
    this.baseH = nh * containScale;

    this.img.style.width = `${this.baseW}px`;
    this.img.style.height = `${this.baseH}px`;

    if (!preserveMode) {
      this.setMode(this.autoFitMode(), false);
    } else {
      this.setMode(this.mode, false);
    }
  }

  setMode(mode, animate = true) {
    this.mode = mode;
    const nw = this.img.naturalWidth || 1;
    const dpr = window.devicePixelRatio || 1;

    if (mode === 'width') {
      this.scale = this.baseW ? this.vw / this.baseW : 1;
      this.tx = 0;
      const overflowY = Math.max(0, (this.scale * this.baseH - this.vh) / 2);
      this.ty = overflowY;
    } else if (mode === 'height') {
      this.scale = this.baseH ? this.vh / this.baseH : 1;
      const overflowX = Math.max(0, (this.scale * this.baseW - this.vw) / 2);
      this.tx = overflowX;
      this.ty = 0;
    } else if (mode === '100') {
      this.scale = this.baseW ? (nw / dpr) / this.baseW : 1;
      this.tx = 0;
      this.ty = 0;
    }

    this.clampPosition();
    this.applyTransform(animate);
    this.cb.onModeChange?.(this.mode);
  }

  maxScale() {
    const nw = this.img.naturalWidth || 1000;
    const dpr = window.devicePixelRatio || 1;
    const oneToOne = this.baseW ? (nw / dpr) / this.baseW : 3;
    return Math.max(6, oneToOne * 3);
  }

  clampPosition() {
    const maxTx = Math.max(0, (this.scale * this.baseW - this.vw) / 2);
    const maxTy = Math.max(0, (this.scale * this.baseH - this.vh) / 2);
    this.tx = Math.min(maxTx, Math.max(-maxTx, this.tx));
    this.ty = Math.min(maxTy, Math.max(-maxTy, this.ty));
  }

  isFitLike() {
    const maxTx = Math.max(0, (this.scale * this.baseW - this.vw) / 2);
    const maxTy = Math.max(0, (this.scale * this.baseH - this.vh) / 2);
    return this.scale <= 1.03 && maxTx < 2 && maxTy < 2;
  }

  applyTransform(animate = false, extraScale = 1) {
    this.img.style.transition = animate ? 'transform 0.22s ease-out' : 'none';
    this.img.style.transform = `translate3d(${this.tx}px, ${this.ty}px, 0) scale(${this.scale * extraScale})`;
  }

  bindEvents() {
    this.onTouchStart = (e) => {
      if (e.touches.length === 0) return;
      for (const t of e.changedTouches) {
        this.pointers.set(t.identifier, { x: t.clientX, y: t.clientY });
      }
      this.img.style.transition = 'none';

      if (e.touches.length === 2) {
        clearTimeout(this.tapTimer);
        const [a, b] = e.touches;
        this.gesture = {
          type: 'pinch',
          d0: Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY),
          m0: { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 },
          s0: this.scale,
          tx0: this.tx,
          ty0: this.ty
        };
      } else if (e.touches.length === 1) {
        const t = e.touches[0];
        this.gesture = {
          type: 'pending',
          x0: t.clientX,
          y0: t.clientY,
          lastX: t.clientX,
          lastY: t.clientY,
          tx0: this.tx,
          ty0: this.ty,
          t0: Date.now(),
          moved: false
        };
      }
    };

    this.onTouchMove = (e) => {
      if (!this.gesture) return;

      if (e.touches.length === 2 && this.gesture.type === 'pinch') {
        const [a, b] = e.touches;
        const d1 = Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
        const m1 = { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
        const factor = d1 / Math.max(10, this.gesture.d0);
        const nextScale = Math.min(this.maxScale(), Math.max(0.75, this.gesture.s0 * factor));

        const cx = this.vw / 2;
        const cy = this.vh / 2;
        const ix = (this.gesture.m0.x - cx - this.gesture.tx0) / this.gesture.s0;
        const iy = (this.gesture.m0.y - cy - this.gesture.ty0) / this.gesture.s0;

        this.scale = nextScale;
        this.tx = (m1.x - cx) - ix * nextScale;
        this.ty = (m1.y - cy) - iy * nextScale;
        this.mode = 'free';
        this.cb.onModeChange?.('free');
        this.applyTransform(false);
        return;
      }

      if (e.touches.length === 1 && this.gesture.type !== 'pinch') {
        const t = e.touches[0];
        const dx = t.clientX - this.gesture.x0;
        const dy = t.clientY - this.gesture.y0;
        if (Math.hypot(dx, dy) > 8) this.gesture.moved = true;

        if (this.gesture.type === 'pending' && this.gesture.moved) {
          if (!this.isFitLike()) {
            this.gesture.type = 'pan';
          } else if (Math.abs(dx) >= Math.abs(dy)) {
            this.gesture.type = 'swipe-x';
          } else if (dy > 0) {
            this.gesture.type = 'swipe-down';
          } else {
            this.gesture.type = 'pan';
          }
        }

        if (this.gesture.type === 'pan') {
          this.tx = this.gesture.tx0 + dx;
          this.ty = this.gesture.ty0 + dy;
          this.clampPosition();
          this.applyTransform(false);
        } else if (this.gesture.type === 'swipe-x') {
          this.tx = dx;
          this.applyTransform(false);
        } else if (this.gesture.type === 'swipe-down') {
          const pull = Math.max(0, dy);
          this.ty = pull;
          const shrink = Math.max(0.7, 1 - pull / 1400);
          this.stage.style.background = `rgba(0,0,0,${Math.max(0.25, 1 - pull / (this.vh * 0.8))})`;
          this.applyTransform(false, shrink);
        }

        this.gesture.lastX = t.clientX;
        this.gesture.lastY = t.clientY;
      }
    };

    this.onTouchEnd = (e) => {
      for (const t of e.changedTouches) {
        this.pointers.delete(t.identifier);
      }

      if (this.gesture?.type === 'pinch') {
        if (e.touches.length < 2) {
          if (this.scale < 1.02) {
            this.setMode(this.autoFitMode(), true);
          } else {
            this.clampPosition();
            this.applyTransform(true);
          }
          this.gesture = null;
        }
        return;
      }

      if (e.touches.length === 0 && this.gesture) {
        const g = this.gesture;
        this.gesture = null;
        const dt = Math.max(1, Date.now() - g.t0);
        const dx = g.lastX - g.x0;
        const dy = g.lastY - g.y0;

        if (!g.moved && dt < 260) {
          const now = Date.now();
          const dist = Math.hypot(g.x0 - this.lastTapPos.x, g.y0 - this.lastTapPos.y);
          if (now - this.lastTapTime < 260 && dist < 32) {
            clearTimeout(this.tapTimer);
            this.lastTapTime = 0;
            this.handleDoubleTap(g.x0, g.y0);
          } else {
            this.lastTapTime = now;
            this.lastTapPos = { x: g.x0, y: g.y0 };
            this.tapTimer = setTimeout(() => {
              this.cb.onSingleTap?.();
            }, 240);
          }
          return;
        }

        if (g.type === 'swipe-x') {
          const vel = Math.abs(dx) / dt;
          if (Math.abs(dx) > this.vw * 0.22 || (Math.abs(dx) > 40 && vel > 0.35)) {
            if (dx < 0) this.cb.onNext?.();
            else this.cb.onPrev?.();
          } else {
            this.tx = 0;
            this.applyTransform(true);
          }
        } else if (g.type === 'swipe-down') {
          const vel = dy / dt;
          this.stage.style.background = '';
          if (dy > 110 || (dy > 40 && vel > 0.4)) {
            this.cb.onClose?.();
          } else {
            this.ty = 0;
            this.applyTransform(true, 1);
          }
        }
      }
    };

    this.stage.addEventListener('touchstart', this.onTouchStart, { passive: true });
    this.stage.addEventListener('touchmove', this.onTouchMove, { passive: true });
    this.stage.addEventListener('touchend', this.onTouchEnd, { passive: true });
    this.stage.addEventListener('touchcancel', this.onTouchEnd, { passive: true });
  }

  handleDoubleTap(clientX, clientY) {
    if (!this.isFitLike() || this.scale > 1.05) {
      this.setMode(this.autoFitMode(), true);
      return;
    }
    const nw = this.img.naturalWidth || 1;
    const dpr = window.devicePixelRatio || 1;
    const oneToOne = this.baseW ? (nw / dpr) / this.baseW : 2.5;
    const targetScale = Math.min(this.maxScale(), Math.max(2.2, oneToOne));

    const cx = this.vw / 2;
    const cy = this.vh / 2;
    this.tx = -(clientX - cx) * (targetScale - 1);
    this.ty = -(clientY - cy) * (targetScale - 1);
    this.scale = targetScale;
    this.mode = 'free';
    this.clampPosition();
    this.applyTransform(true);
    this.cb.onModeChange?.('free');
  }

  destroy() {
    clearTimeout(this.tapTimer);
    this.stage.removeEventListener('touchstart', this.onTouchStart);
    this.stage.removeEventListener('touchmove', this.onTouchMove);
    this.stage.removeEventListener('touchend', this.onTouchEnd);
    this.stage.removeEventListener('touchcancel', this.onTouchEnd);
  }
}
