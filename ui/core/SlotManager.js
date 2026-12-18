export class SlotManager {
  constructor() {
    this.slots = new Map();
  }

  register(slotName, renderer, order = 10) {
    if (!this.slots.has(slotName)) this.slots.set(slotName, []);
    this.slots.get(slotName).push({ renderer, order });
    this.slots.get(slotName).sort((a, b) => a.order - b.order);
  }

  renderInto(slotName, container, context = {}) {
    if (!container) return;
    container.innerHTML = '';
    const entries = this.slots.get(slotName);
    if (!entries) return;
    for (const { renderer } of entries) {
      try {
        const node = renderer(context);
        if (node instanceof Node) container.appendChild(node);
      } catch (err) {
        console.error(`[Slot:${slotName}]`, err);
      }
    }
  }
}
