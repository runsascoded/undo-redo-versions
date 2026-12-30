'use strict';

var chunkTE6RRZSN_cjs = require('./chunk-TE6RRZSN.cjs');
var react = require('react');

var GESTURE_GRACE = 50;
var Recorder = class {
  constructor(value, setValue, options) {
    this.setValue = setValue;
    this.options = options;
    /** Snapshots passed to `setValue` that haven't come back as the rendered value yet, oldest first */
    this.echoes = [];
    /** How many gestures are open */
    this.depth = 0;
    this.listeners = /* @__PURE__ */ new Set();
    /** Differs whenever there's something new to render */
    this.state = () => this.timeline.version * 2 + (this.pending ? 1 : 0);
    this.subscribe = (listener) => {
      const unsubscribe = this.timeline.subscribe(listener);
      this.listeners.add(listener);
      return () => {
        unsubscribe();
        this.listeners.delete(listener);
      };
    };
    /** The component is unmounting (or StrictMode is pretending to, so this has to leave it usable). */
    this.dispose = () => {
      this.flush();
      this.depth = 0;
    };
    this.gesture = (phase) => {
      if (phase === "start") {
        if (this.depth === 0) this.flush();
        this.depth++;
      } else if (this.depth > 0 && --this.depth === 0 && this.pending) {
        this.schedule(GESTURE_GRACE);
      }
    };
    this.flush = () => {
      const { pending } = this;
      this.cancel();
      if (!pending) return;
      this.timeline.append(pending.value);
      this.changed();
    };
    this.undo = () => {
      this.flush();
      if (!this.timeline.canUndo) return;
      this.timeline.undo();
      this.apply();
    };
    this.redo = () => {
      this.flush();
      if (!this.timeline.canRedo) return;
      this.timeline.redo();
      this.apply();
    };
    this.restoreTo = (id) => {
      this.flush();
      const { version } = this.timeline;
      this.timeline.restoreTo(id);
      if (this.timeline.version !== version) this.apply();
    };
    this.reset = (...args) => {
      const value = args.length ? args[0] : this.pending ? this.pending.value : this.timeline.current;
      this.cancel();
      this.timeline.reset(value);
      this.changed();
    };
    this.load = (log) => {
      this.timeline.load(log);
      this.cancel();
      this.apply();
    };
    const { initial, store, limit } = options;
    this.timeline = initial === void 0 ? chunkTE6RRZSN_cjs.Timeline.create(value, { store, limit }) : Array.isArray(initial) ? chunkTE6RRZSN_cjs.Timeline.from(initial, { store, limit }) : initial;
    this.seen = this.timeline.current;
  }
  get canUndo() {
    return this.timeline.canUndo || this.pending !== void 0;
  }
  get canRedo() {
    return this.timeline.canRedo && this.pending === void 0;
  }
  configure(setValue, options) {
    this.setValue = setValue;
    this.options = options;
  }
  /** `value` has rendered. */
  observe(value) {
    if (this.same(value, this.timeline.current)) {
      this.seen = value;
      this.echoes = [];
      this.cancel();
      return;
    }
    if (this.same(value, this.seen)) return;
    this.seen = value;
    const echo = this.echoes.findIndex((e) => this.same(e, value));
    if (echo >= 0) {
      this.echoes = this.echoes.slice(echo + 1);
      return;
    }
    this.echoes = [];
    this.setPending({ value });
    if (this.depth === 0) this.schedule(this.options.debounce ?? 250);
  }
  /** Send the timeline's current snapshot to the app. */
  apply() {
    const { current } = this.timeline;
    this.echoes.push(current);
    this.setValue(current);
    this.changed();
  }
  changed() {
    this.options.onChange?.(this.timeline);
  }
  same(a, b) {
    return (this.options.equals ?? Object.is)(a, b);
  }
  /** Commit the pending change in `ms`, unless another comes first. */
  schedule(ms) {
    clearTimeout(this.timer);
    if (ms > 0) this.timer = setTimeout(this.flush, ms);
    else this.flush();
  }
  /** Forget the pending change, if any. */
  cancel() {
    clearTimeout(this.timer);
    this.setPending(void 0);
  }
  setPending(pending) {
    const flipped = pending === void 0 !== (this.pending === void 0);
    this.pending = pending;
    if (flipped) for (const listener of this.listeners) listener();
  }
};
var useCommitEffect = typeof window === "undefined" ? react.useEffect : react.useLayoutEffect;
function useUndoable(value, setValue, options = {}) {
  const [recorder] = react.useState(() => new Recorder(value, setValue, options));
  const state = react.useSyncExternalStore(recorder.subscribe, recorder.state, recorder.state);
  useCommitEffect(() => {
    recorder.configure(setValue, options);
  });
  useCommitEffect(() => {
    recorder.observe(value);
  }, [recorder, value, state]);
  useCommitEffect(() => recorder.dispose, [recorder]);
  return react.useMemo(() => {
    const { undo, redo, canUndo, canRedo, gesture, flush, reset, load, restoreTo, timeline } = recorder;
    return { undo, redo, canUndo, canRedo, gesture, flush, reset, load, restoreTo, timeline };
  }, [recorder, state]);
}

exports.useUndoable = useUndoable;
//# sourceMappingURL=react.cjs.map
//# sourceMappingURL=react.cjs.map