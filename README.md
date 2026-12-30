# undo-redo-versions

Generic undo/redo + version history: a log of events over snapshots of any type `T`.

Undo/redo and version history are two views of **one log**:

- **undo / redo** move the log's tip
- **restore** jumps to any past event, by *appending* a new event, never rewinding

Undo marks an event (doesn't delete it), and an edit made while events sit undone marks that redo branch *abandoned* (doesn't truncate it). So the full history is always recoverable, and a version panel is just the log rendered as a timeline. Only a [`limit`](#limits) ever removes events.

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

## License

MIT
