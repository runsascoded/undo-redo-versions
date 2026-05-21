import { describe, it, expect } from 'vitest'
import type { HistoryEvent, History } from './history'
import {
  createHistory,
  appendEvent,
  undo,
  redo,
  restoreTo,
  currentSnapshot,
  canUndo,
  canRedo,
} from './history'

// Snapshots are generic; strings keep the tests legible.
type Proj = { id: number; kind: string; snapshot: string; undoneAt: number | null; abandonedAt: number | null }
const proj = (e: HistoryEvent<string>): Proj => ({
  id: e.id,
  kind: e.kind,
  snapshot: e.snapshot,
  undoneAt: e.undoneAt,
  abandonedAt: e.abandonedAt,
})
const projAll = (h: History<string>): Proj[] => h.map(proj)

describe('createHistory', () => {
  it('starts with a single origin event that is current', () => {
    const h = createHistory('A')
    expect(projAll(h)).toEqual([
      { id: 1, kind: 'origin', snapshot: 'A', undoneAt: null, abandonedAt: null },
    ])
    expect(currentSnapshot(h)).toBe('A')
    expect(canUndo(h)).toBe(false)
    expect(canRedo(h)).toBe(false)
  })
})

describe('appendEvent', () => {
  it('appends edits and tracks the current snapshot', () => {
    const h = appendEvent(appendEvent(createHistory('A'), 'B'), 'C')
    expect(projAll(h)).toEqual([
      { id: 1, kind: 'origin', snapshot: 'A', undoneAt: null, abandonedAt: null },
      { id: 2, kind: 'edit', snapshot: 'B', undoneAt: null, abandonedAt: null },
      { id: 3, kind: 'edit', snapshot: 'C', undoneAt: null, abandonedAt: null },
    ])
    expect(currentSnapshot(h)).toBe('C')
    expect(canUndo(h)).toBe(true)
  })

  it('honors a caller-supplied kind', () => {
    const h = appendEvent(createHistory('A'), 'B', 'import', 'from file')
    expect(proj(h[1])).toEqual({ id: 2, kind: 'import', snapshot: 'B', undoneAt: null, abandonedAt: null })
    expect(h[1].label).toBe('from file')
  })
})

describe('undo / redo', () => {
  it('undo moves current back; redo brings it forward', () => {
    const h0 = appendEvent(appendEvent(createHistory('A'), 'B'), 'C')
    const h1 = undo(h0)
    expect(currentSnapshot(h1)).toBe('B')
    expect(proj(h1[2])).toEqual({ id: 3, kind: 'edit', snapshot: 'C', undoneAt: 1, abandonedAt: null })
    const h2 = redo(h1)
    expect(currentSnapshot(h2)).toBe('C')
    expect(h2[2].undoneAt).toBe(null)
  })

  it('cannot undo past the origin (always one active event)', () => {
    const h = undo(undo(appendEvent(createHistory('A'), 'B')))
    expect(currentSnapshot(h)).toBe('A')
    expect(canUndo(h)).toBe(false)
    expect(undo(h)).toBe(h) // no-op: returns the same history
  })

  it('redo is a no-op when nothing is undone', () => {
    const h = appendEvent(createHistory('A'), 'B')
    expect(redo(h)).toBe(h)
  })

  it('redo pops in LIFO order', () => {
    // Build A→B→C→D, then undo D, undo C: redo should restore C, then D.
    const h0 = appendEvent(appendEvent(appendEvent(createHistory('A'), 'B'), 'C'), 'D')
    const h1 = undo(undo(h0))
    expect(currentSnapshot(h1)).toBe('B')
    const h2 = redo(h1)
    expect(currentSnapshot(h2)).toBe('C')
    const h3 = redo(h2)
    expect(currentSnapshot(h3)).toBe('D')
  })
})

describe('redo cliff (abandon)', () => {
  it('a new edit after undo abandons the undone events', () => {
    const h0 = appendEvent(appendEvent(createHistory('A'), 'B'), 'C')
    const h1 = undo(undo(h0)) // B and C undone, current = A
    const h2 = appendEvent(h1, 'D')
    expect(projAll(h2)).toEqual([
      { id: 1, kind: 'origin', snapshot: 'A', undoneAt: null, abandonedAt: null },
      { id: 2, kind: 'edit', snapshot: 'B', undoneAt: 2, abandonedAt: 3 },
      { id: 3, kind: 'edit', snapshot: 'C', undoneAt: 1, abandonedAt: 3 },
      { id: 4, kind: 'edit', snapshot: 'D', undoneAt: null, abandonedAt: null },
    ])
    expect(currentSnapshot(h2)).toBe('D')
    expect(canRedo(h2)).toBe(false)
  })
})

describe('restoreTo', () => {
  it('appends a restore event carrying the target event\'s snapshot', () => {
    const h0 = appendEvent(appendEvent(createHistory('A'), 'B'), 'C')
    const h1 = restoreTo(h0, 1)
    expect(proj(h1[3])).toEqual({ id: 4, kind: 'restore', snapshot: 'A', undoneAt: null, abandonedAt: null })
    expect(h1[3].label).toBe('Restored #1')
    expect(currentSnapshot(h1)).toBe('A')
  })

  it('is a no-op for an unknown id', () => {
    const h = appendEvent(createHistory('A'), 'B')
    expect(restoreTo(h, 99)).toBe(h)
  })
})
