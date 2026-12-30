# Constant-time steps, pluggable snapshot storage, and a React hook (`useUndoable`)

## Why

Wiring this engine into a React app takes the same 60-odd lines each time. One existing consumer, an app with a form-like config, does it by hand:
- a 250 ms debounce, so a run of field edits becomes one undo step;
- an equality check (stable JSON) that skips appending when nothing changed;
- a ref holding the latest log, so the ⌘Z handlers stay stable;
- undo and redo that apply the restored snapshot back to the app's state;
- a "flush" that appends a pending (not yet debounced) edit before saving or restoring.

A second consumer is coming: tk-gradient's ramp editor ([hudcostreets/tk]), used by [hudcostreets/path] for its year colors. A third is plausible: undo over a page's URL state, without taking over the browser's Back button. That's enough to factor the wiring into a hook.

The engine itself should also stop deriving the timeline's tip by scanning. Today every operation runs several O(n) passes (`nextId`, `nextMarker`, `topActiveEvent`, `topRedoableEvent`, `canUndo`'s `filter`) and copies the log (`map`). Measured on the current `dist` (Node, M3):

| events | undo or redo | append | building it, one append at a time |
|---|---|---|---|
| 100 | 5 µs | 5 µs | under 1 ms |
| 1,000 | 12 µs | 17 µs | 8 ms |
| 10,000 | 103 µs | 151 µs | 765 ms |

At undo scale that is not slow. But each step costs time proportional to the whole history, and building a history costs O(n²). Neither is needed: the tip can be kept in an index instead of recomputed.

Snapshot storage matters less in memory than it looks. Apps update state immutably, so consecutive snapshots share their unchanged parts by reference, and n snapshots cost roughly the parts that changed. Sharing is lost when a log is serialized: JSON writes each snapshot in full, and the existing consumer rewrites its whole log to `sessionStorage` on every step. Persistence is where storing deltas, or capping the log, pays off. The storage should be pluggable, with references as the default.

## Goals

1. Undo, redo and append take O(1) time, amortized, at any history length. `restoreTo` takes O(1) plus one snapshot read.
2. Snapshots live in a pluggable `SnapshotStore<T>`. The default keeps references in a `Map`. A delta store, with keyframes, can be added without changing the engine.
3. An optional cap on the number of events kept. Labeled events (named versions) are never dropped.
4. `undo-redo-versions/react` exports `useUndoable(value, setValue, options)`, which wraps any controlled value. It groups changes into steps by explicit gestures, with a debounce as the fallback.
5. Logs persisted in today's format (`HistoryEvent<T>[]`) still load, and the engine writes that format.

Non-goals: key bindings (apps bind ⌘Z with their own system; see "Keys" below), and a built-in diff algorithm (a delta store takes the app's own diff and patch functions).

## Phase 1: the engine

### Shape

Today's semantics stay: undo marks an event, a new edit marks the redo branch abandoned, restore appends. Only the representation changes: a `Timeline<T>` keeps the event metadata plus two stacks, so the tip is read, not searched for.

```ts
export interface EventMeta {
  id: number
  ts: string
  kind: string
  undoneAt: number | null
  abandonedAt: number | null
  label?: string
}

/** The persisted form: today's `HistoryEvent<T>`, a snapshot inline */
export interface HistoryEvent<T> extends EventMeta { snapshot: T }

export interface SnapshotStore<T> {
  /** `prev`: the id of the event before this one, for stores that keep deltas */
  put(id: number, snapshot: T, prev: number | undefined): void
  get(id: number): T
  delete(id: number): void
}

/** References in a `Map`: the default */
export function refStore<T>(): SnapshotStore<T>

export interface TimelineOptions<T> {
  store?: SnapshotStore<T>
  /** Keep at most this many events: the oldest unlabeled ones go first. Default: keep all */
  limit?: number
}

export class Timeline<T> {
  static create<T>(snapshot: T, options?: TimelineOptions<T>, kind?: string, label?: string): Timeline<T>
  /** One pass over a persisted log, rebuilding the stacks */
  static from<T>(log: readonly HistoryEvent<T>[], options?: TimelineOptions<T>): Timeline<T>

  get current(): T
  get top(): EventMeta
  get canUndo(): boolean
  get canRedo(): boolean
  /** Bumps on every change, for `useSyncExternalStore` */
  get version(): number

  append(snapshot: T, kind?: string, label?: string): void
  /** Returns the new current snapshot, or `undefined` if there was nothing to undo */
  undo(): T | undefined
  redo(): T | undefined
  restoreTo(id: number, label?: string): T | undefined

  events(): readonly EventMeta[]
  snapshot(id: number): T
  toJSON(): HistoryEvent<T>[]
  subscribe(listener: () => void): () => void
}
```

### Indexes

- `active: number[]`: ids of events neither undone nor abandoned, oldest first. The top is the last one.
- `redo: number[]`: ids of undone events that aren't abandoned, most recently undone last.
- `byId: Map<number, EventMeta>`, `nextId`, `nextMarker`.

Each operation:
- `undo`: pop `active`, mark it undone, push it on `redo`.
- `redo`: pop `redo`, clear its mark, push it on `active`. Redo is LIFO, as it is today, so `active` stays in id order.
- `append`: mark every event in `redo` abandoned, empty `redo`, then push the new event. Each event is abandoned at most once, so this is O(1) amortized.
- `from(log)`: `active` is the active events sorted by id. `redo` is the undone, non-abandoned events sorted by `undoneAt`.

`canUndo` is `active.length >= 2`, as today.

### Mutable, behind a version

A class with mutable internals is the simplest way to get constant time. Keeping the API pure would need persistent data structures, since copying an array is itself O(n). React reads a `Timeline` through `subscribe` and `version`. The pure functions (`createHistory`, `appendEvent`, …) go away. This is a breaking change, but the package is pre-1.0 and its only consumer pins it by SHA, so that consumer migrates in the same pass (Phase 3). If keeping them is cheap, they could stay as wrappers that build a `Timeline`, apply the operation and return `toJSON()`. That's the implementer's call. They'd be O(n) per call, as now.

### Limits

With `limit`, an append that takes the log past it drops the oldest unlabeled events. Abandoned ones go first, then the oldest active ones. Their snapshots are removed with `store.delete`. Undo stops at the oldest event still standing. `from` must accept a log whose first event isn't an `origin`.

### A delta store, later

Not in this phase. The store interface takes `prev` so that a store can keep deltas:
- `deltaStore({ diff, apply, every })` keeps a full snapshot every `every` events and patches between them.
- `get(id)` applies at most `every - 1` patches.
- `diff` and `apply` come from the app (for example immer's patches or jsondiffpatch), so the package stays dependency-free.

Build it when a consumer's persisted logs get large enough to matter. Persisting deltas also needs the store to own its serialized form. Design that then.

### Tests

Exact-equality assertions:
- Port today's tests (`createHistory` through `restoreTo`, the redo cliff, restore appending) to `Timeline`. Compare `events()` against literal lists, as `projAll` does now.
- Round trip: for each scenario, `Timeline.from(t.toJSON())` has the same `events()`, `current`, `canUndo` and `canRedo`, and the same results for the next undo, redo and append.
- Loading a log written by today's engine (a literal JSON fixture) gives the timeline you'd expect.
- `limit`: append past the limit, and check which ids remain, that labeled events stay, and that undo stops at the oldest remaining event. Check `store.delete` calls through a recording store.
- A store that records its calls: `put` gets `prev` set to the previous event's id.

Also add a benchmark script (`bench/`, run on demand, not in CI) that prints the table above for the new engine. Undo, redo and append should stay flat from 100 to 100,000 events.

## Phase 2: `undo-redo-versions/react`

A subpath export, so the core stays React-free. `react` is an optional peer dependency (`peerDependenciesMeta`).

```ts
export interface UndoableOptions<T> {
  /** Default `Object.is`. For objects rebuilt on each render, pass a structural compare */
  equals?: (a: T, b: T) => boolean
  /** ms. Changes outside a gesture become one step once this long passes without another. 0: every change is a step.
   *  Default 250 */
  debounce?: number
  /** A log to resume, e.g. one loaded from storage. Default: a fresh one starting at `value` */
  initial?: readonly HistoryEvent<T>[] | Timeline<T>
  /** Called after each step, undo, redo or restore, e.g. to persist the log */
  onChange?: (timeline: Timeline<T>) => void
  store?: SnapshotStore<T>
  limit?: number
}

export interface Undoable<T> {
  undo: () => void
  redo: () => void
  canUndo: boolean
  canRedo: boolean
  /** Bracket a gesture (a drag, a held key, a color picker open to closed): its changes become one step. Nests */
  gesture: (phase: 'start' | 'end') => void
  /** Commit a pending change now, before saving, sharing or restoring */
  flush: () => void
  /** Start over from `value` (default: the current one), e.g. after loading another document */
  reset: (value?: T) => void
  restoreTo: (id: number) => void
  timeline: Timeline<T>
}

export function useUndoable<T>(value: T, setValue: (v: T) => void, options?: UndoableOptions<T>): Undoable<T>
```

### Behavior

- **It watches `value`; it doesn't wrap `onChange`.** That way it works with any source of state, whether `useState`, URL params or an external store, and it sees changes made outside the wrapped control too. When undo or redo calls `setValue(snapshot)`, the next `value` will equal that snapshot (by `equals`). The hook treats it as its own echo, not an edit.
- **Outside a gesture**, a change starts a pending step. The step is committed after `debounce` ms without another change, as long as its value differs from the top's.
- **Inside a gesture**, changes don't commit. When the outermost gesture ends, the latest value is committed as one step, if it differs from the value at the gesture's start. A gesture that never ends (the component unmounts mid-drag) is committed on unmount.
- **`undo` and `redo` flush first**, then move and call `setValue`. So ⌘Z within the debounce window undoes the edit just made, not the one before it.
- **Changes from outside the user**, such as a Back navigation that changes the URL, are recorded as steps. Apps that consider them a new context call `reset`.
- The returned functions are stable across renders. `canUndo` and `canRedo` re-render through `useSyncExternalStore` on the timeline.
- StrictMode-safe: double-invoked effects must not append twice or leak timers.

### Keys

The hook binds no keys, since apps have their own key systems. The README gets two short recipes:
- use-kbd `useActions`, with `meta+z` / `ctrl+z` for undo and `meta+shift+z` / `ctrl+shift+z` for redo;
- a plain `keydown` listener.

Both should skip when focus is in a text field, whose native undo should win.

### Tests

Use `@testing-library/react` with happy-dom, and fake timers for the debounce. Use exact equality on `timeline.events()` mapped to `[kind, snapshot]` pairs.
- Three changes inside `gesture('start')` … `gesture('end')` make one step. Nested gestures commit once, at the outermost end.
- Three changes 100 ms apart, with `debounce: 250`, make one step. Two changes 300 ms apart make two.
- `debounce: 0`: every distinct change is a step, and a change back to the top's value (by `equals`) is not.
- `undo` calls `setValue` with the previous snapshot. The re-render carrying that value appends nothing.
- `undo` within the debounce window commits the pending change, then undoes it, so `canRedo` is true and redo brings it back.
- `reset` leaves one event, with `canUndo` false.
- `initial` from a persisted log resumes with the same `canUndo` and `canRedo`.
- `onChange` fires once per step, undo, redo and restore.

## Phase 3: consumers (in their own repos, after this lands)

- The existing consumer moves from the pure functions to `useUndoable`, with its debounce and structural `equals`. Its stored logs still load, through `Timeline.from` (Goal 5). Its version panel reads `timeline.events()`.
- tk-gradient: `hudcostreets/tk` `specs/gradient-undo.md` adds `onGesture` and an `undo` prop to `GradientEditor`. Its consumers pass `onGesture={h.gesture}` and `undo={h}`.

## Done when

- Phases 1 and 2 are released on the `dist` branch, with a README covering `Timeline`, stores, limits, the hook and the key recipes.
- Benchmark: undo, redo and append are flat (within 2×) from 100 to 100,000 events.
- Consumers are told the dist SHA.

[hudcostreets/tk]: https://github.com/hudcostreets/tk
[hudcostreets/path]: https://github.com/hudcostreets/path

## Outcome (2026-12-29)

Phases 1 and 2 are built, as version 0.2.0: `src/timeline.ts`, `src/store.ts` and `src/react.ts`, with 99 tests. The pure functions are gone, with no wrappers. Phase 3 is the consumers'.

Where it differs from the spec, or adds to it:

- **A gesture is committed 50 ms after its end, not at it.** The last `pointermove`'s value often hasn't rendered when `pointerup` arrives, and a handler can set the final value and end the gesture together. In Chromium, 20 drags committed at their ends made 25 to 32 steps, on React 18 and 19 both. With the 50 ms they made 20. Undo, redo, `flush`, another gesture and unmounting commit at once. The cost: an edit made in the same handler, just after ending a gesture (tk-gradient's `finish(); onChange(…)`), joins that gesture's step if the gesture had changed anything.
- **`load(log)`**, on `Timeline` and the hook, switches to another log and sets its current value. mortgage-viz needs it to open a saved schedule with that schedule's history, which `reset(value)` can't do. `Timeline.reset` is new too, so `reset` keeps the same `Timeline`.
- **`canUndo` and `canRedo` count a pending change**, since `undo` commits it and then undoes it. Otherwise ↶ would be disabled for the first 250 ms after the first edit, and tk-gradient, which checks `canUndo` before calling `undo`, would ignore ⌘Z.
- **`onChange` also fires on `reset` and `load`.** Otherwise a persisted log would stay the previous document's until the next edit.
- **`restoreTo`'s default label (`Restored #3`) doesn't protect an event from `limit`.** By the letter of the spec, every restore would be kept forever.
- **Abandoned events are dropped longest-abandoned first**, not lowest id first: that's what takes constant time, and it matches how stale they are. The current event is never dropped. `Timeline.from` and `load` don't trim: the next append does.
- **`setValue` can be slower than repeated undos** (a router's transition, say). The hook keeps the snapshots it has sent but not yet seen rendered, so an earlier undo's value arriving after a later undo isn't taken for an edit.
- **The stacks are linked lists of entries**, not arrays of ids, so `limit` can drop an event from the middle in constant time. Event metadata is replaced rather than mutated, so it can be compared by reference. The next op-marker is read off the stacks, so it's the same after a reload.
- `from` and `load` reject a log with nothing current, or with ids out of order.

Checked:
- 60,000 random operations gave the same logs as 0.1.0's engine, op-markers included. `limit` matched a naive model over as many.
- The hook's tests pass on React 18 and 19.
- In Chromium, on both: drags, ⌘Z and ⇧⌘Z through the README's listener, ⌘Z left alone in text fields, and ⌘Z right after a drag undoing that drag.
- `pnpm bench`: see the README's table.
