import { getAccessToken, getAuthSessionVersion } from '@/utils/request/token'
import type { AgentSseEvent, ChatSseEvent, TaskSseEvent } from '@/types/agent'

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api'

//两条链路的已知事件全集：聊天（RAG/CHAT）与任务工作台各一份，供未知事件告警时参考
const CHAT_EVENTS: ChatSseEvent[] = [
  'route',
  'plan',
  'step',
  'delta',
  'citation',
  'evidence',
  'meta',
  'done',
  'error',
]
const TASK_EVENTS: TaskSseEvent[] = ['plan', 'step', 'audit', 'confirm_required', 'result', 'error']
const KNOWN_EVENTS: readonly string[] = [...CHAT_EVENTS, ...TASK_EVENTS]

const parseFrame = (frame: string) => {
  let event = 'message'
  const dataLines: string[] = []
  for (const line of frame.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim()
    if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
  }
  //SSE 规范要求多行 data 以换行拼接，JSON 载荷通常是单行，但网关可能拆行
  return { event, data: dataLines.join('\n') }
}

interface SseOptions {
  events: readonly string[]
  serviceName: string
}

const DEFAULT_OPTIONS: SseOptions = { events: KNOWN_EVENTS, serviceName: '问答服务' }

export const streamSse = async <E extends string = AgentSseEvent>(
  path: string,
  body: unknown,
  onEvent: (event: E, data: Record<string, unknown>) => void,
  signal: AbortSignal,
  retry = true,
  options: SseOptions = DEFAULT_OPTIONS,
): Promise<void> => {
  signal.throwIfAborted()
  const sessionVersion = getAuthSessionVersion()
  const ensureCurrentSession = () => {
    signal.throwIfAborted()
    if (sessionVersion !== getAuthSessionVersion()) throw new DOMException('登录会话已变更', 'AbortError')
  }
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getAccessToken()}` },
    body: JSON.stringify(body),
    signal,
  })

  // SSE 既可能收到 HTTP 401，也可能收到状态 200 的统一业务错误响应。
  const refreshAndRetry = async () => {
    ensureCurrentSession()
    const { useAuthStore } = await import('@/store/auth')
    const { pinia } = await import('@/store')
    ensureCurrentSession()
    await useAuthStore(pinia).refresh()
    ensureCurrentSession()
    return streamSse(path, body, onEvent, signal, false, options)
  }
  try {
    ensureCurrentSession()
  } catch (error) {
    await response.body?.cancel().catch(() => {})
    throw error
  }
  if (response.status === 401 && retry) {
    await response.body?.cancel().catch(() => {})
    return refreshAndRetry()
  }
  if (!response.ok || !response.body) {
    throw new Error(response.status === 401 ? '登录状态已失效' : options.serviceName + '连接失败')
  }
  const contentType = response.headers.get('Content-Type')?.toLowerCase() || ''
  if (!contentType.includes('text/event-stream')) {
    const raw = await response.text()
    ensureCurrentSession()
    let message = options.serviceName + '返回了无法识别的响应'
    let payload: { code?: unknown; message?: unknown } | undefined
    try {
      payload = JSON.parse(raw)
    } catch {
      // 非 JSON 响应使用统一提示，避免把网关 HTML 直接展示给用户
    }
    if (payload?.code === 401 && retry) return refreshAndRetry()
    if (typeof payload?.message === 'string' && payload.message.trim()) message = payload.message
    throw new Error(message)
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  //读循环无论正常结束、抛错还是 abort，都必须释放 reader 并取消流，
  //否则连接与流锁会一直挂住直到 GC
  try {
    while (true) {
      const { done, value } = await reader.read()
      ensureCurrentSession()
      buffer = (buffer + decoder.decode(value, { stream: !done })).replace(/\r\n/g, '\n')
      let boundary = buffer.indexOf('\n\n')
      while (boundary >= 0) {
        const frame = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        const { event, data } = parseFrame(frame)
        if (data) {
          let payload: Record<string, unknown> | undefined
          try {
            payload = JSON.parse(data) as Record<string, unknown>
          } catch {
            //单帧 JSON 损坏只丢弃这一帧，不中断整条流
            payload = undefined
          }
          if (payload) {
            //未知事件不再静默丢弃：告警后仍投递给调用方，避免引擎新增事件类型时被吞掉
            if (!options.events.includes(event)) {
              console.warn('[sse] unknown event:', event)
            }
            //onEvent 抛出的业务错误（如 error 事件）要向上传播给调用方处理
            ensureCurrentSession()
            onEvent(event as E, payload)
          }
        }
        boundary = buffer.indexOf('\n\n')
      }
      if (done) break
    }
  } finally {
    reader.releaseLock()
    await response.body!.cancel().catch(() => {})
  }
}
