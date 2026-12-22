// MutationObserver for drawn nodes. Real nodes go to the browser's own.

import { CElement, CNode, treeHooks } from './dom';

interface VRecord { type: MutationRecordType; target: CNode; addedNodes: CNode[]; removedNodes: CNode[]; previousSibling: CNode | null; nextSibling: CNode | null; attributeName: string | null; attributeNamespace: null; oldValue: string | null }
const live = new Set<VMutationObserver>();
let Native: typeof MutationObserver;

class VMutationObserver {
  private cb: MutationCallback;
  private native: MutationObserver | null = null;
  targets = new Map<CNode, MutationObserverInit>();
  private queue: VRecord[] = [];
  constructor(cb: MutationCallback) { this.cb = cb; }
  observe(t: Node | CNode, o: MutationObserverInit = {}) {
    if (!(t instanceof CNode)) { (this.native ??= new Native(this.cb)).observe(t, o); return; }
    this.targets.set(t, o); live.add(this); hook();
  }
  disconnect() { this.native?.disconnect(); this.targets.clear(); this.queue = []; live.delete(this); hook(); }
  takeRecords() { const q = this.queue; this.queue = []; return [...q as unknown as MutationRecord[], ...this.native?.takeRecords() ?? []]; }
  offer(r: VRecord) {
    for (const [t, o] of this.targets) {
      if (r.target !== t && !(o.subtree && t.contains(r.target))) continue;
      if (r.type === 'childList' ? !o.childList : r.type === 'characterData' ? !(o.characterData ?? o.characterDataOldValue) : !(o.attributes ?? (o.attributeFilter || o.attributeOldValue))) continue;
      if (r.type === 'attributes' && o.attributeFilter && !o.attributeFilter.includes(r.attributeName!)) continue;
      if (!this.queue.length) queueMicrotask(() => {
        if (!this.queue.length) return;
        const q = this.queue; this.queue = [];
        this.cb.call(this as unknown as MutationObserver, q as unknown as MutationRecord[], this as unknown as MutationObserver);
      });
      this.queue.push(r);
      return;
    }
  }
}
const offer = (r: Partial<VRecord> & { type: MutationRecordType; target: CNode }) => {
  const full: VRecord = { addedNodes: [], removedNodes: [], previousSibling: null, nextSibling: null, attributeName: null, attributeNamespace: null, oldValue: null, ...r };
  for (const o of [...live]) o.offer(full);
};
/** (Nothing is reported while nobody observes a drawn node.) */
function hook() {
  if (!live.size) { treeHooks.child = treeHooks.attr = treeHooks.text = undefined; return; }
  treeHooks.child = (target, added, removed, previousSibling, nextSibling) => offer({ type: 'childList', target, addedNodes: added ? [added] : [], removedNodes: removed ? [removed] : [], previousSibling, nextSibling });
  treeHooks.attr = (target: CElement, attributeName, oldValue) => offer({ type: 'attributes', target, attributeName, oldValue });
  treeHooks.text = (target, oldValue) => offer({ type: 'characterData', target, oldValue });
}
export function installMutationObserver() {
  Native = window.MutationObserver;
  Object.defineProperty(window, 'MutationObserver', { configurable: true, writable: true, value: VMutationObserver });
}
