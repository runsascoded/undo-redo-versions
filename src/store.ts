/** Where a `Timeline` keeps its snapshots, by event id. */
export interface SnapshotStore<T> {
  /** `prev`: the id of the event before this one in the log, for stores that keep deltas */
  put(id: number, snapshot: T, prev: number | undefined): void
  get(id: number): T
  delete(id: number): void
}

/**
 * The default store: references in a `Map`. Apps that update state immutably share the unchanged parts between
 * consecutive snapshots, so each one costs roughly what changed.
 */
export function refStore<T>(): SnapshotStore<T> {
  const snapshots = new Map<number, T>()
  return {
    put: (id, snapshot) => { snapshots.set(id, snapshot) },
    get: id => {
      const snapshot = snapshots.get(id)
      if (snapshot === undefined && !snapshots.has(id)) throw new RangeError(`no snapshot for event #${id}`)
      return snapshot as T
    },
    delete: id => { snapshots.delete(id) },
  }
}
