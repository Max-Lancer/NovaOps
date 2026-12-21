import assert from 'node:assert/strict'

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:8088')

async function get(path, type) {
  const response = await fetch(new URL(path, base), {
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  })
  assert.equal(response.status, 200, path + ' HTTP ' + response.status)
  const contentType = response.headers.get('content-type') ?? ''
  const cache = response.headers.get('cache-control') ?? ''
  console.log(path, response.status, contentType, cache)
  assert.match(contentType, type, path + ' unexpected Content-Type')
  return { response, cache }
}

async function entry(path) {
  const { response, cache } = await get(path, /^text\/html\b/i)
  assert.match(cache, /(?:^|,)\s*no-store\s*(?:,|$)/i, path + ' must not be cached')
  return response.text()
}

const html = await entry('/index.html')
for (const route of ['/login', '/agent/console', '/ops/ticket/detail/example']) {
  assert.ok((await entry(route)) === html, route + ' did not serve index.html')
}

// Use the deployed entry so stale references and missing bundles fail the check.
const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+-[\w-]+\.(js|css))"/g)]
for (const ext of ['js', 'css']) {
  assert.ok(
    assets.some(([, , kind]) => kind === ext),
    'missing hashed ' + ext + ' in index.html'
  )
}
for (const [, path, ext] of assets) {
  const { response, cache } = await get(
    path,
    ext === 'js' ? /^(application|text)\/javascript\b/i : /^text\/css\b/i
  )
  assert.match(cache, /(?:^|,)\s*max-age=2592000\s*(?:,|$)/i, path + ' expected 30 days')
  assert.match(cache, /(?:^|,)\s*immutable\s*(?:,|$)/i, path + ' expected immutable')
  assert.ok((await response.arrayBuffer()).byteLength, path + ' is empty')
}

const { response } = await get('/api/health', /^application\/json\b/i)
assert.equal((await response.json()).status, 'UP', 'backend is not UP')
console.log('SPA, assets and API checks passed')
