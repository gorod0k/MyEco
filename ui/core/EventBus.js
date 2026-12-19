export class EventBus {
  constructor() {
    this.listeners = new Map();
  }

  on(event, fn, priority = 50) {
    if (!this.listeners.has(event)) this.listeners.set(event, []);
    const arr = this.listeners.get(event);
    arr.push({ fn, priority });
    arr.sort((a, b) => b.priority - a.priority);
    return () => this.off(event, fn);
  }

  off(event, fn) {
    const arr = this.listeners.get(event);
    if (!arr) return;
    this.listeners.set(event, arr.filter((x) => x.fn !== fn));
  }

  emit(event, payload) {
    const arr = this.listeners.get(event);
    if (!arr) return;
    for (const { fn } of [...arr]) {
      try {
        fn(payload);
      } catch (err) {
        console.error(`[EventBus:${event}]`, err);
      }
    }
  }
}
