# undo-redo-versions

Generic undo/redo + version history: a log of events over snapshots of any type `T`, and a React hook that keeps one for any controlled value.

Undo/redo and version history are two views of **one log**:

- **undo / redo** move the log's tip
- **restore** jumps to any past event, by *appending* a new event, never rewinding

Undo marks an event (doesn't delete it), and an edit made while events sit undone marks that redo branch *abandoned* (doesn't truncate it). So the full history is always recoverable, and a version panel is just the log rendered as a timeline. Only a [`limit`](#limits) ever removes events.

- [`Timeline`](#timeline): the engine. No dependencies
- [`useUndoable`](#react-useundoable): the React hook, at `undo-redo-versions/react`

## `Timeline`

```ts
import { Timeline } from 'undo-redo-versions'

const t = Timeline.create({ count: 0 })
t.append({ count: 1 })
t.append({ count: 2 })
t.current            // { count: 2 }

t.undo()             // { count: 1 }: the new current snapshot, or `undefined` if there was nothing to undo
t.redo()             // { count: 2 }

t.restoreTo(1)       // { count: 0 }: jumps back to event #1 (appends a 'restore' event)
t.undo()             // { count: 2 }: a restore can be undone too
```

| member | description |
|---|---|
| `Timeline.create(snapshot, options?, kind?, label?)` | a fresh log with one event |
| `Timeline.from(log, options?)` | resume a [persisted](#persistence) log |
| `append(snapshot, kind?, label?)` | add an event; abandons the redo branch |
| `undo()` / `redo()` | move the tip (redo is LIFO); return the new current snapshot, or `undefined` |
| `restoreTo(id, label?)` | append a `restore` event with event `id`'s snapshot |
| `reset(snapshot, kind?, label?)` / `load(log)` | start over, or switch to another log, in place |
| `current` / `top` | the current snapshot / its event |
| `canUndo` / `canRedo` | booleans |
| `events()` | every event's metadata, oldest first; the same array until the next change |
| `snapshot(id)` | any event's snapshot |
| `toJSON()` | the persisted form |
| `subscribe(listener)` / `version` | called after each change / bumps on each change, for `useSyncExternalStore` |

An event (`EventMeta`) has an `id`, `ts`, `kind`, `undoneAt`, `abandonedAt` and an optional `label`. `undoneAt` and `abandonedAt` are monotonic op-markers, not timestamps, so ordering is collision-free and deterministic.

### Cost

Undo, redo and append take constant time (amortized), however long the history. Time per operation (`pnpm bench`, median of three runs; Node 26, Apple M4):

| events | undo, redo | append | append at `limit` |
|---|---|---|---|
| 100 | 58 ns | 1.0 µs | 1.0 µs |
| 1,000 | 53 ns | 1.3 µs | 1.0 µs |
| 10,000 | 55 ns | 1.0 µs | 1.1 µs |
| 100,000 | 52 ns | 1.2 µs | 1.5 µs |

### Persistence

`toJSON()` gives an array of `HistoryEvent<T>`: each event with its `snapshot` inline.

```ts
sessionStorage.setItem('log', JSON.stringify(t))
const resumed = Timeline.from<Doc>(JSON.parse(sessionStorage.getItem('log')!))
```

In memory, consecutive snapshots share whatever parts your updates left alone. JSON writes each one out in full, so consider a `limit` for logs you persist.

### Limits

```ts
const t = Timeline.create(doc, { limit: 100 })
t.append(doc2, 'edit', 'v1')  // a named version
```

`limit` caps the number of events kept. An append past it drops abandoned events, longest-abandoned first, then the oldest active ones. Undo then stops at the oldest event left.

The current event and labeled ones are never dropped, so a log with many named versions can exceed its limit. The label `restoreTo` gives by default (`Restored #3`) doesn't count as a name.

### Stores

Snapshots live in a `SnapshotStore<T>`. The default, `refStore()`, keeps references in a `Map`. Pass another as `store`, e.g. to keep deltas:

```ts
interface SnapshotStore<T> {
  /** `prev`: the id of the event before this one in the log */
  put(id: number, snapshot: T, prev: number | undefined): void
  get(id: number): T
  delete(id: number): void
}
```

A store belongs to one timeline.

## React: `useUndoable`

```tsx
import { useUndoable } from 'undo-redo-versions/react'

const [doc, setDoc] = useState(initialDoc)
const { undo, redo, canUndo, canRedo } = useUndoable(doc, setDoc)
```

The hook watches `value`, rather than wrapping `onChange`. So it works with any source of state (`useState`, URL params, an external store), and records changes wherever they come from. It calls `setValue` with a snapshot on undo, redo, restore and load.

| option | default | description |
|---|---|---|
| `equals` | `Object.is` | whether two values are the same |
| `debounce` | `250` | ms; changes closer together than this are one step. `0`: every change is a step, best when all controls report [gestures](#gestures) |
| `initial` | | a log (or `Timeline`) to resume |
| `onChange` | | called with the timeline after each step, undo, redo, restore, reset and load |
| `store`, `limit` | | as for [`Timeline`](#timeline) |

**If `value` is rebuilt on each render** (`useUndoable({ a, b }, …)`), pass a structural `equals`. Otherwise every render looks like an edit.

| returned | description |
|---|---|
| `undo()` / `redo()` | a change still being debounced is committed first, so undo takes back the edit just made |
| `canUndo` / `canRedo` | whether they'd do something, counting a change still being debounced |
| `gesture('start' \| 'end')` | bracket a [gesture](#gestures) |
| `flush()` | commit a change still being debounced, e.g. before saving |
| `reset(value?)` | start over from `value` (default: the current one), e.g. after opening another document. Doesn't call `setValue` |
| `load(log)` | switch to another log, and set its current value |
| `restoreTo(id)` | jump to a past event |
| `timeline` | the `Timeline`, to read from: e.g. `timeline.events()` for a version panel |

The functions and `timeline` are stable across renders. The returned object changes when there's something new to render, so pass that (or `timeline.events()`) to memoized components, not `timeline`.

A value set earlier in the same handler hasn't rendered, so the hook hasn't seen it. When opening another document, pass it to `reset` too: `setDoc(next); h.reset(next)`.

### Gestures

A drag, a held key or a color picker makes many changes that should be one step, however long it takes:

```tsx
<div
  onPointerDown={e => {
    e.currentTarget.setPointerCapture(e.pointerId)  // so a release outside the element still ends the gesture
    h.gesture('start')
  }}
  onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) setDoc(moved(doc, e)) }}
  onLostPointerCapture={() => h.gesture('end')}  // after `pointerup` or `pointercancel`
/>
```

Gestures nest: the step is committed when the outermost one ends. If the value is back where it started, there's no step. If the component unmounts mid-gesture, the step is committed then.

The commit comes 50 ms after the end, since the gesture's last value may not have rendered yet. Undo, redo, `flush`, another gesture and unmounting don't wait. An unrelated change within those 50 ms joins the gesture's step.

**If everything that edits `value` reports its gestures, pass `debounce: 0`.** Each change outside a gesture is then a single deliberate edit (a preset chosen, a button clicked), and so its own step. With the default, two of those within 250 ms become one, and undo takes back both. Keep a debounce if anything makes runs of changes without reporting a gesture: a plain text field would get a step per keystroke.

### Persisting

```tsx
const [saved] = useState(() => {
  const json = sessionStorage.getItem('log')
  return json === null ? Timeline.create(defaultDoc) : Timeline.from<Doc>(JSON.parse(json))
})
const [doc, setDoc] = useState(saved.current)
const h = useUndoable(doc, setDoc, {
  initial: saved,
  onChange: t => sessionStorage.setItem('log', JSON.stringify(t)),
})
```

### Keys

The hook binds no keys. Skip them in text fields, where the browser's own undo should win.

With [use-kbd], which skips text fields by default:

```tsx
useActions({
  undo: { label: 'Undo', defaultBindings: ['meta+z', 'ctrl+z'], handler: h.undo },
  redo: { label: 'Redo', defaultBindings: ['meta+shift+z', 'ctrl+shift+z'], handler: h.redo },
})
```

With a plain listener:

```tsx
const { undo, redo } = h
useEffect(() => {
  // A checkbox, slider or color input has no undo of its own, so ⌘Z there is ours
  const NOT_TEXT = ['checkbox', 'radio', 'range', 'color', 'file', 'button', 'submit', 'reset', 'image']
  const isText = (el: EventTarget | null) =>
    el instanceof HTMLInputElement ? !NOT_TEXT.includes(el.type)
      : el instanceof HTMLTextAreaElement || (el instanceof HTMLElement && el.isContentEditable)
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.altKey || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z' || isText(e.target)) return
    e.preventDefault()
    if (e.shiftKey) redo()
    else undo()
  }
  window.addEventListener('keydown', onKeyDown)
  return () => window.removeEventListener('keydown', onKeyDown)
}, [undo, redo])
```

## License

MIT

[use-kbd]: https://github.com/runsascoded/use-kbd
