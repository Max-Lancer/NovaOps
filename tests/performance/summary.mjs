import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

function summarize(label) {
  assert(/^[\w-]+$/.test(label))
  const { metadata, samples } = JSON.parse(
    readFileSync('.cache/performance/' + label + '.json', 'utf8')
  )
  const median = (fn) => {
    const values = samples
      .map(fn)
      .filter(Number.isFinite)
      .sort((a, b) => a - b)
    const mid = Math.floor(values.length / 2)
    return values.length
      ? Number(((values[mid] + values[values.length - 1 - mid]) / 2).toFixed(2))
      : null
  }
  const total = (fn) => samples.reduce((sum, s) => sum + Number(fn(s)), 0)
  const summary = { rounds: samples.length }
  for (const cache of ['cold', 'warm']) {
    for (const key of ['fcp', 'lcp', 'ready', 'js', 'css', 'home', 'homeJs', 'homeCss']) {
      summary[cache + '.' + key] = median((s) => s[cache][key])
    }
  }
  for (const [scene, keys] of Object.entries({
    history: ['ms', 'rows', 'dom'],
    stream: ['ms', 'domBatches', 'frames', 'p95Gap'],
    digest: ['ms', 'maxGap'],
  })) {
    for (const key of keys) summary[scene + '.' + key] = median((s) => s[scene][key])
    summary[scene + '.longTasksTotal'] = total((s) => s[scene].long.length)
  }
  summary.unexpectedJumpTotal = total((s) => s.history.unexpectedJump)
  summary.historyTimeouts = total((s) => s.history.recovered)
  for (const key of ['heap', 'listeners', 'timers', 'requests']) {
    summary[key + '.change'] = median((s) => s.after[key] - s.before[key])
  }
  return { metadata, summary }
}

const [first = 'baseline', second] = process.argv.slice(2)
const baseline = summarize(first)
if (!second) console.log(baseline)
else {
  const candidate = summarize(second)
  for (const key of ['browser', 'node', 'cpu', 'os', 'viewport']) {
    assert.deepEqual(candidate.metadata[key], baseline.metadata[key], 'Different ' + key)
  }
  console.table(
    Object.entries(baseline.summary).map(([metric, value]) => ({
      metric,
      [first]: value,
      [second]: candidate.summary[metric],
    }))
  )
}
