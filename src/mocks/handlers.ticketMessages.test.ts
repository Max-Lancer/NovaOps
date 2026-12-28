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

it('previews only completed tickets with evidence and both permissions', async () => {
  const created = await request('admin', '', 'POST', { title: '交换机异常', description: '排查网络', priority: 'medium' })
  const path = '/' + created.data.id
  const preview = path + '/retrospective/preview'
  expect((await request('admin', preview, 'POST')).code).toBe(409)
  expect((await request('admin', path + '/actions', 'POST', { action: 'assign', assigneeId: 'u-staff' })).code).toBe(0)
  expect((await request('admin', path + '/actions', 'POST', { action: 'close', remark: '恢复端口' })).code).toBe(0)
  expect((await request('guest', preview, 'POST')).code).toBe(403)
  const before = await request('admin', path)
  const result = await request('staff', preview, 'POST')
  expect(result.code).toBe(0)
  expect(result.data.sources).toEqual([{
    id: before.data.timeline[0].id, action: 'close', remark: '恢复端口', createdAt: before.data.timeline[0].createdAt,
  }])
  expect((await request('admin', path)).data).toEqual(before.data)
})

it('keeps drafts private and publishes one reviewed document even after a retry', async () => {
  const created = await request('admin', '', 'POST', { title: '内部标题', description: '内部记录', priority: 'medium' })
  const path = '/' + created.data.id
  await request('admin', path + '/actions', 'POST', { action: 'assign', assigneeId: 'u-staff' })
  await request('admin', path + '/actions', 'POST', { action: 'close', remark: '原始内部备注' })
  const review = path + '/retrospective'
  const preview = await request('staff', review + '/preview', 'POST')
  const draft = { version: 0, sourceIds: [preview.data.sources[0].id], summary: '掉线', resolution: '已恢复', followUp: '观察' }
  const documents = async (suffix = '') => {
    const { accessToken } = buildSession({ username: 'admin' })
    return (await fetch('http://localhost:3000/api/kb/documents' + suffix, {
      headers: { Authorization: 'Bearer ' + accessToken },
    })).json()
  }
  const before = (await documents()).data.total
  expect((await request('staff', review + '/draft', 'PUT', draft)).data.version).toBe(1)
  expect((await request('staff', review + '/draft', 'PUT', draft)).code).toBe(409)
  expect((await request('staff', review + '/publish', 'POST', { version: 1 })).code).toBe(403)
  expect((await documents()).data.total).toBe(before)
  const first = await request('admin', review + '/publish', 'POST', { version: 1 })
  const second = await request('admin', review + '/publish', 'POST', { version: 1 })
  expect(first.data.documentId).toBeTruthy()
  expect(second.data.documentId).toBe(first.data.documentId)
  expect((await documents()).data.total).toBe(before + 1)
  const chunks = await documents('/' + first.data.documentId + '/chunks')
  expect(chunks.data[0].content).toBe('掉线\n\n已恢复\n\n观察')
  const another = await request('admin', '', 'POST', { title: '内部标题排查', description: '核查', priority: 'medium' })
  const match = '/' + another.data.id + '/similar'
  expect((await request('staff', match)).code).toBe(403)
  const candidates = await request('admin', match)
  expect(candidates.data.map((item: { ticketId: string }) => item.ticketId)).toContain(created.data.id)
  expect(JSON.stringify(candidates.data)).not.toContain('原始内部备注')
  expect((await request('admin', path + '/similar')).data).toEqual([])
  expect((await request('staff', review + '/draft')).data.documentId).toBeNull()
})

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
