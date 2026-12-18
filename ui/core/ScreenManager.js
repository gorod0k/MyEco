export class ScreenManager {
  constructor(hostEl, native) {
    this.hostEl = hostEl;
    this.native = native;
    this.screens = new Map();
    this.activeId = null;
    this.activeInstance = null;
    this.history = [];

    this.menuBackdrop = null;
    this.menuOpen = false;
    this.extraActions = [];
  }

  register({ id, title, icon, order = 50, mount, unmount }) {
    this.screens.set(id, { id, title, icon, order, mount, unmount });
  }

  registerMenuAction({ title, icon, onClick }) {
    this.extraActions.push({ title, icon, onClick });
  }

  activate(id, pushHistory = true) {
    const next = this.screens.get(id);
    if (!next) return;

    this.closeMenu();

    if (this.activeId === id) return;

    if (pushHistory && this.activeId) {
      if (this.history[this.history.length - 1] !== this.activeId) {
        this.history.push(this.activeId);
      }
    }

    if (this.activeInstance?.unmount) {
      try { this.activeInstance.unmount(); } catch (e) { console.error(e); }
    }

    this.activeId = id;
    this.activeInstance = next;
    this.hostEl.innerHTML = '';
    next.mount(this.hostEl);
  }

  goBack() {
    if (this.menuOpen) {
      this.closeMenu();
      return true;
    }
    if (this.history.length > 0) {
      const prev = this.history.pop();
      this.activate(prev, false);
      return true;
    }
    return false;
  }

  toggleMenu() {
    if (this.menuOpen) this.closeMenu();
    else this.openMenu();
  }

  openMenu() {
    if (this.menuOpen) return;
    this.menuOpen = true;
    this.native.call('system.setMenuActive', { active: true });

    const backdrop = document.createElement('div');
    backdrop.className = 'menu-backdrop';
    backdrop.onclick = (e) => {
      if (e.target === backdrop) this.closeMenu();
    };

    const panel = document.createElement('div');
    panel.className = 'dropdown-menu';

    const list = Array.from(this.screens.values()).sort((a, b) => a.order - b.order);
    list.forEach((scr) => {
      const btn = document.createElement('button');
      btn.className = 'dropdown-item' + (scr.id === this.activeId ? ' active' : '');
      btn.innerHTML = `<span>${scr.icon}</span><span>${scr.title}</span>`;
      btn.onclick = () => this.activate(scr.id, true);
      panel.appendChild(btn);
    });

    if (this.extraActions.length > 0) {
      const sep = document.createElement('div');
      sep.className = 'dropdown-sep';
      panel.appendChild(sep);

      this.extraActions.forEach((act) => {
        const btn = document.createElement('button');
        btn.className = 'dropdown-item';
        btn.innerHTML = `<span>${act.icon}</span><span>${act.title}</span>`;
        btn.onclick = () => {
          this.closeMenu();
          act.onClick();
        };
        panel.appendChild(btn);
      });
    }

    backdrop.appendChild(panel);
    document.body.appendChild(backdrop);
    this.menuBackdrop = backdrop;
  }

  closeMenu() {
    if (!this.menuOpen) return;
    this.menuOpen = false;
    this.menuBackdrop?.remove();
    this.menuBackdrop = null;
    this.native.call('system.setMenuActive', { active: false });
  }
}
