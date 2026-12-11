import { setupServer, type SetupServerApi } from 'msw/node'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

let server: SetupServerApi
let buildSession: typeof import('./db').buildSession

beforeAll(async () => {
  vi.stubEnv('VITE_ENABLE_MOCK', 'full')
  vi.resetModules()
  buildSession = (await import('./db')).buildSession
  const { handlers } = await import('./handlers')
  server = setupServer(...handlers)
  server.listen({ onUnhandledRequest: 'error' })
})

afterAll(() => {
  server.close()
  vi.unstubAllEnvs()
})

async function request(username: string, path: string, method = 'GET', body?: Record<string, unknown>) {
  const { accessToken } = buildSession({ username })
  const response = await fetch('http://localhost:3000/api/tickets' + path, {
    method, headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  })
  return response.json()
}

it('keeps handoff separate from unread messages and blocks the old assignee', async () => {
  const created = await request('admin', '', 'POST', { title: '网络断连', description: '需要排查', priority: 'medium' })
  const id = created.data.id as string
  const path = '/' + id + '/messages'
  const summaries = '/message-summaries?ticketIds=' + id
  expect((await request('admin', path)).code).toBe(409)
  expect((await request('admin', '/' + id + '/actions', 'POST', { action: 'assign', assigneeId: 'u-staff' })).code).toBe(0)
  expect((await request('guest', path)).code).toBe(404)

  const draft = { clientMessageId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', content: '请提供错误码' }
  const first = await request('staff', path, 'POST', draft)
  expect(first.code).toBe(0)
  expect((await request('staff', path, 'POST', draft)).data.id).toBe(first.data.id)
  expect((await request('admin', summaries)).data[0].unreadCount).toBe(1)
  expect((await request('staff', summaries)).data[0].unreadCount).toBe(0)
  await request('admin', path + '/read', 'PUT', { lastReadId: first.data.id })
  await request('admin', path + '/read', 'PUT', { lastReadId: 0 })
  expect((await request('admin', summaries)).data[0].unreadCount).toBe(0)

  expect((await request('admin', '/' + id + '/actions', 'POST', { action: 'transfer', assigneeId: 'u-tom' })).code).toBe(0)
  expect((await request('staff', path)).code).toBe(404)
  expect((await request('staff', summaries)).data).toEqual([])
  expect((await request('tom', path)).data.messages).toHaveLength(1)
  expect((await request('tom', summaries)).data).toEqual([{ ticketId: id, unreadCount: 0, handoffPending: true }])
  await request('tom', path + '/read', 'PUT', { lastReadId: first.data.id })
  expect((await request('tom', summaries)).data[0].handoffPending).toBe(false)
})
