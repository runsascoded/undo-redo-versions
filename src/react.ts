import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { SnapshotStore } from './store.js'
import { Timeline } from './timeline.js'
import type { HistoryEvent } from './timeline.js'

export interface UndoableOptions<T> {
  /** Default `Object.is`. A value rebuilt on each render needs a structural compare, or every render looks like an edit */
  equals?: (a: T, b: T) => boolean
  /**
   * ms. Changes outside a gesture become one step once this long passes without another. 0: every change is a step.
   * Default 250
   */
  debounce?: number
  /** A log to resume, e.g. one loaded from storage, or a `Timeline` made elsewhere. Default: a fresh one, starting at `value` */
  initial?: readonly HistoryEvent<T>[] | Timeline<T>
  /** Called after each step, undo, redo, restore, reset and load, e.g. to persist the log */
  onChange?: (timeline: Timeline<T>) => void
  /** For the timeline the hook makes; one passed as `initial` has its own */
  store?: SnapshotStore<T>
  /** For the timeline the hook makes; one passed as `initial` has its own */
  limit?: number
}

/** Every function here is stable across renders. The object itself changes when there's something new to render. */
export interface Undoable<T> {
  undo: () => void
  redo: () => void
  /** Whether `undo` would do something. A change that's not yet a step counts: `undo` commits it, then undoes it */
  canUndo: boolean
  /** Whether `redo` would do something. Not while there's a change that's not yet a step, since committing it buries the redo branch */
  canRedo: boolean
  /** Bracket a gesture (a drag, a held key, a color picker open to closed): its changes become one step. Nests */
  gesture: (phase: 'start' | 'end') => void
  /** Commit a pending change now, e.g. before saving or sharing the log. A value set in the same handler hasn't rendered, so it isn't seen */
  flush: () => void
  /**
   * Start over from `value` (default: the current one), e.g. after opening another document. Doesn't call `setValue`. If
   * you're setting a new value in the same handler, pass it here too: the hook won't have seen it yet
   */
  reset: (value?: T) => void
  /** Switch to another log, e.g. a saved document's, and call `setValue` with its current snapshot */
  load: (log: readonly HistoryEvent<T>[]) => void
  /** Jump to a past event, by appending a `restore` event */
  restoreTo: (id: number) => void
  /** To read from: `events()`, `snapshot(id)`, `toJSON()`. Changes made to it directly don't reach `setValue` */
  timeline: Timeline<T>
}

/**
 * ms from a gesture's end to its commit. The gesture's last value may not have rendered when it ends: a handler can set it
 * and end the gesture together, and React may render a `pointerup`'s updates before those of the `pointermove` just before.
 * Undo, redo, `flush`, another gesture and unmounting don't wait for this.
 */
const GESTURE_GRACE = 50

/** Turns the values a component renders with into a timeline's steps. */
class Recorder<T> {
  readonly timeline: Timeline<T>
  /** The value last rendered */
  private seen: T
  /** A change that's not yet a step */
  private pending: { value: T } | undefined
  /** Snapshots passed to `setValue` that haven't come back as the rendered value yet, oldest first */
  private echoes: T[] = []
  /** How many gestures are open */
  private depth = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly listeners = new Set<() => void>()

  constructor(
    value: T,
    private setValue: (value: T) => void,
    private options: UndoableOptions<T>,
  ) {
    const { initial, store, limit } = options
    // Not `instanceof`: an app that loads both the ESM and CJS builds has two `Timeline` classes
    this.timeline =
      initial === undefined ? Timeline.create(value, { store, limit })
        : Array.isArray(initial) ? Timeline.from<T>(initial, { store, limit })
          : initial as Timeline<T>
    // If `value` differs from a resumed log's tip, it's a change like any other
    this.seen = this.timeline.current
  }

  get canUndo(): boolean {
    return this.timeline.canUndo || this.pending !== undefined
  }

  get canRedo(): boolean {
    return this.timeline.canRedo && this.pending === undefined
  }

  /** Differs whenever there's something new to render */
  readonly state = (): number => this.timeline.version * 2 + (this.pending ? 1 : 0)

  readonly subscribe = (listener: () => void): (() => void) => {
    const unsubscribe = this.timeline.subscribe(listener)
    this.listeners.add(listener)
    return () => {
      unsubscribe()
      this.listeners.delete(listener)
    }
  }

  configure(setValue: (value: T) => void, options: UndoableOptions<T>): void {
    this.setValue = setValue
    this.options = options
  }

  /** `value` has rendered. */
  observe(value: T): void {
    if (this.same(value, this.timeline.current)) {
      // The echo of an undo, redo or restore, or an edit that came back to where it started
      this.seen = value
      this.echoes = []
      this.cancel()
      return
    }
    if (this.same(value, this.seen)) return  // Rendered again, with nothing new
    this.seen = value
    const echo = this.echoes.findIndex(e => this.same(e, value))
    if (echo >= 0) {
      // An earlier undo's echo, with a later one's still to come: `setValue` can be slower than repeated undos
      this.echoes = this.echoes.slice(echo + 1)
      return
    }
    this.echoes = []
    this.setPending({ value })
    if (this.depth === 0) this.schedule(this.options.debounce ?? 250)
  }

  /** The component is unmounting (or StrictMode is pretending to, so this has to leave it usable). */
  readonly dispose = (): void => {
    this.flush()
    this.depth = 0
  }

  readonly gesture = (phase: 'start' | 'end'): void => {
    if (phase === 'start') {
      if (this.depth === 0) this.flush()  // An edit made before the gesture is its own step
      this.depth++
    } else if (this.depth > 0 && --this.depth === 0 && this.pending) {
      this.schedule(GESTURE_GRACE)
    }
  }

  readonly flush = (): void => {
    const { pending } = this
    this.cancel()
    if (!pending) return
    this.timeline.append(pending.value)
    this.changed()
  }

  readonly undo = (): void => {
    this.flush()
    if (!this.timeline.canUndo) return
    this.timeline.undo()
    this.apply()
  }

  readonly redo = (): void => {
    this.flush()
    if (!this.timeline.canRedo) return
    this.timeline.redo()
    this.apply()
  }

  readonly restoreTo = (id: number): void => {
    this.flush()
    const { version } = this.timeline
    this.timeline.restoreTo(id)
    if (this.timeline.version !== version) this.apply()
  }

  readonly reset = (...args: [value?: T]): void => {
    const value = args.length ? args[0] as T : this.pending ? this.pending.value : this.timeline.current
    this.cancel()
    this.timeline.reset(value)
    this.changed()
  }

  readonly load = (log: readonly HistoryEvent<T>[]): void => {
    this.timeline.load(log)
    this.cancel()
    this.apply()
  }

  /** Send the timeline's current snapshot to the app. */
  private apply(): void {
    const { current } = this.timeline
    this.echoes.push(current)
    this.setValue(current)
    this.changed()
  }

  private changed(): void {
    this.options.onChange?.(this.timeline)
  }

  private same(a: T, b: T): boolean {
    return (this.options.equals ?? Object.is)(a, b)
  }

  /** Commit the pending change in `ms`, unless another comes first. */
  private schedule(ms: number): void {
    clearTimeout(this.timer)
    if (ms > 0) this.timer = setTimeout(this.flush, ms)
    else this.flush()
  }

  /** Forget the pending change, if any. */
  private cancel(): void {
    clearTimeout(this.timer)
    this.setPending(undefined)
  }

  private setPending(pending: { value: T } | undefined): void {
    const flipped = (pending === undefined) !== (this.pending === undefined)
    this.pending = pending
    if (flipped) for (const listener of this.listeners) listener()
  }
}

// Layout effects see a new value before any later event can call `undo`. On a server they'd only warn
const useCommitEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

/**
 * Undo and redo for any controlled value. It watches `value` rather than wrapping a setter, so it works with any source
 * of state (`useState`, URL params, an external store), and records changes wherever they come from.
 *
 * `setValue` is called with a snapshot on undo, redo, restore and load, and has to lead to a render with a `value` equal to
 * it (by `equals`).
 */
export function useUndoable<T>(
  value: T,
  setValue: (value: T) => void,
  options: UndoableOptions<T> = {},
): Undoable<T> {
  const [recorder] = useState(() => new Recorder(value, setValue, options))
  const state = useSyncExternalStore(recorder.subscribe, recorder.state, recorder.state)

  useCommitEffect(() => { recorder.configure(setValue, options) })
  useCommitEffect(() => { recorder.observe(value) }, [recorder, value, state])
  useCommitEffect(() => recorder.dispose, [recorder])

  return useMemo(() => {
    const { undo, redo, canUndo, canRedo, gesture, flush, reset, load, restoreTo, timeline } = recorder
    return { undo, redo, canUndo, canRedo, gesture, flush, reset, load, restoreTo, timeline }
  }, [recorder, state])
}
