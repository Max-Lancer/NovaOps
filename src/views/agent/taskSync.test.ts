import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getTaskApi, streamTaskEvents } from '@/api/agentTask'
import type { AgentTaskDetail } from '@/api/agentTask'
import { observeTask } from './taskSync'

vi.mock('@/api/agentTask', () => ({ getTaskApi: vi.fn(), streamTaskEvents: vi.fn() }))

const detail = (eventVersion: number, status = 'RUNNING'): AgentTaskDetail => ({
  task: { id: 'job', goal: '诊断', createdAt: '', updatedAt: '', status, eventVersion },
  steps: [],
})

describe('task snapshot reconciliation', () => {
  beforeEach(() => { vi.resetAllMocks(); vi.useFakeTimers() })
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })

  it('rechecks a terminal detail once, preserving version and disposal boundaries', async () => {
    const callbacks = { snapshot: vi.fn(), done: vi.fn(), failed: vi.fn() }
    vi.mocked(getTaskApi).mockResolvedValueOnce(detail(8, 'DONE')).mockResolvedValueOnce(detail(9, 'DONE'))
    const observer = observeTask('job', callbacks)
    await vi.advanceTimersByTimeAsync(0)
    await Promise.all([observer.recheck(), observer.recheck()])
    expect(callbacks.snapshot.mock.lastCall?.[0].task.eventVersion).toBe(9)
    expect(streamTaskEvents).not.toHaveBeenCalled()
    vi.mocked(getTaskApi).mockResolvedValueOnce(detail(7, 'AWAITING_CONFIRM'))
    await observer.recheck()
    expect(callbacks.snapshot).toHaveBeenCalledTimes(2)
    vi.mocked(getTaskApi).mockRejectedValueOnce(new Error('offline'))
    expect(await observer.recheck()).toBe(false)
    await vi.advanceTimersByTimeAsync(10000)
    expect(callbacks.failed).not.toHaveBeenCalled()
    expect(getTaskApi).toHaveBeenCalledTimes(4)
    observer.stop()
    await observer.recheck()
    await vi.advanceTimersByTimeAsync(5000)
    expect(getTaskApi).toHaveBeenCalledTimes(4)
  })

  it('does not reopen a terminal task from a same-version pending snapshot', async () => {
    const callbacks = { snapshot: vi.fn(), done: vi.fn(), failed: vi.fn() }
    vi.mocked(getTaskApi).mockResolvedValueOnce(detail(8, 'DONE'))
      .mockResolvedValueOnce(detail(8, 'AWAITING_CONFIRM'))
    const observer = observeTask('job', callbacks)
    await vi.advanceTimersByTimeAsync(0)
    await observer.recheck()
    expect(callbacks.snapshot).toHaveBeenCalledTimes(1)
    expect(streamTaskEvents).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(10000)
    expect(getTaskApi).toHaveBeenCalledTimes(2)
  })

  it('stops manual reads permanently after access is revoked', async () => {
    const callbacks = { snapshot: vi.fn(), done: vi.fn(), failed: vi.fn() }
    const denied = { response: { status: 403 } }
    vi.mocked(getTaskApi).mockResolvedValueOnce(detail(8, 'DONE')).mockRejectedValueOnce(denied)
    const observer = observeTask('job', callbacks)
    await vi.advanceTimersByTimeAsync(0)
    await observer.recheck()
    await observer.recheck()
    expect(callbacks.failed).toHaveBeenCalledWith(denied, true)
    expect(getTaskApi).toHaveBeenCalledTimes(2)
    expect(streamTaskEvents).not.toHaveBeenCalled()
  })

  it('reconnects to a new instance, ignores old replay and deduplicates stable IDs', async () => {
    const callbacks = { snapshot: vi.fn(), done: vi.fn(), failed: vi.fn(), offline: vi.fn(), legacy: vi.fn() }
    const step = { id: 's2', seq: 2, kind: 'tool', status: 'DONE', toolName: 'kb.search',
      argsJson: null, observationJson: null, createdAt: null }
    const event = { version: 4, type: 'STEP', stepId: 's2', createdAt: '' }
    vi.mocked(getTaskApi)
      .mockResolvedValueOnce({ ...detail(4), steps: [step, { ...step, id: 's1', seq: 1 }, step], timeline: [event, event] })
      .mockResolvedValueOnce(detail(2, 'AWAITING_CONFIRM'))
      .mockResolvedValueOnce(detail(6, 'DONE'))
    vi.mocked(streamTaskEvents).mockRejectedValueOnce(new Error('disconnected'))
      .mockReturnValueOnce(new Promise(() => {}))
    observeTask('job', callbacks)
    await vi.advanceTimersByTimeAsync(1000)
    expect(callbacks.offline).toHaveBeenCalledTimes(1)
    expect(streamTaskEvents).toHaveBeenCalledTimes(2)
    const snapshot: AgentTaskDetail = callbacks.snapshot.mock.calls[0]![0]
    expect(snapshot.steps.map(item => item.id)).toEqual(['s1', 's2'])
    expect(snapshot.timeline).toHaveLength(1)
    const [, replay, signal] = vi.mocked(streamTaskEvents).mock.calls[1]!
    replay('confirm_required', { leaseEpoch: 2, confirmationId: 'old' })
    replay('confirm_required', { leaseEpoch: 2, confirmationId: 'old' })
    await vi.advanceTimersByTimeAsync(50)
    expect(callbacks.snapshot).toHaveBeenCalledTimes(1)
    replay('result', { leaseEpoch: 1, summary: 'outdated' })
    replay('result', { taskId: 'other', leaseEpoch: 3 })
    await vi.advanceTimersByTimeAsync(50)
    expect(getTaskApi).toHaveBeenCalledTimes(2)
    replay('result', { leaseEpoch: 3 })
    await vi.advanceTimersByTimeAsync(50)
    expect(callbacks.legacy).not.toHaveBeenCalled()
    expect(callbacks.snapshot.mock.lastCall?.[0].task.status).toBe('DONE')
    expect(callbacks.done).toHaveBeenCalledTimes(1)
    expect(signal.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(20000)
    expect(streamTaskEvents).toHaveBeenCalledTimes(2)
    expect(getTaskApi).toHaveBeenCalledTimes(3)
  })

  it('stops polling and closes the stream when access is revoked', async () => {
    const callbacks = { snapshot: vi.fn(), done: vi.fn(), failed: vi.fn() }
    const denied = Object.assign(new Error('denied'), { code: 403 })
    vi.mocked(getTaskApi).mockResolvedValueOnce(detail(1, 'AWAITING_CONFIRM')).mockRejectedValue(denied)
    vi.mocked(streamTaskEvents).mockReturnValue(new Promise(() => {}))
    observeTask('job', callbacks)
    await vi.advanceTimersByTimeAsync(30000)
    expect(callbacks.failed).toHaveBeenCalledWith(denied, true)
    expect(callbacks.done).toHaveBeenCalledTimes(1)
    expect(vi.mocked(streamTaskEvents).mock.calls[0]![2].aborted).toBe(true)
    expect(getTaskApi).toHaveBeenCalledTimes(2)
  })

  it('recovers from a failed detail read and stops a silent connection after navigation', async () => {
    const callbacks = { snapshot: vi.fn(), done: vi.fn(), failed: vi.fn() }
    vi.mocked(getTaskApi).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(detail(7))
    vi.mocked(streamTaskEvents).mockReturnValue(new Promise(() => {}))
    const watch = observeTask('job', callbacks)
    await vi.advanceTimersByTimeAsync(3000)
    expect(callbacks.failed).toHaveBeenCalledTimes(1)
    expect(callbacks.snapshot).toHaveBeenCalledTimes(1)
    watch.stop()
    vi.mocked(streamTaskEvents).mock.calls[0]![1]('error', {})
    await vi.advanceTimersByTimeAsync(10000)
    expect(getTaskApi).toHaveBeenCalledTimes(2)
    expect(callbacks.done).not.toHaveBeenCalled()
  })
})
