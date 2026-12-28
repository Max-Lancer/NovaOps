import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { extname, join } from 'node:path'

export const chunks = Array.from({ length: 120 }, (_, i) => '片段' + (i + 1) + '。')
const messages = Array.from({ length: 200 }, (_, i) => ({
  id: 'm-' + i,
  role: i % 2 ? 'assistant' : 'user',
  content:
    i % 2
      ? '### 处理建议 ' +
        i +
        '\n\n' +
        '检查网络连通性，记录设备状态并复核结果。'.repeat(3 + (i % 7)) +
        '\n\n- 查看设备日志\n- 核对告警时间\n\n记录结束' +
        i
      : '为什么出现网络告警 ' + i + '？',
}))
const permissions = ['agent:chat', 'agent:task', 'kb:view', 'kb:edit']
const menus = [
  { path: '/home', component: 'HomeView', name: 'Home', title: '工作台' },
  {
    path: '/kb/list',
    component: 'KbListView',
    name: 'KbList',
    title: '知识库',
    permission: 'kb:view',
  },
]
const api = {
  '/auth/login': { accessToken: 'fixture', refreshToken: 'fixture' },
  '/auth/me': { id: 'sample', username: 'sample', displayName: '测试用户', roles: [], permissions },
  '/auth/menu': { permissions, menus },
  '/agent/tasks': [],
  '/agent/tasks/stats': { total: 0, byStatus: {}, writeOperations: 0 },
  '/agent/conversations': [{ id: 'history', title: '固定长会话' }],
  '/agent/conversations/history': { id: 'history', messages },
  '/kb/documents': { list: [], total: 0 },
  '/kb/uploads/init': { instant: true, documentId: 'sample' },
}

function sendStream(response) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
  let index = 0
  const timer = setInterval(() => {
    const data = { conversationId: 'history', content: chunks[index++] }
    response.write('event: delta\ndata: ' + JSON.stringify(data) + '\n\n')
    if (index === chunks.length) {
      clearInterval(timer)
      response.end('event: done\ndata: {}\n\n')
    }
  }, 12)
  response.on('close', () => clearInterval(timer))
}

// Only serve the built app and deterministic fixtures. No proxy or external backend.
export function fixtureServer(dist) {
  const cache = new Map()
  const mime = {
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.html': 'text/html',
    '.svg': 'image/svg+xml',
  }
  return createServer((request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname
    if (path.startsWith('/api/')) {
      request.resume()
      const key = path.slice(4)
      if (key === '/agent/chat') return sendStream(response)
      if (!Object.hasOwn(api, key)) return response.writeHead(404).end()
      response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      return response.end(JSON.stringify({ code: 0, data: api[key] }))
    }
    const file =
      /^\/assets\/[\w.-]+$/.test(path) || ['/vite.svg', '/login-hero.svg'].includes(path)
        ? path
        : '/index.html'
    if (path.startsWith('/assets/') && file === '/index.html') return response.writeHead(404).end()
    try {
      if (!cache.has(file)) cache.set(file, gzipSync(readFileSync(join(dist, file))))
      response.writeHead(200, {
        'Content-Type': mime[extname(file)] || 'application/octet-stream',
        'Cache-Control': file === '/index.html' ? 'no-store' : 'public, max-age=2592000, immutable',
        'Content-Security-Policy': "connect-src 'self'",
        'Content-Encoding': 'gzip',
      })
      response.end(cache.get(file))
    } catch {
      response.writeHead(404).end()
    }
  })
}
