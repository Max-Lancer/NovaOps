import { setupServer, type SetupServerApi } from 'msw/node'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

let server: SetupServerApi
let buildSession: typeof import('./db').buildSession
let roles: typeof import('./db').roles
let saveMockRole: typeof import('./db').saveMockRole
let setMockUserRole: typeof import('./db').setMockUserRole

beforeAll(async () => {
  vi.stubEnv('VITE_ENABLE_MOCK', 'full')
  vi.resetModules()
  const db = await import('./db')
  buildSession = db.buildSession
  roles = db.roles
  saveMockRole = db.saveMockRole
  setMockUserRole = db.setMockUserRole
  const { handlers } = await import('./handlers')
  server = setupServer(...handlers)
  server.listen({ onUnhandledRequest: 'error' })
})

afterAll(() => {
  server.close()
  vi.unstubAllEnvs()
})

async function call(username: string, path: string, method = 'GET', data?: Record<string, unknown>) {
  const { accessToken } = buildSession({ username })
  const response = await fetch('http://localhost:3000/api' + path, {
    method, headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
    body: data ? JSON.stringify(data) : undefined,
  })
  return response.json()
}

async function asset(name: string) {
  const created = await call('admin', '/assets', 'POST', { name, type: 'network', spec: '24 口', location: '2F' })
  expect(created.code).toBe(0)
  return created.data.id as string
}

it('runs inspection to ticket once with default staff permissions and keeps live ticket status', async () => {
  const assetId = await asset('测试交换机')
  const other = await asset('隔壁交换机')
  const path = '/assets/' + assetId + '/inspections'
  const checks = { title: '网络巡检', checkNames: ['运行状态', '告警'] }
  expect((await call('guest', path)).code).toBe(403)
  const created = await call('staff', path, 'POST', checks)
  expect(created.code).toBe(0)
  const id = created.data.inspection.id as string
  const detail = path + '/' + id
  expect((await call('staff', '/assets/' + other + '/inspections/' + id)).code).toBe(404)
  expect((await call('staff', detail + '/ticket', 'POST')).code).toBe(409)
  const invalid = await call('staff', detail + '/complete', 'POST', {
    results: [{ itemNo: 1, result: 'normal' }, { itemNo: 2, result: 'abnormal', note: '   ' }],
  })
  expect(invalid.code).toBe(400)
  const completed = await call('staff', detail + '/complete', 'POST', {
    results: [{ itemNo: 1, result: 'normal' }, { itemNo: 2, result: 'abnormal', note: '端口告警' }],
  })
  expect(completed.data.inspection.status).toBe('abnormal')
  const first = await call('staff', detail + '/ticket', 'POST')
  expect(first.code).toBe(0)
  const ticket = first.data.inspection.ticket.id
  expect((await call('staff', detail + '/ticket', 'POST')).data.inspection.ticket.id).toBe(ticket)
  expect((await call('staff', '/tickets/' + ticket)).data.assetIds).toEqual([assetId])
  expect((await call('staff', '/tickets/' + ticket)).data.description).toContain('端口告警')
  expect((await call('staff', '/tickets/' + ticket + '/actions', 'POST', { action: 'assign', assigneeId: 'u-staff' })).code).toBe(0)
  expect((await call('staff', path)).data.list[0].ticket.status).toBe('processing')

  saveMockRole(undefined, { name: '只读资产', description: '', permissions: ['asset:view'] })
  const viewOnly = roles.find(role => role.name === '只读资产')!
  expect(setMockUserRole('u-tom', viewOnly.id)).toBe(true)
  const readonlyRow = (await call('tom', detail)).data.inspection
  expect(readonlyRow.hasTicket).toBe(true)
  expect(readonlyRow.ticket).toBeNull()
  expect((await call('tom', '/assets/' + assetId)).data.relatedTickets).toEqual([])
  expect((await call('staff', '/tickets/' + ticket + '/actions', 'POST', { action: 'transfer', assigneeId: 'u-tom' })).code).toBe(0)
  expect((await call('tom', '/tickets/' + ticket)).code).toBe(0)
  const assignedLink = { id: ticket, status: 'processing', mode: 'detail' }
  expect((await call('tom', detail)).data.inspection.ticket).toEqual(assignedLink)
  expect((await call('tom', path)).data.list[0].ticket).toEqual(assignedLink)

  await call('admin', '/assets/' + assetId + '/actions', 'POST', { action: 'scrap' })
  expect((await call('staff', detail)).code).toBe(0)
  expect((await call('staff', path, 'POST', checks)).code).toBe(409)
})
