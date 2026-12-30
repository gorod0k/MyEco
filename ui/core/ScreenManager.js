export class ScreenManager {
  constructor(hostEl, native, events) {
    this.hostEl = hostEl;
    this.native = native;
    this.events = events;
    this.screens = new Map();
    this.actions = new Map();
    this.activeId = null;
    this.activeInstance = null;
    this.history = [];

    window.addEventListener('system:activate-screen', (ev) => {
      const id = ev.detail?.id;
      if (id) this.activate(id, true);
    });

    window.addEventListener('system:menu-action', (ev) => {
      const id = ev.detail?.id;
      const act = this.actions.get(id);
      if (act?.onClick) act.onClick();
    });
  }

  register(options) {
    const { id, title, icon, order = 50, kind = "screen", url = "", darkMode = false, desktopUa = false, webviewOptions = {}, mount, unmount } = options;
    const isDesktop = Boolean(desktopUa || webviewOptions.desktopUa);
    this.screens.set(id, { ...options, order, kind, url, darkMode, desktopUa: isDesktop, webviewOptions, mount, unmount });
  }

  updateScreenOptions(id, patch) {
    const scr = this.screens.get(id);
    if (!scr) return;
    Object.assign(scr, patch);
    this.syncMenu();
  }

  registerMenuAction({ id, title, icon, order = 100, onClick }) {
    const key = id || `act_${this.actions.size + 1}`;
    this.actions.set(key, { id: key, title, icon, order, onClick });
  }

  syncMenu() {
    const screenList = Array.from(this.screens.values())
      .sort((a, b) => a.order - b.order)
      .map((s) => ({
        id: s.id,
        title: s.title,
        icon: s.icon || '',
        kind: s.kind,
        tabId: s.id,
        url: s.url || '',
        darkMode: Boolean(s.darkMode),
        desktopUa: Boolean(s.desktopUa || s.webviewOptions?.desktopUa),
        options: s.webviewOptions || {},
        optionsJson: s.webviewOptions ? JSON.stringify(s.webviewOptions) : ''
      }));

    const actionList = Array.from(this.actions.values())
      .sort((a, b) => a.order - b.order)
      .map((a, idx) => ({
        id: a.id,
        title: a.title,
        icon: a.icon || '',
        kind: a.id === 'reload_ui' ? 'reload' : 'action',
        separatorBefore: idx === 0 && screenList.length > 0
      }));

    this.native.call('system.setMenuItems', {
      items: [...screenList, ...actionList],
      activeId: this.activeId || ''
    });
  }

  activate(id, pushHistory = true) {
    const next = this.screens.get(id);
    if (!next) return;

    const prevId = this.activeId;

    if (next.kind === "webview") {
      this.events?.emit("screen:changed", { from: prevId, to: id, kind: "webview" });
      this.native.call("webview.open", {
        id: next.id,
        url: next.url,
        hidden: false,
        darkMode: Boolean(next.darkMode),
        desktopUa: Boolean(next.desktopUa || next.webviewOptions?.desktopUa),
        options: next.webviewOptions || {}
      });
      return;
    }

    this.native.call('webview.show', { id: 'core' });

    if (this.activeId === id) {
      this.native.call('system.setActiveMenuId', { activeId: id });
      return;
    }

    this.events?.emit('screen:changed', { from: prevId, to: id, kind: 'screen' });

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
    next.mount?.(this.hostEl);
    this.native.call('system.setActiveMenuId', { activeId: id });
  }

  goBack() {
    if (this.history.length > 0) {
      const prev = this.history.pop();
      this.activate(prev, false);
      return true;
    }
    return false;
  }
}
