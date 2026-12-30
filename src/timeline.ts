import { refStore } from './store.js'
import type { SnapshotStore } from './store.js'

const { max } = Math

/**
 * An event's metadata. Never mutated: a change of state (undone, redone, abandoned) replaces the object, so one can be
 * compared by reference (e.g. as a memoized row's prop).
 *
 * `undoneAt` and `abandonedAt` hold a monotonic op-marker, not a wall-clock time. It's derived from the log itself, so
 * ordering is collision-free and deterministic.
 */
export interface EventMeta {
  readonly id: number                  // increasing within the log
  readonly ts: string                  // ISO 8601: when the event was created
  readonly kind: string                // 'origin' | 'edit' | 'restore' | … (caller-defined)
  readonly undoneAt: number | null     // op-marker; set when undone, cleared on redo
  readonly abandonedAt: number | null  // op-marker; set when a newer edit buried it
  readonly label?: string
}

/** The persisted form of an event: its snapshot inline. */
export interface HistoryEvent<T> extends EventMeta {
  readonly snapshot: T
}

export interface TimelineOptions<T> {
  /** Default: `refStore()` */
  store?: SnapshotStore<T>
  /**
   * Keep at most this many events (at least 1). An append past it drops abandoned events, longest-abandoned first, then
   * the oldest active ones. The current event and labeled ones are never dropped, though `restoreTo`'s default label
   * doesn't count. Default: keep all
   */
  limit?: number
}

const defaultRestoreLabel = (id: number): string => `Restored #${id}`

/** `limit` keeps named versions. A restore's default label is not a name. */
const isPinned = ({ kind, label }: EventMeta): boolean =>
  label !== undefined && !(kind === 'restore' && /^Restored #\d+$/.test(label))

/** An event in the log. It sits in exactly one of the timeline's three stacks, linked to its neighbors there. */
interface Entry {
  meta: EventMeta
  readonly pinned: boolean
  below: Entry | undefined
  above: Entry | undefined
}

/** A linked stack that can also drop its oldest unpinned entry, from anywhere in it, in O(1) amortized. */
class Stack {
  top: Entry | undefined
  oldestUnpinned: Entry | undefined

  push(entry: Entry): void {
    entry.below = this.top
    entry.above = undefined
    if (this.top) this.top.above = entry
    this.top = entry
    if (!entry.pinned) this.oldestUnpinned ??= entry
  }

  pop(): Entry | undefined {
    const entry = this.top
    if (!entry) return undefined
    this.top = entry.below
    if (this.top) this.top.above = undefined
    if (entry === this.oldestUnpinned) this.oldestUnpinned = undefined
    return entry
  }

  dropOldest(): Entry | undefined {
    const entry = this.oldestUnpinned
    if (!entry) return undefined
    if (entry.below) entry.below.above = entry.above
    if (entry.above) entry.above.below = entry.below
    else this.top = entry.below
    // Everything below `entry` is pinned, so the search only ever moves up
    let next = entry.above
    while (next?.pinned) next = next.above
    this.oldestUnpinned = next
    return entry
  }
}

function assertLoadable(log: readonly HistoryEvent<unknown>[]): void {
  log.forEach(({ id }, i) => {
    if (i > 0 && id <= log[i - 1].id) throw new Error(`event ids must increase: #${id} follows #${log[i - 1].id}`)
  })
  if (!log.some(e => e.undoneAt === null && e.abandonedAt === null)) {
    throw new Error('a log needs at least one active event')
  }
}

/**
 * Generic undo/redo + version history: a log of events, each with a snapshot of type `T`.
 *
 * Undo/redo and version history are two views of the log. Undo and redo move its tip; `restoreTo` jumps to any past
 * event by appending a new one, never rewinding. Undo marks an event rather than deleting it, and an edit made while
 * events sit undone marks them abandoned. Only a `limit` ever removes events.
 *
 * `undo`, `redo` and `append` take O(1) time, amortized, at any length: each event sits in one of three stacks (active,
 * redoable, abandoned), so the tip is read, not searched for.
 */
export class Timeline<T> {
  private readonly store: SnapshotStore<T>
  private readonly limit: number
  private readonly log = new Map<number, Entry>()
  /** The top is the current event */
  private active = new Stack()
  /** Undone, not abandoned; the top was undone last */
  private redoable = new Stack()
  /** The top was abandoned last */
  private abandoned = new Stack()
  private lastId = 0
  private changes = 0
  private metas: readonly EventMeta[] | undefined
  private readonly listeners = new Set<{ notify: () => void }>()

  private constructor({ store = refStore<T>(), limit = Infinity }: TimelineOptions<T> = {}) {
    if (!(limit >= 1)) throw new RangeError(`limit must be at least 1: ${limit}`)
    this.store = store
    this.limit = limit
  }

  /** A fresh timeline: one event, holding the initial snapshot. */
  static create<T>(snapshot: T, options?: TimelineOptions<T>, kind = 'origin', label?: string): Timeline<T> {
    const timeline = new Timeline<T>(options)
    timeline.active.push(timeline.add(kind, snapshot, label))
    return timeline
  }

  /** Resume a persisted log. It can start with any event, not just an `origin`. */
  static from<T>(log: readonly HistoryEvent<T>[], options?: TimelineOptions<T>): Timeline<T> {
    assertLoadable(log)
    const timeline = new Timeline<T>(options)
    timeline.fill(log)
    return timeline
  }

  get current(): T {
    return this.store.get(this.top.id)
  }

  /** The current event: the newest one that's neither undone nor abandoned. */
  get top(): EventMeta {
    // There's always an active event: `undo` leaves at least one, `limit` keeps the top, and loading a log requires one
    return this.active.top!.meta
  }

  /** Whether an undo would leave at least one active event standing. */
  get canUndo(): boolean {
    return this.active.top!.below !== undefined
  }

  get canRedo(): boolean {
    return this.redoable.top !== undefined
  }

  /** Bumps on every change, for `useSyncExternalStore`. */
  get version(): number {
    return this.changes
  }

  /** Append an event, and make it current. Events sitting undone are marked abandoned, but kept in the log. */
  append(snapshot: T, kind = 'edit', label?: string): void {
    const entry = this.add(kind, snapshot, label)
    const abandonedAt = this.nextMarker
    for (let e = this.redoable.pop(); e; e = this.redoable.pop()) {
      e.meta = { ...e.meta, abandonedAt }
      this.abandoned.push(e)
    }
    this.active.push(entry)
    this.trim()
    this.changed()
  }

  /** Mark the current event undone; the one before it becomes current. Returns its snapshot, or `undefined` if there was nothing to undo. */
  undo(): T | undefined {
    if (!this.canUndo) return undefined
    const undoneAt = this.nextMarker
    const entry = this.active.pop()!
    entry.meta = { ...entry.meta, undoneAt }
    this.redoable.push(entry)
    this.changed()
    return this.current
  }

  /** Bring back the event undone last. Returns its snapshot, or `undefined` if there was nothing to redo. */
  redo(): T | undefined {
    const entry = this.redoable.pop()
    if (!entry) return undefined
    entry.meta = { ...entry.meta, undoneAt: null }
    this.active.push(entry)
    this.changed()
    return this.current
  }

  /**
   * Jump to a past event (undone and abandoned ones included), by appending a `restore` event with its snapshot. Returns
   * that snapshot, or `undefined` if the log has no such event.
   */
  restoreTo(id: number, label = defaultRestoreLabel(id)): T | undefined {
    if (!this.log.has(id)) return undefined
    const snapshot = this.store.get(id)
    this.append(snapshot, 'restore', label)
    return snapshot
  }

  /** Start over in place, with one event. */
  reset(snapshot: T, kind = 'origin', label?: string): void {
    this.clear()
    this.active.push(this.add(kind, snapshot, label))
    this.changed()
  }

  /** Replace the log in place with a persisted one. */
  load(log: readonly HistoryEvent<T>[]): void {
    assertLoadable(log)
    this.clear()
    this.fill(log)
    this.changed()
  }

  /** The whole log, oldest first. The same array until the next change. */
  events(): readonly EventMeta[] {
    return this.metas ??= Array.from(this.log.values(), e => e.meta)
  }

  snapshot(id: number): T {
    if (!this.log.has(id)) throw new RangeError(`no event #${id}`)
    return this.store.get(id)
  }

  /** The persisted form, for `Timeline.from`. */
  toJSON(): HistoryEvent<T>[] {
    return this.events().map(({ id, ts, kind, ...rest }) => ({ id, ts, kind, snapshot: this.store.get(id), ...rest }))
  }

  /** Call `listener` after each change. Returns the unsubscribe function. Bound, so it can be passed around. */
  readonly subscribe = (listener: () => void): (() => void) => {
    const subscription = { notify: listener }
    this.listeners.add(subscription)
    return () => { this.listeners.delete(subscription) }
  }

  /** One past every marker in the log: a stack's top holds its highest. */
  private get nextMarker(): number {
    return max(this.redoable.top?.meta.undoneAt ?? 0, this.abandoned.top?.meta.abandonedAt ?? 0) + 1
  }

  /** Log a new event; the caller puts it in a stack. */
  private add(kind: string, snapshot: T, label: string | undefined): Entry {
    return this.record({
      id: this.lastId + 1,
      ts: new Date().toISOString(),
      kind,
      undoneAt: null,
      abandonedAt: null,
      ...(label !== undefined ? { label } : {}),
    }, snapshot)
  }

  private record(meta: EventMeta, snapshot: T): Entry {
    const { id } = meta
    this.store.put(id, snapshot, this.log.size ? this.lastId : undefined)
    const entry: Entry = { meta, pinned: isPinned(meta), below: undefined, above: undefined }
    this.log.set(id, entry)
    this.lastId = id
    return entry
  }

  private fill(log: readonly HistoryEvent<T>[]): void {
    const undone: Entry[] = []
    const abandoned: Entry[] = []
    for (const { snapshot, ...meta } of log) {
      const entry = this.record(meta, snapshot)
      if (meta.abandonedAt !== null) abandoned.push(entry)
      else if (meta.undoneAt !== null) undone.push(entry)
      else this.active.push(entry)
    }
    undone.sort((a, b) => a.meta.undoneAt! - b.meta.undoneAt!).forEach(e => this.redoable.push(e))
    abandoned.sort((a, b) => a.meta.abandonedAt! - b.meta.abandonedAt!).forEach(e => this.abandoned.push(e))
  }

  private clear(): void {
    for (const id of this.log.keys()) this.store.delete(id)
    this.log.clear()
    this.active = new Stack()
    this.redoable = new Stack()
    this.abandoned = new Stack()
    this.lastId = 0
  }

  /** Runs just after an append, so nothing is redoable. */
  private trim(): void {
    const { log, active, abandoned } = this
    while (log.size > this.limit) {
      const entry = abandoned.dropOldest() ?? (active.oldestUnpinned === active.top ? undefined : active.dropOldest())
      if (!entry) return  // Only named versions and the current event are left
      const { id } = entry.meta
      log.delete(id)
      this.store.delete(id)
    }
  }

  private changed(): void {
    this.changes++
    this.metas = undefined
    for (const { notify } of this.listeners) notify()
  }
}
