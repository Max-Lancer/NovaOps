import assert from 'node:assert/strict'
import { preview } from 'vite'

export function stream(res, event, data) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
  res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n')
}

export async function app(t, browser) {
  const permissions = [
    'agent:chat',
    'agent:task',
    'ticket:view',
    'ticket:comment',
    'kb:view',
    'kb:edit',
  ]
  const menus = [
    {
      path: '/kb/list',
      component: 'KbListView',
      name: 'KbList',
      title: '知识库',
      permission: 'kb:view',
    },
  ]
  const routes = {
    'POST /auth/login': () => ({ accessToken: 'fixture', refreshToken: 'fixture' }),
    'GET /auth/me': () => ({
      id: 'sample',
      username: 'sample',
      displayName: '测试用户',
      roles: [],
      permissions,
    }),
    'GET /auth/menu': () => ({ permissions, menus }),
    'GET /agent/conversations': () => [{ id: 'history', title: '固定长会话' }],
    'GET /agent/tasks': () => [],
    'GET /agent/tasks/stats': () => ({
      total: 0,
      byStatus: {},
      writeOperations: 0,
      confirmedOperations: 0,
      successRate: 0,
      avgSteps: 0,
    }),
  }
  const requests = []
  const failures = []

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost')
    const key = req.method + ' ' + url.pathname
    requests.push(key)
    try {
      if (!Object.hasOwn(routes, key)) throw new Error('Unmatched request')
      // Drain binary chunks without retaining their contents.
      const json = req.headers['content-type']?.includes('application/json')
      let body = ''
      if (json) req.setEncoding('utf8')
      for await (const part of req) if (json) body += part
      const data = routes[key]({
        res,
        params: url.searchParams,
        body: body ? JSON.parse(body) : undefined,
      })
      if (res.headersSent || res.destroyed) return
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify({ code: 0, data }))
    } catch {
      failures.push(key)
      res.destroy()
    }
  }

  // Disable the development proxy. Each case gets its own origin and browser storage.
  const server = await preview({
    configFile: false,
    preview: { host: '127.0.0.1', port: 0, strictPort: true },
    plugins: [
      {
        name: 'fixture-api',
        configurePreviewServer(server) {
          server.middlewares.use('/api', handle)
        },
      },
    ],
  })
  t.after(async () => {
    server.httpServer.closeAllConnections()
    await server.close()
    assert.deepEqual(failures, [])
  })
  const baseURL = 'http://127.0.0.1:' + server.httpServer.address().port
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1440, height: 900 },
    serviceWorkers: 'block',
  })
  t.after(() => context.close())
  await context.route('**/*', (route) =>
    new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort()
  )
  const page = await context.newPage()
  page.setDefaultTimeout(12000)
  page.on('pageerror', (error) => failures.push(error.name))

  async function login(path) {
    await page.goto('/login?redirect=' + encodeURIComponent(path))
    await page.locator('.login-page input').first().fill('sample')
    await page.locator('input[type=password]').fill('fixture')
    await page.locator('button[type=submit]').click()
  }
  return { page, login, routes, requests, permissions }
}
