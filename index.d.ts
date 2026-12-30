/** Where a `Timeline` keeps its snapshots, by event id. */
interface SnapshotStore<T> {
    /** `prev`: the id of the event before this one in the log, for stores that keep deltas */
    put(id: number, snapshot: T, prev: number | undefined): void;
    get(id: number): T;
    delete(id: number): void;
}
/**
 * The default store: references in a `Map`. Apps that update state immutably share the unchanged parts between
 * consecutive snapshots, so each one costs roughly what changed.
 */
declare function refStore<T>(): SnapshotStore<T>;

/**
 * An event's metadata. Never mutated: a change of state (undone, redone, abandoned) replaces the object, so one can be
 * compared by reference (e.g. as a memoized row's prop).
 *
 * `undoneAt` and `abandonedAt` hold a monotonic op-marker, not a wall-clock time. It's derived from the log itself, so
 * ordering is collision-free and deterministic.
 */
interface EventMeta {
    readonly id: number;
    readonly ts: string;
    readonly kind: string;
    readonly undoneAt: number | null;
    readonly abandonedAt: number | null;
    readonly label?: string;
}
/** The persisted form of an event: its snapshot inline. */
interface HistoryEvent<T> extends EventMeta {
    readonly snapshot: T;
}
interface TimelineOptions<T> {
    /** Default: `refStore()` */
    store?: SnapshotStore<T>;
    /**
     * Keep at most this many events (at least 1). An append past it drops abandoned events, longest-abandoned first, then
     * the oldest active ones. The current event and labeled ones are never dropped, though `restoreTo`'s default label
     * doesn't count. Default: keep all
     */
    limit?: number;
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
declare class Timeline<T> {
    private readonly store;
    private readonly limit;
    private readonly log;
    /** The top is the current event */
    private active;
    /** Undone, not abandoned; the top was undone last */
    private redoable;
    /** The top was abandoned last */
    private abandoned;
    private lastId;
    private changes;
    private metas;
    private readonly listeners;
    private constructor();
    /** A fresh timeline: one event, holding the initial snapshot. */
    static create<T>(snapshot: T, options?: TimelineOptions<T>, kind?: string, label?: string): Timeline<T>;
    /** Resume a persisted log. It can start with any event, not just an `origin`. */
    static from<T>(log: readonly HistoryEvent<T>[], options?: TimelineOptions<T>): Timeline<T>;
    get current(): T;
    /** The current event: the newest one that's neither undone nor abandoned. */
    get top(): EventMeta;
    /** Whether an undo would leave at least one active event standing. */
    get canUndo(): boolean;
    get canRedo(): boolean;
    /** Bumps on every change, for `useSyncExternalStore`. */
    get version(): number;
    /** Append an event, and make it current. Events sitting undone are marked abandoned, but kept in the log. */
    append(snapshot: T, kind?: string, label?: string): void;
    /** Mark the current event undone; the one before it becomes current. Returns its snapshot, or `undefined` if there was nothing to undo. */
    undo(): T | undefined;
    /** Bring back the event undone last. Returns its snapshot, or `undefined` if there was nothing to redo. */
    redo(): T | undefined;
    /**
     * Jump to a past event (undone and abandoned ones included), by appending a `restore` event with its snapshot. Returns
     * that snapshot, or `undefined` if the log has no such event.
     */
    restoreTo(id: number, label?: string): T | undefined;
    /** Start over in place, with one event. */
    reset(snapshot: T, kind?: string, label?: string): void;
    /** Replace the log in place with a persisted one. */
    load(log: readonly HistoryEvent<T>[]): void;
    /** The whole log, oldest first. The same array until the next change. */
    events(): readonly EventMeta[];
    snapshot(id: number): T;
    /** The persisted form, for `Timeline.from`. */
    toJSON(): HistoryEvent<T>[];
    /** Call `listener` after each change. Returns the unsubscribe function. Bound, so it can be passed around. */
    readonly subscribe: (listener: () => void) => (() => void);
    /** One past every marker in the log: a stack's top holds its highest. */
    private get nextMarker();
    /** Log a new event; the caller puts it in a stack. */
    private add;
    private record;
    private fill;
    private clear;
    /** Runs just after an append, so nothing is redoable. */
    private trim;
    private changed;
}

export { type EventMeta, type HistoryEvent, type SnapshotStore, Timeline, type TimelineOptions, refStore };
