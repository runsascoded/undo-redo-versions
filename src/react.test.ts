// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { StrictMode, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Timeline } from './index'
import { useUndoable } from './react'
import type { UndoableOptions } from './react'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  cleanup()
  expect(vi.getTimerCount()).toBe(0)  // Nothing leaks past an unmount
  vi.useRealTimers()
})

type Step<T> = [kind: string, snapshot: T]
const steps = <T,>(t: Timeline<T>): Step<T>[] => t.events().map(({ id, kind }) => [kind, t.snapshot(id)])

/** An app with `value` in a `useState`. `calls` records what the hook passes to `setValue` */
function mount<T>(first: T, options: UndoableOptions<T> = {}, { strict = false } = {}) {
  const calls: T[] = []
  const { result, rerender, unmount } = renderHook(
    () => {
      const [value, setValue] = useState(first)
      const h = useUndoable(value, v => { calls.push(v); setValue(() => v) }, options)
      return { value, setValue, h }
    },
    strict ? { wrapper: StrictMode } : {},
  )
  const { timeline } = result.current.h
  return {
    calls,
    timeline,
    rerender,
    unmount,
    get h() { return result.current.h },
    get value() { return result.current.value },
    /** Set the value as the app would, in a render of its own */
    set: (v: T) => act(() => result.current.setValue(() => v)),
    do: (f: (h: typeof result.current.h, setValue: (v: T) => void) => void) =>
      act(() => f(result.current.h, v => result.current.setValue(() => v))),
    wait: (ms: number) => act(() => { vi.advanceTimersByTime(ms) }),
    can: () => ({ undo: result.current.h.canUndo, redo: result.current.h.canRedo }),
  }
}

describe('debounce', () => {
  it('starts with the value it mounts with', () => {
    const app = mount('A')
    expect(steps(app.timeline)).toEqual([['origin', 'A']])
    expect(app.can()).toEqual({ undo: false, redo: false })
  })

  it('makes one step of changes closer together than it', () => {
    const app = mount('A', { debounce: 250 })
    for (const v of ['B', 'C', 'D']) {
      app.set(v)
      app.wait(100)
    }
    expect(steps(app.timeline)).toEqual([['origin', 'A']])
    app.wait(150)
    expect(steps(app.timeline)).toEqual([['origin', 'A'], ['edit', 'D']])
  })

  it('makes two steps of changes further apart', () => {
    const app = mount('A', { debounce: 250 })
    app.set('B')
    app.wait(300)
    app.set('C')
    app.wait(300)
    expect(steps(app.timeline)).toEqual([['origin', 'A'], ['edit', 'B'], ['edit', 'C']])
  })

  it('isn\'t put off by renders with nothing new', () => {
    const app = mount('A', { debounce: 250 })
    app.set('B')
    app.wait(200)
    app.rerender()
    app.wait(50)
    expect(steps(app.timeline)).toEqual([['origin', 'A'], ['edit', 'B']])
  })

  it('makes no step of a change that comes back to where it started', () => {
    const app = mount('A')
    app.set('B')
    expect(app.can()).toEqual({ undo: true, redo: false })
    app.set('A')
    app.wait(1000)
    expect(steps(app.timeline)).toEqual([['origin', 'A']])
    expect(app.can()).toEqual({ undo: false, redo: false })
  })

  it('0 makes a step of every distinct change', () => {
    const onChange = vi.fn()
    const app = mount({ n: 1 }, { debounce: 0, equals: (a, b) => a.n === b.n, onChange })
    app.set({ n: 2 })
    app.set({ n: 2 })
    app.set({ n: 3 })
    app.set({ n: 2 })
    expect(steps(app.timeline)).toEqual([['origin', { n: 1 }], ['edit', { n: 2 }], ['edit', { n: 3 }], ['edit', { n: 2 }]])
    expect(onChange).toHaveBeenCalledTimes(3)
  })
})

describe('gesture', () => {
  it('makes one step of its changes, however long it takes', () => {
    const app = mount('A')
    app.do(h => h.gesture('start'))
    for (const v of ['B', 'C', 'D']) {
      app.set(v)
      app.wait(1000)
    }
    expect(steps(app.timeline)).toEqual([['origin', 'A']])
    app.do(h => h.gesture('end'))
    app.wait(50)
    expect(steps(app.timeline)).toEqual([['origin', 'A'], ['edit', 'D']])
  })

  it('nests: commits once, at the outermost end', () => {
    const app = mount('A')
    app.do(h => h.gesture('start'))
    app.set('B')
    app.do(h => h.gesture('start'))
    app.set('C')
    app.do(h => h.gesture('end'))
    app.wait(1000)
    expect(steps(app.timeline)).toEqual([['origin', 'A']])
    app.set('D')
    app.do(h => h.gesture('end'))
    app.wait(50)
    expect(steps(app.timeline)).toEqual([['origin', 'A'], ['edit', 'D']])
  })

  it.each([0, 250])('includes a last value that renders after its end (debounce: %i)', debounce => {
    const app = mount('A', { debounce })
    app.do(h => h.gesture('start'))
    app.set('B')
    app.do((h, setValue) => { setValue('C'); h.gesture('end') })
    app.wait(1000)
    expect(steps(app.timeline)).toEqual([['origin', 'A'], ['edit', 'C']])

    app.do(h => h.gesture('start'))
    app.set('D')
    app.do(h => h.gesture('end'))
    app.set('E')
    app.wait(1000)
    expect(steps(app.timeline)).toEqual([['origin', 'A'], ['edit', 'C'], ['edit', 'E']])
  })

  it('makes no step if the value ends where it started, or never changes', () => {
    const app = mount('A')
    app.do(h => h.gesture('start'))
    app.set('B')
    app.set('A')
    app.do(h => h.gesture('end'))
    app.do(h => { h.gesture('start'); h.gesture('end') })
    app.wait(1000)
    expect(steps(app.timeline)).toEqual([['origin', 'A']])
  })

  it('keeps an edit just before it, and a gesture just before it, as their own steps', () => {
    const app = mount('A')
    app.set('B')
    app.do(h => h.gesture('start'))
    app.set('C')
    app.do(h => { h.gesture('end'); h.gesture('start') })
    app.set('D')
    app.do(h => h.gesture('end'))
    app.wait(50)
    expect(steps(app.timeline)).toEqual([['origin', 'A'], ['edit', 'B'], ['edit', 'C'], ['edit', 'D']])
  })

  it('is committed on unmount, if it never ended', () => {
    const onChange = vi.fn()
    const app = mount('A', { onChange })
    app.do(h => h.gesture('start'))
    app.set('B')
    app.unmount()
    expect(steps(app.timeline)).toEqual([['origin', 'A'], ['edit', 'B']])
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('ignores an end without a start', () => {
    const app = mount('A')
    app.do(h => h.gesture('end'))
    app.do(h => h.gesture('start'))
    app.set('B')
    app.wait(1000)
    expect(steps(app.timeline)).toEqual([['origin', 'A']])
  })
})

describe('undo / redo', () => {
  it('sets the previous snapshot, and its render appends nothing', () => {
    const app = mount('A', { debounce: 0 })
    app.set('B')
    app.set('C')
    app.do(h => h.undo())
    app.wait(1000)
    expect(app.calls).toEqual(['B'])
    expect(app.value).toBe('B')
    expect(steps(app.timeline)).toEqual([['origin', 'A'], ['edit', 'B'], ['edit', 'C']])
    expect(app.can()).toEqual({ undo: true, redo: true })
    app.do(h => h.redo())
    app.wait(1000)
    expect(app.calls).toEqual(['B', 'C'])
    expect(app.value).toBe('C')
    expect(steps(app.timeline)).toEqual([['origin', 'A'], ['edit', 'B'], ['edit', 'C']])
    expect(app.can()).toEqual({ undo: true, redo: false })
  })

  it('takes an equal value, rebuilt by the app, for its echo', () => {
    const equals = (a: { n: number }, b: { n: number }) => a.n === b.n
    const { result } = renderHook(() => {
      const [n, setN] = useState(1)
      return { setN, h: useUndoable({ n }, v => setN(v.n), { debounce: 0, equals }) }
    })
    act(() => result.current.setN(2))
    act(() => result.current.h.undo())
    expect(steps(result.current.h.timeline)).toEqual([['origin', { n: 1 }], ['edit', { n: 2 }]])
    expect(result.current.h.canRedo).toBe(true)
  })

  it('commits a change still in the debounce window, then undoes it', () => {
    const app = mount('A')
    app.set('B')
    expect(app.can()).toEqual({ undo: true, redo: false })
    app.do(h => h.undo())
    expect(app.value).toBe('A')
    expect(steps(app.timeline)).toEqual([['origin', 'A'], ['edit', 'B']])
    expect(app.can()).toEqual({ undo: false, redo: true })
    app.do(h => h.redo())
    expect(app.value).toBe('B')
  })

  it('a change still in the debounce window buries the redo branch', () => {
    const app = mount('A', { debounce: 0 })
    app.set('B')
    app.do(h => h.undo())
    app.do(h => h.gesture('start'))
    app.set('C')
    expect(app.can()).toEqual({ undo: true, redo: false })
    app.do(h => h.redo())
    expect(app.value).toBe('C')
    expect(app.timeline.events().map(e => [e.id, e.undoneAt, e.abandonedAt])).toEqual([[1, null, null], [2, 1, 2], [3, null, null]])
  })

  it('does nothing with nothing to undo or redo', () => {
    const app = mount('A')
    app.do(h => { h.undo(); h.redo() })
    expect(app.calls).toEqual([])
  })

  it('works twice in one handler', () => {
    const app = mount('A', { debounce: 0 })
    app.set('B')
    app.set('C')
    app.do(h => { h.undo(); h.undo() })
    expect(app.value).toBe('A')
    expect(steps(app.timeline)).toEqual([['origin', 'A'], ['edit', 'B'], ['edit', 'C']])
    app.do(h => { h.redo(); h.undo(); h.redo(); h.redo() })
    expect(app.value).toBe('C')
    expect(app.timeline.events().map(e => [e.undoneAt, e.abandonedAt])).toEqual([[null, null], [null, null], [null, null]])
  })

  it.each([0, 250])('survives a `setValue` slower than repeated undos (debounce: %i)', debounce => {
    const queue: string[] = []
    const { result } = renderHook(() => {
      const [value, setValue] = useState('A')
      return { value, setValue, h: useUndoable(value, v => { queue.push(v) }, { debounce }) }
    })
    for (const v of ['B', 'C', 'D']) {
      act(() => result.current.setValue(v))
      act(() => result.current.h.flush())
    }
    act(() => result.current.h.undo())
    act(() => result.current.h.undo())
    act(() => result.current.setValue(queue[0]))  // the first undo lands after the second was asked for…
    act(() => result.current.h.undo())            // …and a third comes before the second lands
    act(() => result.current.setValue(queue[1]))
    act(() => result.current.setValue(queue[2]))
    act(() => { vi.advanceTimersByTime(1000) })
    expect(queue).toEqual(['C', 'B', 'A'])
    expect(result.current.value).toBe('A')
    expect(steps(result.current.h.timeline)).toEqual([['origin', 'A'], ['edit', 'B'], ['edit', 'C'], ['edit', 'D']])
    expect(result.current.h.timeline.top.id).toBe(1)
  })
})

describe('restoreTo', () => {
  it('commits a pending change, then appends a restore', () => {
    const app = mount('A')
    app.set('B')
    app.do(h => h.restoreTo(1))
    app.wait(1000)
    expect(app.value).toBe('A')
    expect(steps(app.timeline)).toEqual([['origin', 'A'], ['edit', 'B'], ['restore', 'A']])
    app.do(h => h.undo())
    expect(app.value).toBe('B')
  })

  it('does nothing for an unknown id', () => {
    const app = mount('A')
    app.do(h => h.restoreTo(9))
    expect(app.calls).toEqual([])
    expect(steps(app.timeline)).toEqual([['origin', 'A']])
  })
})

describe('reset', () => {
  it('starts over from the current value', () => {
    const app = mount('A', { debounce: 0 })
    app.set('B')
    app.do(h => h.reset())
    expect(steps(app.timeline)).toEqual([['origin', 'B']])
    expect(app.can()).toEqual({ undo: false, redo: false })
    expect(app.calls).toEqual([])
  })

  it('counts a pending change as the current value', () => {
    const app = mount('A')
    app.set('B')
    app.do(h => h.reset())
    app.wait(1000)
    expect(steps(app.timeline)).toEqual([['origin', 'B']])
  })

  it('leaves nothing to flush', () => {
    const app = mount('A')
    app.set('B')
    app.do(h => { h.reset(); h.flush() })
    expect(steps(app.timeline)).toEqual([['origin', 'B']])
  })

  it('takes a value set in the same handler', () => {
    const app = mount('A')
    app.set('B')
    app.do((h, setValue) => { setValue('X'); h.reset('X') })
    app.wait(1000)
    expect(steps(app.timeline)).toEqual([['origin', 'X']])
    expect(app.can()).toEqual({ undo: false, redo: false })
  })
})

describe('load / initial', () => {
  /** X, Y, Z, with Z undone */
  const saved = () => {
    const t = Timeline.create('X')
    t.append('Y')
    t.append('Z')
    t.undo()
    return t.toJSON()
  }

  it('load switches to another log, and sets its current value', () => {
    const app = mount('A')
    app.set('B')
    app.do(h => h.load(saved()))
    app.wait(1000)
    expect(app.calls).toEqual(['Y'])
    expect(app.value).toBe('Y')
    expect(steps(app.timeline)).toEqual([['origin', 'X'], ['edit', 'Y'], ['edit', 'Z']])
    expect(app.can()).toEqual({ undo: true, redo: true })
  })

  it('initial resumes a persisted log', () => {
    const app = mount('Y', { initial: saved() })
    app.wait(1000)
    expect(steps(app.timeline)).toEqual([['origin', 'X'], ['edit', 'Y'], ['edit', 'Z']])
    expect(app.can()).toEqual({ undo: true, redo: true })
    app.do(h => h.redo())
    expect(app.value).toBe('Z')
  })

  it('initial takes a Timeline', () => {
    const timeline = Timeline.from(saved())
    const app = mount('Y', { initial: timeline })
    expect(app.timeline).toBe(timeline)
    expect(app.can()).toEqual({ undo: true, redo: true })
  })

  it('a value that differs from the resumed log\'s is a step', () => {
    const app = mount('W', { initial: saved() })
    app.wait(250)
    expect(steps(app.timeline)).toEqual([['origin', 'X'], ['edit', 'Y'], ['edit', 'Z'], ['edit', 'W']])
    expect(app.can()).toEqual({ undo: true, redo: false })
  })
})

describe('options', () => {
  it('onChange is called once per step, undo, redo, restore, reset and load', () => {
    const log: string[] = []
    const app = mount('A', { onChange: t => { log.push(steps(t).map(([, s]) => s).join('') + ` at ${t.current}`) } })
    app.set('B')
    app.wait(250)
    app.do(h => h.flush())  // nothing pending
    app.do(h => h.undo())
    app.do(h => h.redo())
    app.do(h => h.restoreTo(1))
    app.do(h => h.reset())
    app.do(h => h.load(Timeline.create('X').toJSON()))
    app.wait(1000)
    expect(log).toEqual(['AB at B', 'AB at A', 'AB at B', 'ABA at A', 'A at A', 'X at X'])
  })

  it('uses the latest setValue and onChange', () => {
    const calls: string[] = []
    const { result, rerender } = renderHook(({ tag }) => {
      const [value, setValue] = useState('A')
      const h = useUndoable(value, v => { calls.push(`set ${tag}: ${v}`); setValue(v) }, {
        debounce: 0,
        onChange: () => { calls.push(`change ${tag}`) },
      })
      return { setValue, h }
    }, { initialProps: { tag: 1 } })
    act(() => result.current.setValue('B'))
    rerender({ tag: 2 })
    act(() => result.current.h.undo())
    expect(calls).toEqual(['change 1', 'set 2: A', 'change 2'])
  })

  it('limit caps the log', () => {
    const app = mount('A', { debounce: 0, limit: 2 })
    app.set('B')
    app.set('C')
    expect(steps(app.timeline)).toEqual([['edit', 'B'], ['edit', 'C']])
  })
})

describe('rendering', () => {
  it('keeps its functions and timeline across renders, and itself until there\'s something new', () => {
    const app = mount('A', { debounce: 0 })
    const { canUndo: _u, canRedo: _r, ...before } = app.h
    const h = app.h
    app.rerender()
    expect(app.h).toBe(h)
    app.set('B')
    expect(app.h).not.toBe(h)
    const { canUndo, canRedo, ...after } = app.h
    expect({ canUndo, canRedo }).toEqual({ canUndo: true, canRedo: false })
    expect(Object.entries(after).map(([k, v]) => [k, v === before[k as keyof typeof before]])).toEqual(
      ['undo', 'redo', 'gesture', 'flush', 'reset', 'load', 'restoreTo', 'timeline'].map(k => [k, true]),
    )
  })

  it.each([0, 250])('appends once in StrictMode (debounce: %i)', debounce => {
    const app = mount('A', { debounce }, { strict: true })
    app.set('B')
    app.wait(250)
    app.do(h => h.gesture('start'))
    app.set('C')
    app.set('D')
    app.do(h => h.gesture('end'))
    app.wait(50)
    app.do(h => h.undo())
    app.wait(1000)
    expect(app.value).toBe('B')
    expect(steps(app.timeline)).toEqual([['origin', 'A'], ['edit', 'B'], ['edit', 'D']])
  })
})
