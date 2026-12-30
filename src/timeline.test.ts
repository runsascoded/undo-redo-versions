import { describe, expect, it } from 'vitest'
import { refStore, Timeline } from './index'
import type { HistoryEvent, SnapshotStore, TimelineOptions } from './index'

// Snapshots are generic; strings keep the tests legible.
type Row = [id: number, kind: string, snapshot: string, undoneAt: number | null, abandonedAt: number | null, label?: string]

const rows = (t: Timeline<string>): Row[] =>
  t.events().map(({ id, kind, undoneAt, abandonedAt, label }) => [
    id, kind, t.snapshot(id), undoneAt, abandonedAt, ...(label === undefined ? [] : [label]) as [string?],
  ])

const state = (t: Timeline<string>) => ({ current: t.current, top: t.top.id, canUndo: t.canUndo, canRedo: t.canRedo })

/** A timeline of one edit per letter: `edits('ABC')` starts at A, then appends B and C */
function edits(letters: string, options?: TimelineOptions<string>): Timeline<string> {
  const [first, ...rest] = letters
  const t = Timeline.create(first, options)
  rest.forEach(s => t.append(s))
  return t
}

type Call = ['put', number, string, number | undefined] | ['delete', number]

/** A `refStore` that records its writes */
function recordingStore(): SnapshotStore<string> & { calls: Call[] } {
  const store = refStore<string>()
  const calls: Call[] = []
  return {
    calls,
    put: (id, snapshot, prev) => { calls.push(['put', id, snapshot, prev]); store.put(id, snapshot, prev) },
    get: store.get,
    delete: id => { calls.push(['delete', id]); store.delete(id) },
  }
}

describe('create', () => {
  it('starts with a single origin event that is current', () => {
    const t = Timeline.create('A')
    expect(rows(t)).toEqual([[1, 'origin', 'A', null, null]])
    expect(state(t)).toEqual({ current: 'A', top: 1, canUndo: false, canRedo: false })
  })

  it('takes a kind and a label', () => {
    expect(rows(Timeline.create('A', {}, 'import', 'from file'))).toEqual([[1, 'import', 'A', null, null, 'from file']])
  })
})

describe('append', () => {
  it('appends edits and tracks the current snapshot', () => {
    const t = edits('ABC')
    expect(rows(t)).toEqual([
      [1, 'origin', 'A', null, null],
      [2, 'edit', 'B', null, null],
      [3, 'edit', 'C', null, null],
    ])
    expect(state(t)).toEqual({ current: 'C', top: 3, canUndo: true, canRedo: false })
  })

  it('takes a kind and a label', () => {
    const t = Timeline.create('A')
    t.append('B', 'import', 'from file')
    expect(rows(t)).toEqual([[1, 'origin', 'A', null, null], [2, 'import', 'B', null, null, 'from file']])
  })
})

describe('undo / redo', () => {
  it('undo moves current back; redo brings it forward', () => {
    const t = edits('ABC')
    expect(t.undo()).toBe('B')
    expect(rows(t)).toEqual([
      [1, 'origin', 'A', null, null],
      [2, 'edit', 'B', null, null],
      [3, 'edit', 'C', 1, null],
    ])
    expect(state(t)).toEqual({ current: 'B', top: 2, canUndo: true, canRedo: true })
    expect(t.redo()).toBe('C')
    expect(rows(t)).toEqual(rows(edits('ABC')))
    expect(state(t)).toEqual({ current: 'C', top: 3, canUndo: true, canRedo: false })
  })

  it('cannot undo past the first event (always one active event)', () => {
    const t = edits('AB')
    expect(t.undo()).toBe('A')
    const { version } = t
    expect(t.undo()).toBe(undefined)
    expect(rows(t)).toEqual([[1, 'origin', 'A', null, null], [2, 'edit', 'B', 1, null]])
    expect(state(t)).toEqual({ current: 'A', top: 1, canUndo: false, canRedo: true })
    expect(t.version).toBe(version)
  })

  it('redo is a no-op when nothing is undone', () => {
    const t = edits('AB')
    const { version } = t
    expect(t.redo()).toBe(undefined)
    expect(rows(t)).toEqual(rows(edits('AB')))
    expect(t.version).toBe(version)
  })

  it('redo pops in LIFO order', () => {
    const t = edits('ABCD')
    expect([t.undo(), t.undo(), t.redo(), t.redo(), t.redo()]).toEqual(['C', 'B', 'C', 'D', undefined])
  })
})

describe('redo cliff (abandon)', () => {
  it('an edit after undo abandons the undone events', () => {
    const t = edits('ABC')
    t.undo()
    t.undo()
    t.append('D')
    expect(rows(t)).toEqual([
      [1, 'origin', 'A', null, null],
      [2, 'edit', 'B', 2, 3],
      [3, 'edit', 'C', 1, 3],
      [4, 'edit', 'D', null, null],
    ])
    expect(state(t)).toEqual({ current: 'D', top: 4, canUndo: true, canRedo: false })
    expect(t.undo()).toBe('A')
  })

  it('later op-markers are past the abandoned events\'', () => {
    const t = edits('AB')
    t.undo()
    t.append('C')  // abandons B, at 2
    t.undo()
    t.append('D')
    expect(rows(t)).toEqual([
      [1, 'origin', 'A', null, null],
      [2, 'edit', 'B', 1, 2],
      [3, 'edit', 'C', 3, 4],
      [4, 'edit', 'D', null, null],
    ])
  })
})

describe('restoreTo', () => {
  it('appends a restore event with the target event\'s snapshot', () => {
    const t = edits('ABC')
    expect(t.restoreTo(1)).toBe('A')
    expect(rows(t)).toEqual([
      [1, 'origin', 'A', null, null],
      [2, 'edit', 'B', null, null],
      [3, 'edit', 'C', null, null],
      [4, 'restore', 'A', null, null, 'Restored #1'],
    ])
    expect(t.undo()).toBe('C')
  })

  it('reaches an abandoned event', () => {
    const t = edits('AB')
    t.undo()
    t.append('C')
    expect(t.restoreTo(2, 'the good one')).toBe('B')
    expect(rows(t)).toEqual([
      [1, 'origin', 'A', null, null],
      [2, 'edit', 'B', 1, 2],
      [3, 'edit', 'C', null, null],
      [4, 'restore', 'B', null, null, 'the good one'],
    ])
  })

  it('is a no-op for an unknown id', () => {
    const t = edits('AB')
    expect(t.restoreTo(99)).toBe(undefined)
    expect(rows(t)).toEqual(rows(edits('AB')))
  })
})

const LIMITED = { limit: 3 }

/** Timelines in each state a log can be saved in */
const SCENARIOS: Record<string, () => Timeline<string>> = {
  'one event': () => edits('A'),
  'edits': () => edits('ABC'),
  'undone': () => { const t = edits('ABCD'); t.undo(); t.undo(); return t },
  'undone, then partly redone': () => { const t = edits('ABCD'); t.undo(); t.undo(); t.undo(); t.redo(); return t },
  'abandoned': () => { const t = edits('ABC'); t.undo(); t.undo(); t.append('D'); return t },
  'abandoned twice, then undone': () => {
    const t = edits('ABC')
    t.undo()
    t.append('D')
    t.undo()
    t.undo()
    t.append('E')
    t.append('F', 'edit', 'v1')
    t.undo()
    return t
  },
  'restored': () => { const t = edits('ABC'); t.restoreTo(1); return t },
  'first event dropped by a limit': () => { const t = edits('ABCD', LIMITED); t.undo(); return t },
}

describe('persistence', () => {
  const reload = (t: Timeline<string>, options?: TimelineOptions<string>) =>
    Timeline.from<string>(JSON.parse(JSON.stringify(t)), options)

  const NEXT: Record<string, (t: Timeline<string>) => void> = {
    nothing: () => {},
    undo: t => { t.undo() },
    redo: t => { t.redo() },
    append: t => t.append('Z'),
  }
  describe.each(Object.keys(SCENARIOS))('%s', scenario => {
    it.each(Object.keys(NEXT))('a reloaded log behaves the same after: %s', next => {
      const original = SCENARIOS[scenario]()
      const reloaded = reload(original, scenario === 'first event dropped by a limit' ? LIMITED : undefined)
      expect(reloaded.events()).toEqual(original.events())
      NEXT[next](original)
      NEXT[next](reloaded)
      expect(rows(reloaded)).toEqual(rows(original))
      expect(state(reloaded)).toEqual(state(original))
    })
  })

  // Written by 0.1.0's pure functions: A, B and C; undo; D, labeled; restore #3; undo twice; redo
  const LEGACY = `[
    {"id":1,"ts":"2026-12-30T01:05:42.155Z","kind":"origin","snapshot":"A","undoneAt":null,"abandonedAt":null},
    {"id":2,"ts":"2026-12-30T01:05:42.156Z","kind":"edit","snapshot":"B","undoneAt":null,"abandonedAt":null},
    {"id":3,"ts":"2026-12-30T01:05:42.156Z","kind":"edit","snapshot":"C","undoneAt":1,"abandonedAt":2},
    {"id":4,"ts":"2026-12-30T01:05:42.156Z","kind":"edit","snapshot":"D","undoneAt":null,"abandonedAt":null,"label":"v1"},
    {"id":5,"ts":"2026-12-30T01:05:42.156Z","kind":"restore","snapshot":"C","undoneAt":3,"abandonedAt":null,"label":"Restored #3"}
  ]`

  it('loads a log written by 0.1.0, and writes it back byte for byte', () => {
    const t = Timeline.from<string>(JSON.parse(LEGACY))
    expect(rows(t)).toEqual([
      [1, 'origin', 'A', null, null],
      [2, 'edit', 'B', null, null],
      [3, 'edit', 'C', 1, 2],
      [4, 'edit', 'D', null, null, 'v1'],
      [5, 'restore', 'C', 3, null, 'Restored #3'],
    ])
    expect(state(t)).toEqual({ current: 'D', top: 4, canUndo: true, canRedo: true })
    expect(JSON.stringify(t)).toBe(JSON.stringify(JSON.parse(LEGACY)))
    expect([t.redo(), t.undo(), t.undo(), t.undo(), t.undo()]).toEqual(['C', 'D', 'B', 'A', undefined])
  })

  const event = (id: number, undoneAt: number | null = null): HistoryEvent<string> =>
    ({ id, ts: '2026-12-29T00:00:00.000Z', kind: 'edit', snapshot: 'A', undoneAt, abandonedAt: null })

  it('rejects a log with nothing current, or with ids out of order', () => {
    expect(() => Timeline.from([])).toThrow(new Error('a log needs at least one active event'))
    expect(() => Timeline.from([event(1, 1)])).toThrow(new Error('a log needs at least one active event'))
    expect(() => Timeline.from([event(2), event(2)])).toThrow(new Error('event ids must increase: #2 follows #2'))
  })
})

describe('reset / load', () => {
  it('reset starts over in place', () => {
    const store = recordingStore()
    const t = edits('AB', { store })
    t.undo()
    store.calls.length = 0
    t.reset('X')
    expect(rows(t)).toEqual([[1, 'origin', 'X', null, null]])
    expect(state(t)).toEqual({ current: 'X', top: 1, canUndo: false, canRedo: false })
    expect(store.calls).toEqual([['delete', 1], ['delete', 2], ['put', 1, 'X', undefined]])
  })

  it('load replaces the log in place', () => {
    const saved = edits('XYZ')
    saved.undo()
    const t = edits('AB')
    t.load(saved.toJSON())
    expect(rows(t)).toEqual(rows(saved))
    expect(state(t)).toEqual({ current: 'Y', top: 2, canUndo: true, canRedo: true })
  })

  it('a log that can\'t be loaded leaves the timeline as it was', () => {
    const t = edits('AB')
    expect(() => t.load([])).toThrow(new Error('a log needs at least one active event'))
    expect(rows(t)).toEqual(rows(edits('AB')))
  })
})

describe('limit', () => {
  const ids = (t: Timeline<string>) => t.events().map(e => e.id)

  it('drops the oldest events, and undo stops at the oldest one left', () => {
    const store = recordingStore()
    const t = edits('ABCDE', { limit: 3, store })
    expect(rows(t)).toEqual([
      [3, 'edit', 'C', null, null],
      [4, 'edit', 'D', null, null],
      [5, 'edit', 'E', null, null],
    ])
    expect([t.undo(), t.undo(), t.undo()]).toEqual(['D', 'C', undefined])
    expect(store.calls).toEqual([
      ['put', 1, 'A', undefined],
      ['put', 2, 'B', 1],
      ['put', 3, 'C', 2],
      ['put', 4, 'D', 3],
      ['delete', 1],
      ['put', 5, 'E', 4],
      ['delete', 2],
    ])
  })

  it('drops abandoned events first, longest-abandoned first', () => {
    const t = edits('ABC', { limit: 5 })
    t.undo()
    t.append('D')  // abandons C (3)
    t.undo()
    t.undo()
    t.append('E')  // abandons B (2) and D (4)
    expect(ids(t)).toEqual([1, 2, 3, 4, 5])
    const left = ['F', 'G', 'H', 'I'].map(s => { t.append(s); return ids(t) })
    expect(left).toEqual([
      [1, 2, 4, 5, 6],
      [1, 4, 5, 6, 7],
      [1, 5, 6, 7, 8],
      [5, 6, 7, 8, 9],
    ])
  })

  it('keeps labeled events, over the limit if need be', () => {
    const t = Timeline.create('A', { limit: 2 })
    t.append('B', 'edit', 'v1')
    t.append('C')
    t.append('D', 'edit', 'v2')
    t.append('E', 'edit', 'v3')
    t.append('F')
    expect(rows(t)).toEqual([
      [2, 'edit', 'B', null, null, 'v1'],
      [4, 'edit', 'D', null, null, 'v2'],
      [5, 'edit', 'E', null, null, 'v3'],
      [6, 'edit', 'F', null, null],
    ])
    expect([t.undo(), t.undo(), t.undo(), t.undo()]).toEqual(['E', 'D', 'B', undefined])
  })

  it('drops a restore with the default label, but not one the caller named', () => {
    const t = edits('AB', { limit: 3 })
    t.restoreTo(1)
    t.restoreTo(2, 'the good one')
    t.append('C')
    t.append('D')
    expect(rows(t)).toEqual([
      [4, 'restore', 'B', null, null, 'the good one'],
      [5, 'edit', 'C', null, null],
      [6, 'edit', 'D', null, null],
    ])
  })

  it('trims a longer log at its next append, not when loading it', () => {
    const t = Timeline.from(edits('ABCDE').toJSON(), { limit: 2 })
    expect(ids(t)).toEqual([1, 2, 3, 4, 5])
    t.append('F')
    expect(ids(t)).toEqual([5, 6])
  })

  it('must be at least 1', () => {
    expect(() => Timeline.create('A', { limit: 0 })).toThrow(new RangeError('limit must be at least 1: 0'))
  })
})

describe('store', () => {
  it('put gets the id of the event before, in the log\'s order', () => {
    const store = recordingStore()
    const t = edits('ABC', { store })
    t.undo()
    t.append('D')
    t.restoreTo(1)
    expect(store.calls).toEqual([
      ['put', 1, 'A', undefined],
      ['put', 2, 'B', 1],
      ['put', 3, 'C', 2],
      ['put', 4, 'D', 3],
      ['put', 5, 'A', 4],
    ])
  })

  it('keeps references, not copies', () => {
    const a = { n: 1 }
    const t = Timeline.create(a)
    t.append({ n: 2 })
    expect(t.undo()).toBe(a)
  })

  it('snapshot throws for an unknown id', () => {
    expect(() => edits('AB').snapshot(3)).toThrow(new RangeError('no event #3'))
  })
})

describe('subscribe', () => {
  it('calls back once per change, and not for no-ops', () => {
    const t = edits('AB')
    const versions: number[] = []
    const start = t.version
    const unsubscribe = t.subscribe(() => { versions.push(t.version - start) })
    t.undo()
    t.undo()        // nothing left to undo
    t.redo()
    t.append('C')
    t.restoreTo(1)
    t.restoreTo(99) // no such event
    t.reset('X')
    t.load(edits('YZ').toJSON())
    unsubscribe()
    t.append('W')
    expect(versions).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('events() is the same array until a change, and unchanged events keep their identity', () => {
    const t = edits('AB')
    const before = t.events()
    expect(t.events()).toBe(before)
    t.undo()
    const after = t.events()
    expect(after.map((e, i) => e === before[i])).toEqual([true, false])
  })
})
