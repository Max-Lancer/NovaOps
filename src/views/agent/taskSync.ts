import { getTaskApi, streamTaskEvents } from '@/api/agentTask'
import type { AgentTaskDetail, AgentTaskEventHandler } from '@/api/agentTask'
import { getAuthSessionVersion } from '@/utils/request/token'
import { taskDetailStatus } from './taskStatus'

interface Options {
  snapshot: (detail: AgentTaskDetail) => void
  legacy?: AgentTaskEventHandler
  offline?: () => void
  failed: (error: unknown, permanent: boolean) => void
  done: () => void
}

// SSE may replay the previous worker's history, including an already consumed confirmation.
// Use it to invalidate a snapshot, never to authorize a write or roll back persisted state.
export function observeTask(id: string, options: Options) {
  const auth = getAuthSessionVersion()
  let stopped = false
  let settled = false
  let version = -1
  let epoch = -1
  let stream: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let reconnect: ReturnType<typeof setTimeout> | undefined
  let delay = 1000
  let reading = false
  let dirty = false
  let first = true
  let legacy = Boolean(options.legacy)

  const stop = () => {
    settled = false
    stopped = true
    clearTimeout(timer)
    clearTimeout(reconnect)
    stream?.abort()
    stream = undefined
  }
  const current = (terminalCheck = false) => {
    if (auth !== getAuthSessionVersion()) stop()
    return terminalCheck ? settled : !stopped
  }
  const done = (terminal = false) => {
    stop()
    settled = terminal
    options.done()
  }
  const poll = (ms: number) => {
    clearTimeout(timer)
    if (current()) timer = setTimeout(() => void refresh(), ms)
  }

  async function refresh(terminalCheck = false): Promise<void | false> {
    if (!current(terminalCheck)) return
    if (reading) {
      dirty = true
      return
    }
    reading = true
    clearTimeout(timer)
    try {
      const detail = await getTaskApi(id)
      if (!current(terminalCheck)) return
      if (detail.task.id !== id) throw new Error('任务详情不匹配')
      legacy = false
      const nextVersion = detail.task.eventVersion ?? 0
      const active = ['CREATED', 'RUNNING', 'AWAITING_CONFIRM'].includes(taskDetailStatus(detail))
      // 终态补查只刷新已结束的详情，不能恢复轮询、订阅或确认入口。
      if (terminalCheck && (nextVersion < version || active)) return false
      if (nextVersion >= version) {
        version = nextVersion
        // Same version can cross a retry deadline without a database write.
        const steps = [...new Map(detail.steps.map(step => [step.id, step])).values()]
        steps.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
        const timeline = [...new Map((detail.timeline || []).map(item => [item.version, item])).values()]
          .sort((a, b) => a.version - b.version)
        options.snapshot({ ...detail, steps, timeline })
        if (!active) {
          if (!terminalCheck) done(true)
          return
        }
      }
      if (first && detail.task.eventVersion != null) void connect()
      poll(stream ? 4000 : 1500)
    } catch (error) {
      if (!current(terminalCheck)) return
      const failure = error as { code?: number; response?: { status?: number } }
      const code = failure?.response?.status ?? failure?.code
      const permanent = code === 401 || code === 403 || code === 404
      if (permanent) done()
      else if (terminalCheck) return false
      options.failed(error, permanent)
      if (!permanent) poll(3000)
    } finally {
      reading = false
      if (dirty && current()) {
        dirty = false
        poll(0)
      }
    }
  }

  async function connect() {
    if (!current() || stream) return
    first = false
    const connection = new AbortController()
    stream = connection
    try {
      await streamTaskEvents(id, (event, data) => {
        if (!current() || connection !== stream || (data.taskId && data.taskId !== id)) return
        if (legacy && data.leaseEpoch == null) {
          // Only the original connection to a pre-upgrade backend can emit unversioned UI events.
          options.legacy?.(event, data)
          if (event === 'result' || event === 'error') done()
          return
        }
        legacy = false
        if (typeof data.leaseEpoch === 'number') {
          if (data.leaseEpoch < epoch) return
          epoch = data.leaseEpoch
        }
        if (event !== 'audit') poll(40)
      }, connection.signal)
    } catch {
      // Another instance may not have a local stream. The durable endpoint remains available.
    } finally {
      if (current() && stream === connection) {
        stream = undefined
        legacy = false
        options.offline?.()
        void refresh()
        reconnect = setTimeout(connect, delay)
        delay = Math.min(delay * 2, 15000)
      }
    }
  }

  if (options.legacy) {
    poll(1500)
    void connect()
  } else {
    void refresh()
  }
  // 终态可以手动重查，保留已知版本。切换任务、撤权或退出后不能恢复旧订阅。
  const recheck = () => {
    if (reading) return
    return refresh(settled)
  }
  return { stop, refresh, recheck, get settled() { return settled } }
}
