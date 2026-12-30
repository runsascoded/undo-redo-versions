// Time per operation against history length: `pnpm bench` (builds first)
import { Timeline } from '../dist/index.js'

const { ceil, max, min, round } = Math
const { performance } = globalThis

const LENGTHS = [100, 1_000, 10_000, 100_000]
const TRIALS = 21
const WARMUP = 4

const median = xs => [...xs].sort((a, b) => a - b)[xs.length >> 1]

function build(n, options) {
  const t = Timeline.create({ i: 0 }, options)
  for (let i = 1; i < n; i++) t.append({ i })
  return t
}

/** ns per operation, for `ops` operations */
function time(ops, run) {
  const start = performance.now()
  run()
  return (performance.now() - start) / ops * 1e6
}

/** Each column takes a length, and returns a function that runs one trial at it */
const COLUMNS = {
  // Back and forth at the tip
  'undo, redo': n => {
    const t = build(n)
    return () => time(40_000, () => {
      for (let i = 0; i < 20_000; i++) { t.undo(); t.redo() }
    })
  },
  // Each timeline grows by 10%, so its length stays about n
  append: n => () => {
    const timelines = Array.from({ length: ceil(5_000 / n) }, () => build(n))
    const each = n / 10
    return time(timelines.length * each, () => {
      for (const t of timelines) for (let i = 0; i < each; i++) t.append({ i })
    })
  },
  // Each append drops the oldest event
  'append at limit': n => {
    const t = build(n, { limit: n })
    return () => time(5_000, () => {
      for (let i = 0; i < 5_000; i++) t.append({ i })
    })
  },
  // Per event, building the history one append at a time
  build: n => {
    const count = ceil(5_000 / n)
    return () => time(count * n, () => {
      for (let i = 0; i < count; i++) build(n)
    })
  },
}

// Every trial visits each length in turn, so that noise (other processes, compilation, garbage collection) falls on all
// of them alike, rather than on whichever length was running
const results = Object.values(COLUMNS).map(column => {
  const trials = LENGTHS.map(column)
  const times = LENGTHS.map(() => [])
  for (let i = -WARMUP; i < TRIALS; i++) {
    trials.forEach((trial, l) => {
      const ns = trial()
      if (i >= 0) times[l].push(ns)
    })
  }
  return times.map(median)
})

const row = cells => `| ${cells.join(' | ')} |`
console.log(row(['events', ...Object.keys(COLUMNS)]))
console.log(`|${'---|'.repeat(results.length + 1)}`)
LENGTHS.forEach((n, l) => console.log(row([n.toLocaleString('en-US'), ...results.map(ns => `${round(ns[l])} ns`)])))
console.log(row(['max / min', ...results.map(ns => `${(max(...ns) / min(...ns)).toFixed(1)}×`)]))
