// npm run build
// npm install --prefix .cache --no-save playwright-core@1.62.0
// node .cache/node_modules/playwright-core/cli.js install chromium --only-shell
// node tests/performance/run.mjs <label> [rounds] [dist]
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cpus, release } from 'node:os'
import { once } from 'node:events'
import { execFileSync } from 'node:child_process'
import { fixtureServer, chunks } from './fixtures.mjs'

const { chromium } = createRequire(import.meta.url)('../../.cache/node_modules/playwright-core')
const [, , label = 'trial', count = '5', dist = 'dist'] = process.argv
assert(/^[\w-]+$/.test(label) && /^[1-9]\d?$/.test(count))
const viewport = { width: 1440, height: 900 }
const server = fixtureServer(dist)
const samples = []
const frames = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  )

function instrument() {
  const stats = (window.stats = {
    long: [],
    frames: [],
    timers: new Set(),
    paints: {},
    mutations: 0,
  })
  for (const type of ['longtask', 'paint', 'largest-contentful-paint']) {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (type === 'longtask') stats.long.push([e.startTime, e.duration])
        else stats.paints[type === 'paint' ? e.name : 'lcp'] = e.startTime
      }
    }).observe({ type, buffered: true })
  }
  const timeout = window.setTimeout.bind(window)
  const interval = window.setInterval.bind(window)
  const clear = window.clearTimeout.bind(window)
  window.setTimeout = (fn, delay, ...args) => {
    if (typeof fn !== 'function') return timeout(fn, delay, ...args)
    const id = timeout(() => {
      stats.timers.delete(id)
      fn.apply(window, args)
    }, delay)
    stats.timers.add(id)
    return id
  }
  window.setInterval = (...args) => {
    const id = interval(...args)
    stats.timers.add(id)
    return id
  }
  window.clearTimeout = window.clearInterval = (id) => {
    stats.timers.delete(id)
    clear(id)
  }
  stats.initialScroll = []
  document.addEventListener(
    'scroll',
    (e) => {
      const el = e.target
      if (stats.history && !stats.started && el.classList?.contains('elx-bubble-list__list')) {
        stats.initialScroll.push([el.scrollTop, el.scrollHeight, el.clientHeight])
      }
    },
    true
  )
  const tick = (t) => {
    stats.frames.push(t)
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  document.addEventListener(
    'click',
    (event) => {
      if (event.target.closest('.elx-x-sender__send-button')) stats.started = performance.now()
      if (event.target.closest('.conversation-list')) stats.history = performance.now()
      if (event.target.closest('button[type=submit]')) stats.login = performance.now()
    },
    true
  )
  document.addEventListener(
    'change',
    (e) => {
      if (e.target.type === 'file') stats.file = performance.now()
    },
    true
  )
  const open = XMLHttpRequest.prototype.open
  XMLHttpRequest.prototype.open = function (method, url, ...args) {
    if (String(url).endsWith('/kb/uploads/init')) stats.hashed = performance.now()
    return open.call(this, method, url, ...args)
  }
  const observer = new MutationObserver((entries) => {
    if (stats.history && !stats.started && document.querySelector('.jump-to-latest'))
      stats.unexpectedJump = true
    if (
      stats.started &&
      !stats.ended &&
      entries.some((e) => e.target.parentElement?.closest('.assistant-message'))
    )
      stats.mutations++
  })
  document.addEventListener('DOMContentLoaded', () =>
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    })
  )
}

async function ready(page, selector, key) {
  await page.waitForFunction(
    ({ selector, key }) => {
      const el = document.querySelector(selector)
      if (!el?.getClientRects().length || el.disabled) return false
      window.stats[key] = performance.now()
      return true
    },
    { selector, key }
  )
  await frames(page)
}

async function startup(page, origin, warm) {
  if (warm) await page.reload()
  else await page.goto(origin + '/login')
  await ready(page, 'button[type=submit]', 'ready')
  await page.waitForFunction(() => window.stats.paints.lcp > 0)
  const login = await page.evaluate(() => {
    const resources = performance.getEntriesByType('resource')
    const bytes = (ext) =>
      resources.filter((e) => e.name.endsWith(ext)).reduce((sum, e) => sum + e.transferSize, 0)
    return {
      fcp: window.stats.paints['first-contentful-paint'],
      lcp: window.stats.paints.lcp,
      ready: window.stats.ready,
      js: bytes('.js'),
      css: bytes('.css'),
      scripts: resources
        .filter((e) => e.name.endsWith('.js'))
        .map((e) => [new URL(e.name).pathname, e.transferSize]),
    }
  })
  await page.locator('.login-page input').first().fill('sample')
  await page.locator('input[type=password]').fill('sample')
  await page.locator('button[type=submit]').click()
  await ready(page, '.home-page textarea', 'home')
  const home = await page.evaluate(() => {
    const s = window.stats
    const bytes = (ext) =>
      performance
        .getEntriesByType('resource')
        .filter((e) => e.startTime >= s.login && e.responseEnd <= s.home && e.name.endsWith(ext))
        .reduce((sum, e) => sum + e.transferSize, 0)
    return { home: s.home - s.login, homeJs: bytes('.js'), homeCss: bytes('.css') }
  })
  return { ...login, ...home }
}

async function measure(page, origin, cdp, pending) {
  const cold = await startup(page, origin, false)
  await page.evaluate(() => {
    localStorage.clear()
    sessionStorage.clear()
    history.replaceState({}, '', '/login')
  })
  const warm = await startup(page, origin, true)
  await page.goto(origin + '/agent/chat')
  await page.locator('.desktop-history [aria-label=新建会话]').click()
  await page.getByText('固定长会话', { exact: true }).first().click()
  const atEnd = () => {
    const area = document.querySelector('.elx-bubble-list__list')
    const last = [...document.querySelectorAll('.assistant-message')].find((el) =>
      el.textContent.includes('记录结束199')
    )
    if (!area || !last) return false
    const delta = area.scrollHeight - area.scrollTop - area.clientHeight
    if (delta > 2 || last.getBoundingClientRect().bottom > area.getBoundingClientRect().bottom + 2)
      return false
    window.stats.visible = performance.now()
    return true
  }
  let recovered = false
  try {
    await page.waitForFunction(atEnd, null, { timeout: 2500 })
  } catch (error) {
    if (error.name !== 'TimeoutError' || !(await page.locator('.jump-to-latest').isVisible()))
      throw error
    recovered = true
    console.warn('History missed the last row. Using the jump button to continue.')
    await page.locator('.jump-to-latest').click()
    await page.waitForFunction(atEnd)
  }
  await frames(page)
  const history = await page.evaluate(() => {
    const s = window.stats
    return {
      unexpectedJump: Boolean(s.unexpectedJump),
      scroll: s.initialScroll,
      ms: s.visible - s.history,
      dom: document.querySelectorAll('.bubble-list *').length,
      rows: document.querySelectorAll('.bubble-list .message-avatar').length,
      long: s.long.filter(([t]) => t >= s.history && t <= s.visible),
    }
  })
  history.recovered = recovered
  if (recovered) history.ms = null
  const input = page.locator('.sender-dock [contenteditable=true]').first()
  await input.click()
  await page.keyboard.insertText('继续检查')
  await page.locator('.elx-x-sender__send-button button:enabled').click()
  const area = page.locator('.elx-bubble-list__list')
  await page.waitForFunction(() =>
    document.querySelector('.bubble-list').textContent.includes('片段1。')
  )
  await area.hover()
  await page.mouse.wheel(0, -600)
  await page.locator('.jump-to-latest').waitFor()
  await page.locator('.desktop-history [aria-label=新建会话]:enabled').waitFor()
  const stayedUp = await area.evaluate(
    (el) => el.scrollHeight - el.scrollTop - el.clientHeight > 48
  )
  if (stayedUp) await page.locator('.jump-to-latest').click()
  await page.waitForFunction((text) => {
    const last = [...document.querySelectorAll('.assistant-message')].at(-1)
    if (last?.textContent.trim() !== text) return false
    window.stats.ended = performance.now()
    return true
  }, chunks.join(''))
  await frames(page)
  const stream = await page.evaluate(() => {
    const s = window.stats
    const times = s.frames.filter((t) => t >= s.started && t <= s.ended)
    const gaps = times
      .slice(1)
      .map((t, i) => t - times[i])
      .sort((a, b) => a - b)
    return {
      ms: s.ended - s.started,
      domBatches: s.mutations,
      frames: times.length,
      p95Gap: gaps[Math.floor(gaps.length * 0.95)],
      long: s.long.filter(([t]) => t >= s.started && t <= s.ended),
    }
  })
  stream.stayedUp = stayedUp
  stream.textMatches = true

  await input.click()
  await page.keyboard.insertText('未发送草稿')
  const switchTabs = async () => {
    await page.locator('.workspace-tabs [role=tab]').filter({ hasText: 'Agent 工作台' }).click()
    await page.locator('.agent-console textarea').waitFor()
    await page.locator('.workspace-tabs [role=tab]').filter({ hasText: 'AI 问答' }).click()
    await input.waitFor()
    await frames(page)
  }
  const memory = async () => {
    await cdp.send('HeapProfiler.collectGarbage')
    const { usedSize } = await cdp.send('Runtime.getHeapUsage')
    const { jsEventListeners, nodes } = await cdp.send('Memory.getDOMCounters')
    return {
      heap: usedSize,
      listeners: jsEventListeners,
      nodes,
      timers: await page.evaluate(() => window.stats.timers.size),
      requests: pending.size,
    }
  }
  await switchTabs()
  const before = await memory()
  for (let i = 0; i < 10; i++) await switchTabs()
  const after = await memory()
  assert((await input.innerText()).includes('未发送草稿'))
  await page.goto(origin + '/kb/list')
  const upload = page.locator('input[type=file]').first()
  await upload.waitFor({ state: 'attached' })
  await frames(page)
  const init = page.waitForRequest((req) => req.url().endsWith('/kb/uploads/init'))
  await upload.evaluate(async (el) => {
    const transfer = new DataTransfer()
    transfer.items.add(
      new File([new Uint8Array(30 * 1024 * 1024).fill(65)], 'sample.md', { type: 'text/markdown' })
    )
    el.files = transfer.files
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    )
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })
  const body = (await init).postDataJSON()
  assert.equal(body.fileSize, 30 * 1024 * 1024)
  assert.match(body.contentHash, /^[a-f0-9]{64}$/)
  await frames(page)
  const digest = await page.evaluate(() => {
    const { file, hashed, frames, long } = window.stats
    const gaps = frames
      .slice(1)
      .flatMap((t, i) => (t >= file && frames[i] <= hashed ? [t - frames[i]] : []))
    return {
      ms: hashed - file,
      maxGap: Math.max(...gaps),
      long: long.filter(([t]) => t >= file && t <= hashed),
    }
  })
  assert(Number.isFinite(digest.ms) && Number.isFinite(digest.maxGap))
  assert(Number.isFinite(stream.p95Gap) && stream.domBatches > 0)
  assert(stayedUp, 'Streaming interrupted manual scrolling')
  return { cold, warm, history, stream, before, after, digest }
}

async function main() {
  const browser = await chromium.launch({ args: ['--disable-gpu'] })
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const origin = 'http://127.0.0.1:' + server.address().port
    const metadata = {
      revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      entry: readFileSync(join(dist, 'index.html'), 'utf8').match(
        /src="(\/assets\/[^"]+\.js)"/
      )?.[1],
      browser: browser.version(),
      node: process.version,
      cpu: cpus()[0].model,
      os: release(),
      viewport,
    }
    mkdirSync('.cache/performance', { recursive: true })
    for (let round = 0; round <= Number(count); round++) {
      const page = await browser.newPage({ viewport, deviceScaleFactor: 1 })
      const cdp = await page.context().newCDPSession(page)
      const pending = new Set()
      page.on('request', (req) => pending.add(req))
      page.on('requestfinished', (req) => pending.delete(req))
      page.on('requestfailed', (req) => pending.delete(req))
      const errors = []
      page.on('pageerror', (e) => errors.push(e.name))
      page.on('response', (r) => {
        if (r.status() >= 400) errors.push(r.status())
      })
      await page.addInitScript(instrument)
      page.setDefaultTimeout(12000)
      try {
        const sample = await measure(page, origin, cdp, pending)
        assert.deepEqual(errors, [], 'Browser or HTTP errors: ' + errors.join(', '))
        console.log(label, round, sample.cold.ready, sample.history.ms)
        if (round) {
          samples.push(sample)
          writeFileSync(
            '.cache/performance/' + label + '.json',
            JSON.stringify({ metadata, samples }, null, 2)
          )
        }
      } catch (e) {
        console.error(label, round, new URL(page.url()).pathname, errors)
        throw e
      } finally {
        await page.context().close()
      }
    }
  } finally {
    await browser.close()
    server.close()
  }
}
await main()
