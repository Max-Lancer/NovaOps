import { setupServer, type SetupServerApi } from 'msw/node'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

let server: SetupServerApi
let buildSession: typeof import('./db').buildSession

beforeAll(async () => {
  vi.stubEnv('VITE_ENABLE_MOCK', 'full')
  vi.resetModules()
  const db = await import('./db')
  const { handlers } = await import('./handlers')
  buildSession = db.buildSession
  server = setupServer(...handlers)
  server.listen({ onUnhandledRequest: 'error' })
})

afterAll(() => {
  server.close()
  vi.unstubAllEnvs()
})

const request = (username: string, path: string, payload?: Record<string, unknown>, signal?: AbortSignal) => {
  const session = buildSession({ username })
  return fetch('http://localhost:3000/api/agent' + path, {
    method: payload ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + session.accessToken, 'Content-Type': 'application/json' },
    body: payload ? JSON.stringify(payload) : undefined,
    signal,
  })
}

const readChat = async (username: string, content: string, conversationId?: string) => {
  const response = await request(username, '/chat', { content, conversationId })
  expect(response.headers.get('content-type')).toContain('text/event-stream')
  return (await response.text()).trim().split('\n\n').map((frame) => {
    const [event, data] = frame.split('\n')
    return { event: event!.slice(7), data: JSON.parse(data!.slice(6)) }
  })
}

const taskFrameReader = (response: Response) => {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  return {
    async until(event: string): Promise<Record<string, unknown>> {
      for (;;) {
        const boundary = buffer.indexOf('\n\n')
        if (boundary >= 0) {
          const [name, data] = buffer.slice(0, boundary).split('\n')
          buffer = buffer.slice(boundary + 2)
          if (name === 'event: ' + event) return JSON.parse(data!.slice(6))
        } else {
          const { done, value } = await reader.read()
          if (done) throw new Error('SSE ended before ' + event)
          buffer += decoder.decode(value, { stream: true })
        }
      }
    },
    cancel: () => reader.cancel(),
  }
}

const ticketComments = async (id = 'A-TICKET-0001') => {
  const { accessToken } = buildSession({ username: 'admin' })
  const response = await fetch('http://localhost:3000/api/tickets/' + id + '/comments', {
    headers: { Authorization: 'Bearer ' + accessToken },
  })
  const result = await response.json()
  return result.data as Array<{ content: string }>
}

describe('AI demo mock handlers', () => {
  it('diagnoses a VPN ticket with evidence and writes a note only after confirmation', async () => {
    const { accessToken } = buildSession({ username: 'admin' })
    const created = await fetch('http://localhost:3000/api/tickets', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '远程接入频繁断连', description: 'VPN 客户端出现 E806', priority: 'medium' }),
    }).then((response) => response.json())
    const ticketId = created.data.id as string
    const job = await request('admin', '/tasks/diagnosis', { ticketId }).then((response) => response.json())
    const id = job.data.taskId as string
    const stream = taskFrameReader(await request('admin', '/tasks/' + id + '/stream', {}))
    const pending = await stream.until('confirm_required')
    const evidence = await request('admin', '/tasks/' + id + '/evidence').then((response) => response.json())
    expect(evidence.data.some((item: { observationJson: string }) => item.observationJson.includes('VPN 故障排查手册'))).toBe(true)
    const steps = await request('admin', '/tasks/' + id).then((response) => response.json())
    expect(steps.data.steps.find((step: { toolName: string }) => step.toolName === 'kb.search')?.argsJson)
      .toContain('VPN 客户端出现 E806')
    expect(pending.preview).toMatchObject({ ticketId })
    expect(await ticketComments(ticketId)).toHaveLength(0)
    const confirmation = { confirmationId: pending.confirmationId, approved: true }
    expect((await request('admin', '/tasks/' + id + '/confirm', confirmation).then((r) => r.json())).code).toBe(0)
    expect((await stream.until('result')).summary).toContain('待核实信息')
    expect((await request('admin', '/tasks/' + id + '/confirm', confirmation).then((r) => r.json())).code).toBe(409)
    expect(await ticketComments(ticketId)).toHaveLength(1)
    await stream.cancel()
  })

  it('completes ticket diagnosis without confirmation when the knowledge base has no guide', async () => {
    const { accessToken } = buildSession({ username: 'admin' })
    const created = await fetch('http://localhost:3000/api/tickets', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '投影设备故障', description: '屏幕无信号', priority: 'medium' }),
    }).then((response) => response.json())
    const ticketId = created.data.id as string
    const job = await request('admin', '/tasks/diagnosis', { ticketId }).then((response) => response.json())
    const id = job.data.taskId as string
    const stream = taskFrameReader(await request('admin', '/tasks/' + id + '/stream', {}))

    expect((await stream.until('result')).summary).toContain('知识库中没有与查询相关的内容')
    const detail = await request('admin', '/tasks/' + id).then((response) => response.json())
    expect(detail.data.steps.find((step: { toolName: string }) => step.toolName === 'kb.search')?.observationJson)
      .toContain('知识库中没有与查询相关的内容')
    expect(detail.data.steps.some((step: { toolName: string }) => step.toolName === 'ticket.comment')).toBe(false)
    const evidence = await request('admin', '/tasks/' + id + '/evidence').then((response) => response.json())
    expect(evidence.data.some((item: { toolName: string }) => item.toolName === 'kb.search')).toBe(false)
    expect(await ticketComments(ticketId)).toHaveLength(0)
    await stream.cancel()
  })

  it('keeps distinct validation reasons and preserves the supported answer and citation on reload', async () => {
    const question = '模拟检索异常：NovaOps 如何给出引用？'
    const failure = await readChat('admin', question)
    expect(failure.find((frame) => frame.event === 'meta')?.data).toMatchObject({
      validationStatus: 'SERVICE_UNAVAILABLE',
      validationReason: 'vector_store_unavailable',
    })
    const conversationId = failure[0]!.data.conversationId as string
    const success = await readChat('admin', question, conversationId)
    expect(success.find((frame) => frame.event === 'meta')?.data).toMatchObject({
      validationStatus: 'PASSED', retrievedCount: 1, validatedCount: 1,
    })
    const source = success.find((frame) => frame.event === 'citation')?.data.citations[0]

    const detail = await (await request('admin', '/conversations/' + conversationId)).json()
    const saved = detail.data.messages.filter((item: { role: string }) => item.role === 'assistant')
    expect(saved).toHaveLength(2)
    expect(JSON.parse(saved[0].executionJson)).toMatchObject({
      validationStatus: 'SERVICE_UNAVAILABLE',
      validationReason: 'vector_store_unavailable',
    })
    expect(JSON.parse(saved[1].citationsJson)).toEqual([source])
    expect(JSON.parse(saved[1].executionJson).citationChunkIds).toEqual([source.chunkId])
    const otherUserResponse = await (await request('staff', '/conversations/' + conversationId)).json()
    expect(otherUserResponse.code).toBe(404)
  })

  it('distinguishes empty recall from filtered evidence without producing citations', async () => {
    const examples = [
      { question: 'ACME-X9 的错误码怎样处理？', reason: 'no_retrieved_chunks', retrievedCount: 0 },
      { question: '报销凭证应该如何填写？', reason: 'no_validated_chunks', retrievedCount: 1 },
    ]
    await Promise.all(examples.map(async ({ question, reason, retrievedCount }) => {
      const result = await readChat('admin', question)
      expect(result.find((frame) => frame.event === 'meta')?.data).toMatchObject({
        validationStatus: 'NO_EVIDENCE', validationReason: reason, retrievedCount, validatedCount: 0,
      })
      expect(result.find((frame) => frame.event === 'citation')?.data.citations).toEqual([])
    }))
  })

  it('holds a mock workbench write until its owner confirms, then writes exactly once', async () => {
    const note = '已核对本次回归测试的告警记录。'
    const start = await (await request('admin', '/tasks', { goal: '给工单 A-TICKET-0001 添加备注：' + note })).json()
    expect(start.code).toBe(0)
    const path = '/tasks/' + start.data.taskId
    const stream = await request('admin', path + '/stream', {})
    const reader = taskFrameReader(stream)
    try {
      const pending = await reader.until('confirm_required')
      expect(pending.preview).toMatchObject({ ticketId: 'A-TICKET-0001', content: note })
      const detail = await (await request('admin', path)).json()
      expect(detail.data.task.status).toBe('AWAITING_CONFIRM')
      expect(detail.data.pendingConfirmation.confirmationId).toBe(pending.confirmationId)
      expect((await ticketComments()).some((item) => item.content === note)).toBe(false)

      const decision = { confirmationId: pending.confirmationId, approved: true }
      const otherUser = await (await request('staff', path + '/confirm', decision)).json()
      expect(otherUser.code).toBe(404)
      const guest = await (await request('guest', path + '/confirm', decision)).json()
      expect(guest.code).toBe(403)
      const wrongId = await (await request('admin', path + '/confirm', { ...decision, confirmationId: 'wrong' })).json()
      expect(wrongId.code).toBe(409)
      const accepted = await (await request('admin', path + '/confirm', decision)).json()
      expect(accepted.code).toBe(0)
      expect((await reader.until('result')).summary).toContain('已将确认的备注写入')

      const duplicate = await (await request('admin', path + '/confirm', decision)).json()
      expect(duplicate.code).toBe(409)
      expect((await ticketComments()).filter((item) => item.content === note)).toHaveLength(1)
      const evidence = await (await request('admin', path + '/evidence')).json()
      expect(evidence.data).toContainEqual(expect.objectContaining({ toolName: 'ticket.comment', confirmed: true }))
    } finally {
      await reader.cancel()
    }
  })

  it('restores a pending decision from task detail after the SSE is closed', async () => {
    const note = '这条备注会被拒绝。'
    const start = await (await request('admin', '/tasks', { goal: '给工单 A-TICKET-0001 添加备注：' + note })).json()
    expect(start.code).toBe(0)
    const path = '/tasks/' + start.data.taskId
    const stream = new AbortController()
    const reader = taskFrameReader(await request('admin', path + '/stream', {}, stream.signal))
    await reader.until('confirm_required')
    stream.abort()
    const detail = await (await request('admin', path)).json()
    const pending = detail.data.pendingConfirmation
    expect(detail.data.task.status).toBe('AWAITING_CONFIRM')
    expect(pending.preview.content).toBe(note)
    const decision = await (await request('admin', path + '/confirm', {
      confirmationId: pending.confirmationId,
      approved: false,
    })).json()
    expect(decision.code).toBe(0)
    const updated = await (await request('admin', path)).json()
    expect(updated.data.task.resultText).toContain('已拒绝')
    expect(updated.data.steps.at(-1)).toMatchObject({ toolName: 'ticket.comment', status: 'SKIPPED' })
    expect(updated.data.pendingConfirmation).toBeUndefined()
    expect(updated.data.task.eventVersion).toBeGreaterThan(detail.data.task.eventVersion)
    expect(updated.data.timeline.map((item: { type: string }) => item.type)).toEqual(
      ['QUEUED', 'RUNNING', 'STEP', 'AWAITING_CONFIRM', 'REJECTED', 'STEP', 'DONE'],
    )
    expect(updated.data.timeline[2].stepId).toBe(updated.data.steps[0].id)
    expect(updated.data.task.recoveryCount).toBe(0)
    expect((await ticketComments()).some((item) => item.content === note)).toBe(false)
  })
})
