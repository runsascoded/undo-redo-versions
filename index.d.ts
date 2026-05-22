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
interface HistoryEvent<T> {
    id: number;
    ts: string;
    kind: string;
    snapshot: T;
    undoneAt: number | null;
    abandonedAt: number | null;
    label?: string;
}
type History<T> = HistoryEvent<T>[];
/** Start a fresh history with a single event holding the initial snapshot. */
declare function createHistory<T>(snapshot: T, kind?: string, label?: string): History<T>;
/** The active event whose snapshot is "current" — highest id, not undone, not abandoned. */
declare function topActiveEvent<T>(history: History<T>): HistoryEvent<T> | undefined;
declare function currentSnapshot<T>(history: History<T>): T | undefined;
/** Undo is allowed only while it would leave at least one active event standing. */
declare function canUndo(history: History<unknown>): boolean;
declare function canRedo(history: History<unknown>): boolean;
/**
 * Append a new event. Any events currently sitting in the redo stack (undone but
 * not yet abandoned) are marked abandoned — the redo cliff — but kept in the log.
 */
declare function appendEvent<T>(history: History<T>, snapshot: T, kind?: string, label?: string): History<T>;
/** Mark the top active event undone; the previous active event becomes current. */
declare function undo<T>(history: History<T>): History<T>;
/** Bring back the most-recently-undone event (LIFO). */
declare function redo<T>(history: History<T>): History<T>;
/**
 * "Jump to version <id>" — appends a `restore` event carrying that event's
 * snapshot. It moves forward to an old state rather than rewinding, so the log
 * stays intact.
 */
declare function restoreTo<T>(history: History<T>, id: number, label?: string): History<T>;

export { type History, type HistoryEvent, appendEvent, canRedo, canUndo, createHistory, currentSnapshot, redo, restoreTo, topActiveEvent, undo };
