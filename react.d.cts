import { HistoryEvent, Timeline, SnapshotStore } from './index.cjs';

interface UndoableOptions<T> {
    /** Default `Object.is`. A value rebuilt on each render needs a structural compare, or every render looks like an edit */
    equals?: (a: T, b: T) => boolean;
    /**
     * ms. Changes outside a gesture become one step once this long passes without another. 0: every change is a step.
     * Default 250
     */
    debounce?: number;
    /** A log to resume, e.g. one loaded from storage, or a `Timeline` made elsewhere. Default: a fresh one, starting at `value` */
    initial?: readonly HistoryEvent<T>[] | Timeline<T>;
    /** Called after each step, undo, redo, restore, reset and load, e.g. to persist the log */
    onChange?: (timeline: Timeline<T>) => void;
    /** For the timeline the hook makes; one passed as `initial` has its own */
    store?: SnapshotStore<T>;
    /** For the timeline the hook makes; one passed as `initial` has its own */
    limit?: number;
}
/** Every function here is stable across renders. The object itself changes when there's something new to render. */
interface Undoable<T> {
    undo: () => void;
    redo: () => void;
    /** Whether `undo` would do something. A change that's not yet a step counts: `undo` commits it, then undoes it */
    canUndo: boolean;
    /** Whether `redo` would do something. Not while there's a change that's not yet a step, since committing it buries the redo branch */
    canRedo: boolean;
    /** Bracket a gesture (a drag, a held key, a color picker open to closed): its changes become one step. Nests */
    gesture: (phase: 'start' | 'end') => void;
    /** Commit a pending change now, e.g. before saving or sharing the log. A value set in the same handler hasn't rendered, so it isn't seen */
    flush: () => void;
    /**
     * Start over from `value` (default: the current one), e.g. after opening another document. Doesn't call `setValue`. If
     * you're setting a new value in the same handler, pass it here too: the hook won't have seen it yet
     */
    reset: (value?: T) => void;
    /** Switch to another log, e.g. a saved document's, and call `setValue` with its current snapshot */
    load: (log: readonly HistoryEvent<T>[]) => void;
    /** Jump to a past event, by appending a `restore` event */
    restoreTo: (id: number) => void;
    /** To read from: `events()`, `snapshot(id)`, `toJSON()`. Changes made to it directly don't reach `setValue` */
    timeline: Timeline<T>;
}
/**
 * Undo and redo for any controlled value. It watches `value` rather than wrapping a setter, so it works with any source
 * of state (`useState`, URL params, an external store), and records changes wherever they come from.
 *
 * `setValue` is called with a snapshot on undo, redo, restore and load, and has to lead to a render with a `value` equal to
 * it (by `equals`).
 */
declare function useUndoable<T>(value: T, setValue: (value: T) => void, options?: UndoableOptions<T>): Undoable<T>;

export { type Undoable, type UndoableOptions, useUndoable };
