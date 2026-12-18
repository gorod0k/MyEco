export class Store {
  constructor(initialState) {
    this.state = initialState;
    this.subs = new Set();
  }

  get() {
    return this.state;
  }

  set(patch) {
    this.state = typeof patch === 'function'
      ? { ...this.state, ...patch(this.state) }
      : { ...this.state, ...patch };
    for (const fn of this.subs) fn(this.state);
  }

  subscribe(fn) {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }
}
