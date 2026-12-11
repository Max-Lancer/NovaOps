import { afterEach, describe, expect, it, vi } from 'vitest'
import { advanceAuthSession } from '@/utils/request/token'
import { streamSse } from './sse'

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }))
vi.mock('@/store/auth', () => ({ useAuthStore: () => ({ refresh }) }))
vi.mock('@/store', () => ({ pinia: {} }))

vi.mock(import('@/utils/request/token'), async (importOriginal) => ({
  ...await importOriginal(),
  getAccessToken: () => 'test-token',
}))

describe('streamSse', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    refresh.mockReset()
  })

  it('forwards route and original evidence events', async () => {
    const frames = [
      'event: route\ndata: {"route":"RAG","reason":"具体问题"}\n\n',
      'event: evidence\ndata: {"evidence":[{"chunkId":"chunk-12","content":"raw"}]}\n\n',
      'event: done\ndata: {}\n\n',
    ].join('')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(frames, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    })))
    const events: string[] = []

    await streamSse('/agent/chat', { content: 'question' }, (event) => events.push(event), new AbortController().signal)

    expect(events).toEqual(['route', 'evidence', 'done'])
  })

  it('throws the API message when HTTP 200 contains a JSON error envelope', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ code: 500, message: '服务异常，请稍后重试' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json;charset=UTF-8' },
        }),
      ),
    )

    await expect(
      streamSse('/agent/chat', { content: '如何使用当前知识库？' }, vi.fn(), new AbortController().signal),
    ).rejects.toThrow('服务异常，请稍后重试')
  })

  it('dispatches plan and step SSE frames', async () => {
    const stream = [
      'event: plan\ndata: {"steps":[{"action":"search_kb","status":"pending"}]}\n\n',
      'event: step\ndata: {"action":"search_kb","status":"running","at":1725300000000}\n\n',
    ].join('')
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream;charset=UTF-8' } }),
      ),
    )
    const onEvent = vi.fn()

    await streamSse('/agent/chat', { content: '问题' }, onEvent, new AbortController().signal)

    expect(onEvent).toHaveBeenNthCalledWith(1, 'plan', {
      steps: [{ action: 'search_kb', status: 'pending' }],
    })
    expect(onEvent).toHaveBeenNthCalledWith(2, 'step', {
      action: 'search_kb',
      status: 'running',
      at: 1725300000000,
    })
  })

  it('delivers task events and unknown events, skipping broken frames without ending the stream', async () => {
    const stream = [
      'event: plan\ndata: {"steps":[{"seq":1,"tool":"ticket.search"}]}\n\n',
      'event: audit\ndata: {"tool":"ticket.transfer","write":true}\n\n',
      'event: confirm_required\ndata: {"confirmationId":"confirm-123","tool":"ticket.transfer"}\n\n',
      'event: result\ndata: {"summary":"任务完成"}\n\n',
      'event: heartbeat\ndata: {"ts":1725300000}\n\n',
      'event: step\ndata: {"seq":1,"tool":"broken\n\n',
      'event: done\ndata: {}\n\n',
    ].join('')
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream;charset=UTF-8' } }),
      ),
    )
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const events: Array<[string, Record<string, unknown>]> = []

    await streamSse('/agent/tasks/task-1/stream', {}, (event, data) => events.push([event, data]), new AbortController().signal)

    expect(events.map(([event]) => event)).toEqual([
      'plan',
      'audit',
      'confirm_required',
      'result',
      'heartbeat',
      'done',
    ])
    expect(events[2]?.[1]).toEqual({ confirmationId: 'confirm-123', tool: 'ticket.transfer' })
    expect(warnSpy).toHaveBeenCalledWith('[sse] unknown event:', 'heartbeat')
    warnSpy.mockRestore()
  })

  it('refreshes once when a stream request returns a JSON business 401', async () => {
    refresh.mockResolvedValue(undefined)
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 401, message: 'token 无效' }), {
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response('event: ready\ndata: {}\n\n', {
        headers: { 'Content-Type': 'text/event-stream' },
      }))
    vi.stubGlobal('fetch', fetch)
    const onEvent = vi.fn()

    await streamSse('/tickets/message-events', {}, onEvent, new AbortController().signal, true, {
      events: ['ready'], serviceName: '工单消息',
    })

    expect(refresh).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(onEvent).toHaveBeenCalledWith('ready', {})
  })

  it('does not retry an old 401 stream using the next session', async () => {
    let resolveFetch!: (response: Response) => void
    const fetch = vi.fn().mockReturnValue(new Promise((resolve) => { resolveFetch = resolve }))
    vi.stubGlobal('fetch', fetch)
    const request = streamSse('/agent/tasks/old/stream', {}, vi.fn(), new AbortController().signal)
    advanceAuthSession()
    resolveFetch(new Response(null, { status: 401 }))

    await expect(request).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
