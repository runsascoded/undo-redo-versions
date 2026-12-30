'use strict';

// src/store.ts
function refStore() {
  const snapshots = /* @__PURE__ */ new Map();
  return {
    put: (id, snapshot) => {
      snapshots.set(id, snapshot);
    },
    get: (id) => {
      const snapshot = snapshots.get(id);
      if (snapshot === void 0 && !snapshots.has(id)) throw new RangeError(`no snapshot for event #${id}`);
      return snapshot;
    },
    delete: (id) => {
      snapshots.delete(id);
    }
  };
}

// src/timeline.ts
var { max } = Math;
var defaultRestoreLabel = (id) => `Restored #${id}`;
var isPinned = ({ kind, label }) => label !== void 0 && !(kind === "restore" && /^Restored #\d+$/.test(label));
var Stack = class {
  push(entry) {
    entry.below = this.top;
    entry.above = void 0;
    if (this.top) this.top.above = entry;
    this.top = entry;
    if (!entry.pinned) this.oldestUnpinned ?? (this.oldestUnpinned = entry);
  }
  pop() {
    const entry = this.top;
    if (!entry) return void 0;
    this.top = entry.below;
    if (this.top) this.top.above = void 0;
    if (entry === this.oldestUnpinned) this.oldestUnpinned = void 0;
    return entry;
  }
  dropOldest() {
    const entry = this.oldestUnpinned;
    if (!entry) return void 0;
    if (entry.below) entry.below.above = entry.above;
    if (entry.above) entry.above.below = entry.below;
    else this.top = entry.below;
    let next = entry.above;
    while (next?.pinned) next = next.above;
    this.oldestUnpinned = next;
    return entry;
  }
};
function assertLoadable(log) {
  log.forEach(({ id }, i) => {
    if (i > 0 && id <= log[i - 1].id) throw new Error(`event ids must increase: #${id} follows #${log[i - 1].id}`);
  });
  if (!log.some((e) => e.undoneAt === null && e.abandonedAt === null)) {
    throw new Error("a log needs at least one active event");
  }
}
var Timeline = class _Timeline {
  constructor({ store = refStore(), limit = Infinity } = {}) {
    this.log = /* @__PURE__ */ new Map();
    /** The top is the current event */
    this.active = new Stack();
    /** Undone, not abandoned; the top was undone last */
    this.redoable = new Stack();
    /** The top was abandoned last */
    this.abandoned = new Stack();
    this.lastId = 0;
    this.changes = 0;
    this.listeners = /* @__PURE__ */ new Set();
    /** Call `listener` after each change. Returns the unsubscribe function. Bound, so it can be passed around. */
    this.subscribe = (listener) => {
      const subscription = { notify: listener };
      this.listeners.add(subscription);
      return () => {
        this.listeners.delete(subscription);
      };
    };
    if (!(limit >= 1)) throw new RangeError(`limit must be at least 1: ${limit}`);
    this.store = store;
    this.limit = limit;
  }
  /** A fresh timeline: one event, holding the initial snapshot. */
  static create(snapshot, options, kind = "origin", label) {
    const timeline = new _Timeline(options);
    timeline.active.push(timeline.add(kind, snapshot, label));
    return timeline;
  }
  /** Resume a persisted log. It can start with any event, not just an `origin`. */
  static from(log, options) {
    assertLoadable(log);
    const timeline = new _Timeline(options);
    timeline.fill(log);
    return timeline;
  }
  get current() {
    return this.store.get(this.top.id);
  }
  /** The current event: the newest one that's neither undone nor abandoned. */
  get top() {
    return this.active.top.meta;
  }
  /** Whether an undo would leave at least one active event standing. */
  get canUndo() {
    return this.active.top.below !== void 0;
  }
  get canRedo() {
    return this.redoable.top !== void 0;
  }
  /** Bumps on every change, for `useSyncExternalStore`. */
  get version() {
    return this.changes;
  }
  /** Append an event, and make it current. Events sitting undone are marked abandoned, but kept in the log. */
  append(snapshot, kind = "edit", label) {
    const entry = this.add(kind, snapshot, label);
    const abandonedAt = this.nextMarker;
    for (let e = this.redoable.pop(); e; e = this.redoable.pop()) {
      e.meta = { ...e.meta, abandonedAt };
      this.abandoned.push(e);
    }
    this.active.push(entry);
    this.trim();
    this.changed();
  }
  /** Mark the current event undone; the one before it becomes current. Returns its snapshot, or `undefined` if there was nothing to undo. */
  undo() {
    if (!this.canUndo) return void 0;
    const undoneAt = this.nextMarker;
    const entry = this.active.pop();
    entry.meta = { ...entry.meta, undoneAt };
    this.redoable.push(entry);
    this.changed();
    return this.current;
  }
  /** Bring back the event undone last. Returns its snapshot, or `undefined` if there was nothing to redo. */
  redo() {
    const entry = this.redoable.pop();
    if (!entry) return void 0;
    entry.meta = { ...entry.meta, undoneAt: null };
    this.active.push(entry);
    this.changed();
    return this.current;
  }
  /**
   * Jump to a past event (undone and abandoned ones included), by appending a `restore` event with its snapshot. Returns
   * that snapshot, or `undefined` if the log has no such event.
   */
  restoreTo(id, label = defaultRestoreLabel(id)) {
    if (!this.log.has(id)) return void 0;
    const snapshot = this.store.get(id);
    this.append(snapshot, "restore", label);
    return snapshot;
  }
  /** Start over in place, with one event. */
  reset(snapshot, kind = "origin", label) {
    this.clear();
    this.active.push(this.add(kind, snapshot, label));
    this.changed();
  }
  /** Replace the log in place with a persisted one. */
  load(log) {
    assertLoadable(log);
    this.clear();
    this.fill(log);
    this.changed();
  }
  /** The whole log, oldest first. The same array until the next change. */
  events() {
    return this.metas ?? (this.metas = Array.from(this.log.values(), (e) => e.meta));
  }
  snapshot(id) {
    if (!this.log.has(id)) throw new RangeError(`no event #${id}`);
    return this.store.get(id);
  }
  /** The persisted form, for `Timeline.from`. */
  toJSON() {
    return this.events().map(({ id, ts, kind, ...rest }) => ({ id, ts, kind, snapshot: this.store.get(id), ...rest }));
  }
  /** One past every marker in the log: a stack's top holds its highest. */
  get nextMarker() {
    return max(this.redoable.top?.meta.undoneAt ?? 0, this.abandoned.top?.meta.abandonedAt ?? 0) + 1;
  }
  /** Log a new event; the caller puts it in a stack. */
  add(kind, snapshot, label) {
    return this.record({
      id: this.lastId + 1,
      ts: (/* @__PURE__ */ new Date()).toISOString(),
      kind,
      undoneAt: null,
      abandonedAt: null,
      ...label !== void 0 ? { label } : {}
    }, snapshot);
  }
  record(meta, snapshot) {
    const { id } = meta;
    this.store.put(id, snapshot, this.log.size ? this.lastId : void 0);
    const entry = { meta, pinned: isPinned(meta), below: void 0, above: void 0 };
    this.log.set(id, entry);
    this.lastId = id;
    return entry;
  }
  fill(log) {
    const undone = [];
    const abandoned = [];
    for (const { snapshot, ...meta } of log) {
      const entry = this.record(meta, snapshot);
      if (meta.abandonedAt !== null) abandoned.push(entry);
      else if (meta.undoneAt !== null) undone.push(entry);
      else this.active.push(entry);
    }
    undone.sort((a, b) => a.meta.undoneAt - b.meta.undoneAt).forEach((e) => this.redoable.push(e));
    abandoned.sort((a, b) => a.meta.abandonedAt - b.meta.abandonedAt).forEach((e) => this.abandoned.push(e));
  }
  clear() {
    for (const id of this.log.keys()) this.store.delete(id);
    this.log.clear();
    this.active = new Stack();
    this.redoable = new Stack();
    this.abandoned = new Stack();
    this.lastId = 0;
  }
  /** Runs just after an append, so nothing is redoable. */
  trim() {
    const { log, active, abandoned } = this;
    while (log.size > this.limit) {
      const entry = abandoned.dropOldest() ?? (active.oldestUnpinned === active.top ? void 0 : active.dropOldest());
      if (!entry) return;
      const { id } = entry.meta;
      log.delete(id);
      this.store.delete(id);
    }
  }
  changed() {
    this.changes++;
    this.metas = void 0;
    for (const { notify } of this.listeners) notify();
  }
};

exports.Timeline = Timeline;
exports.refStore = refStore;
//# sourceMappingURL=chunk-TE6RRZSN.cjs.map
//# sourceMappingURL=chunk-TE6RRZSN.cjs.map