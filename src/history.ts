/**
 * Generic undo/redo + version-history engine — an append-only event log over
 * snapshots of type `T`.
 *
 * Undo/redo and version history are two views of one log: undo/redo navigate
 * its tip; restore jumps to any past event — by *appending* a new event, never
 * rewinding. Each event stores a whole snapshot, so the "current" state is a
 * single lookup — no diffs, no materialized state.
 *
 * Nothing is ever destroyed: undo marks (doesn't delete); a new edit while
 * events sit undone marks that redo branch abandoned (doesn't truncate);
 * restore appends.
 *
 * All functions are pure: they take a `History<T>` and return a new one.
 * `undoneAt` / `abandonedAt` hold a monotonic op-marker (not a wall-clock time)
 * derived from the log itself, so ordering is collision-free and deterministic.
 */

export interface HistoryEvent<T> {
  id: number                  // monotonic within the log
  ts: string                  // ISO 8601 — when the event was created
  kind: string                // 'origin' | 'edit' | 'restore' | … (caller-defined)
  snapshot: T                 // full state at this event
  undoneAt: number | null     // op-marker; set when undone, cleared on redo
  abandonedAt: number | null  // op-marker; set when a newer edit buried it
  label?: string
}

export type History<T> = HistoryEvent<T>[]

function nextId(history: History<unknown>): number {
  return history.reduce((max, e) => Math.max(max, e.id), 0) + 1
}

// One past every op-marker ever used — a fresh, collision-free ordering key.
function nextMarker(history: History<unknown>): number {
  let max = 0
  for (const e of history) {
    if (e.undoneAt !== null && e.undoneAt > max) max = e.undoneAt
    if (e.abandonedAt !== null && e.abandonedAt > max) max = e.abandonedAt
  }
  return max + 1
}

function makeEvent<T>(history: History<unknown>, kind: string, snapshot: T, label?: string): HistoryEvent<T> {
  return {
    id: nextId(history),
    ts: new Date().toISOString(),
    kind,
    snapshot,
    undoneAt: null,
    abandonedAt: null,
    ...(label !== undefined ? { label } : {}),
  }
}

const isActive = (e: HistoryEvent<unknown>): boolean => e.undoneAt === null && e.abandonedAt === null

/** Start a fresh history with a single event holding the initial snapshot. */
export function createHistory<T>(snapshot: T, kind = 'origin', label?: string): History<T> {
  return [makeEvent([], kind, snapshot, label)]
}

/** The active event whose snapshot is "current" — highest id, not undone, not abandoned. */
export function topActiveEvent<T>(history: History<T>): HistoryEvent<T> | undefined {
  let top: HistoryEvent<T> | undefined
  for (const e of history) {
    if (isActive(e) && (top === undefined || e.id > top.id)) top = e
  }
  return top
}

export function currentSnapshot<T>(history: History<T>): T | undefined {
  return topActiveEvent(history)?.snapshot
}

// The event a redo would bring back: most-recently-undone, not abandoned.
function topRedoableEvent<T>(history: History<T>): HistoryEvent<T> | undefined {
  let top: HistoryEvent<T> | undefined
  let topMarker = -1
  for (const e of history) {
    if (e.undoneAt !== null && e.abandonedAt === null && e.undoneAt > topMarker) {
      top = e
      topMarker = e.undoneAt
    }
  }
  return top
}

/** Undo is allowed only while it would leave at least one active event standing. */
export function canUndo(history: History<unknown>): boolean {
  return history.filter(isActive).length >= 2
}

export function canRedo(history: History<unknown>): boolean {
  return topRedoableEvent(history) !== undefined
}

/**
 * Append a new event. Any events currently sitting in the redo stack (undone but
 * not yet abandoned) are marked abandoned — the redo cliff — but kept in the log.
 */
export function appendEvent<T>(history: History<T>, snapshot: T, kind = 'edit', label?: string): History<T> {
  const marker = nextMarker(history)
  const buried = history.map(e =>
    (e.undoneAt !== null && e.abandonedAt === null) ? { ...e, abandonedAt: marker } : e,
  )
  return [...buried, makeEvent(buried, kind, snapshot, label)]
}

/** Mark the top active event undone; the previous active event becomes current. */
export function undo<T>(history: History<T>): History<T> {
  if (!canUndo(history)) return history
  const top = topActiveEvent(history)
  if (top === undefined) return history
  const marker = nextMarker(history)
  return history.map(e => e.id === top.id ? { ...e, undoneAt: marker } : e)
}

/** Bring back the most-recently-undone event (LIFO). */
export function redo<T>(history: History<T>): History<T> {
  const target = topRedoableEvent(history)
  if (target === undefined) return history
  return history.map(e => e.id === target.id ? { ...e, undoneAt: null } : e)
}

/**
 * "Jump to version <id>" — appends a `restore` event carrying that event's
 * snapshot. It moves forward to an old state rather than rewinding, so the log
 * stays intact.
 */
export function restoreTo<T>(history: History<T>, id: number, label?: string): History<T> {
  const target = history.find(e => e.id === id)
  if (target === undefined) return history
  return appendEvent(history, target.snapshot, 'restore', label ?? `Restored #${id}`)
}
