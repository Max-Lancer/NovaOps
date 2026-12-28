import { outcomeCases } from './taskOutcome.fixtures'
import { defineComponent } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { useAuthStore } from '@/store/auth'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AgentTasks from './tasks.vue'
import { advanceAuthSession } from '@/utils/request/token'
import type * as agentTaskApi from '@/api/agentTask'

enableAutoUnmount(afterEach)

type EventHandler = (event: string, data: Record<string, unknown>) => void

const streamScripts: Array<Array<[string, Record<string, unknown>]>> = []

vi.mock('@/api/agentTask', () => ({
  listTasksApi: vi.fn().mockResolvedValue([]),
  getTaskApi: vi.fn(),
  getTaskAuditsApi: vi.fn().mockResolvedValue([]),
  getTaskEvidenceApi: vi.fn().mockResolvedValue([]),
  getTaskStatsApi: vi.fn(),
  createTaskApi: vi.fn(),
  confirmTaskApi: vi.fn(),
  cancelTaskApi: vi.fn(),
  streamTaskEvents: vi.fn().mockImplementation(async (_id: string, onEvent: EventHandler) => {
    for (const [event, data] of streamScripts.shift() ?? []) {
      onEvent(event, data)
    }
  }),
}))

vi.mock('md-editor-v3', () => ({
  MdPreview: defineComponent({
    name: 'MdPreview',
    props: { editorId: { type: String, required: true }, modelValue: { type: String, required: true } },
    template: '<div class="md-preview-component">{{ modelValue }}</div>',
  }),
}))

const stubs = {
  RouterLink: true,
  'a-card': { props: ['title'], template: '<div><slot name="title" />{{ title }}<slot /></div>' },
  'a-button': { emits: ['click'], props: ['loading'], template: '<button @click="$emit(\'click\', $event)"><slot /></button>' },
  'a-tag': { template: '<span><slot /></span>' },
  'a-alert': { template: '<div class="alert-stub"><slot name="message" />{{ message }}{{ description }}</div>', props: ['message', 'description'] },
  'a-empty': { template: '<div class="empty-stub">{{ description }}</div>', props: ['description'] },
  'a-list': {
    props: ['dataSource'],
    template:
      '<div><template v-for="item in dataSource || []" :key="item.id"><slot name="renderItem" :item="item" /></template><slot /></div>',
  },
  'a-list-item': { emits: ['click'], template: '<div @click="$emit(\'click\')"><slot /></div>' },
  'a-collapse': { template: '<div><slot /></div>' },
  'a-collapse-panel': { props: ['header'], template: '<div class="collapse-panel-stub">{{ header }}<slot /></div>' },
  'a-timeline': { template: '<div class="timeline-stub"><slot /></div>' },
  'a-timeline-item': { template: '<div class="timeline-item-stub"><slot /></div>' },
}

const mountTasks = async () => {
  const pinia = createPinia()
  useAuthStore(pinia).user = {
    id: 'test', username: 'test', displayName: 'Test', roles: [],
    permissions: ['agent:task', 'ticket:view', 'ticket:comment', 'ticket:assign'],
  }
  const wrapper = mount(AgentTasks, { global: { plugins: [pinia], stubs } })
  await flushPromises()
  return wrapper
}

const doneTask = {
  id: 'task-done',
  goal: '查询工单摘要',
  status: 'DONE',
  resultText: '共 3 条工单',
  errorText: null,
  createdAt: '2026-09-03T08:00:00',
  updatedAt: '2026-09-03T08:01:00',
}
const failedTask = {
  id: 'task-failed',
  goal: '转派 VPN 工单',
  status: 'FAILED',
  resultText: null,
  errorText: '已达最大步数上限',
  createdAt: '2026-09-03T09:00:00',
  updatedAt: '2026-09-03T09:02:00',
}

const api = async () => await import('@/api/agentTask') as typeof agentTaskApi & {
  listTasksApi: ReturnType<typeof vi.fn>
  getTaskApi: ReturnType<typeof vi.fn>
  getTaskAuditsApi: ReturnType<typeof vi.fn>
  createTaskApi: ReturnType<typeof vi.fn>
}

describe('AgentTasks', () => {
  beforeEach(async () => {
    streamScripts.length = 0
    vi.clearAllMocks()
    const { listTasksApi, getTaskAuditsApi } = await api()
    vi.mocked(listTasksApi).mockResolvedValue([doneTask, failedTask])
    vi.mocked(getTaskAuditsApi).mockResolvedValue([])
  })

  it.each(outcomeCases)('shows $label from the persisted detail', async ({ detail, message, report }) => {
    const { listTasksApi, getTaskApi, createTaskApi, confirmTaskApi } = await api()
    vi.mocked(listTasksApi).mockResolvedValue([detail.task])
    vi.mocked(getTaskApi).mockResolvedValue(detail)
    const wrapper = await mountTasks()
    await wrapper.get('.task-item').trigger('click')
    await flushPromises()
    expect(wrapper.find('.confirm-link').exists()).toBe(false)
    if (report) await vi.waitFor(() => expect(wrapper.get('.md-preview-component').text()).toContain('报告正文'))
    else expect(wrapper.find('.task-report').exists()).toBe(false)
    if (message === '报告校验失败') expect(wrapper.get('.recovery').text()).toContain('工单备注已写入')
    expect(wrapper.get('.recovery').text()).toContain(message)
    expect(wrapper.text()).not.toContain('private-data')
    expect(createTaskApi).not.toHaveBeenCalled()
    expect(confirmTaskApi).not.toHaveBeenCalled()
  })

  it('rechecks the selected task and opens only authorized evidence without rerunning', async () => {
    const { getTaskApi, getTaskEvidenceApi, createTaskApi, confirmTaskApi } = await api()
    vi.mocked(getTaskApi).mockResolvedValue({ task: doneTask, steps: [] })
    vi.mocked(getTaskEvidenceApi).mockResolvedValueOnce([{
      id: 'e1', taskId: doneTask.id, seq: 1, toolName: 'ticket.detail',
      observationJson: '{"id":"T-1","title":"工单一"}', confirmed: false,
    }])
    const wrapper = await mountTasks()
    await wrapper.get('.task-item').trigger('click')
    await flushPromises()
    const button = (label: string) => wrapper.get('.recovery').findAll('button').find(b => b.text() === label)!
    await button('重新查询详情').trigger('click')
    await flushPromises()
    expect(getTaskApi).toHaveBeenCalledTimes(2)
    await button('查看原始证据').trigger('click')
    await flushPromises()
    expect(wrapper.get('.evidence-actions router-link-stub').attributes('to')).toBe('/ops/ticket/detail/T-1')
    useAuthStore().user!.permissions = ['agent:task']
    await flushPromises()
    expect(wrapper.find('router-link-stub').exists()).toBe(false)
    expect(createTaskApi).not.toHaveBeenCalled()
    expect(confirmTaskApi).not.toHaveBeenCalled()
  })

  it('does not promise automatic retries after a terminal recheck fails', async () => {
    const { getTaskApi } = await api()
    vi.mocked(getTaskApi).mockResolvedValueOnce({ task: doneTask, steps: [] })
      .mockRejectedValueOnce(new Error('offline'))
    const wrapper = await mountTasks()
    await wrapper.get('.task-item').trigger('click')
    await flushPromises()
    await wrapper.findAll('button').find(b => b.text() === '重新查询详情')!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('重新查询失败')
    expect(wrapper.text()).not.toContain('正在重试')
  })

  it('ignores a rerun created in an earlier session', async () => {
    const { createTaskApi, getTaskApi, streamTaskEvents } = await api()
    vi.mocked(getTaskApi).mockResolvedValueOnce({ task: failedTask, steps: [] })
    let complete!: (value: { taskId: string }) => void
    vi.mocked(createTaskApi).mockReturnValueOnce(new Promise(resolve => { complete = resolve }))
    const wrapper = await mountTasks()
    await wrapper.get('.task-rerun button').trigger('click')
    await flushPromises()
    expect(createTaskApi).toHaveBeenCalledTimes(1)
    advanceAuthSession()
    complete({ taskId: 'previous-session' })
    await flushPromises()
    expect(streamTaskEvents).not.toHaveBeenCalled()
  })

  it('lists tasks and filters by status', async () => {
    const wrapper = await mountTasks()

    expect(wrapper.findAll('.task-item')).toHaveLength(2)
    expect(wrapper.text()).toContain('查询工单摘要')

    await wrapper
      .findAll('.filter-chips button')
      .find((button) => button.text() === 'FAILED')!
      .trigger('click')

    expect(wrapper.findAll('.task-item')).toHaveLength(1)
    expect(wrapper.text()).toContain('转派 VPN 工单')
  })

  it('filters review tasks and keeps them out of the rerun path', async () => {
    const { listTasksApi, getTaskApi, createTaskApi } = await api()
    const review = { ...failedTask, id: 'check', status: 'NEEDS_REVIEW', errorText: '无法确定备注是否已写入' }
    vi.mocked(listTasksApi).mockResolvedValueOnce([doneTask, failedTask, review])
    vi.mocked(getTaskApi).mockResolvedValueOnce({ task: review, steps: [] })
    const wrapper = await mountTasks()
    await wrapper.findAll('.filter-chips button').find(button => button.text() === '待人工核对')!.trigger('click')
    expect(wrapper.findAll('.task-item')).toHaveLength(1)
    expect(wrapper.get('.task-meta').text()).toContain('待人工核对')
    expect(wrapper.find('.task-rerun').exists()).toBe(false)
    await wrapper.get('.task-item').trigger('click')
    await flushPromises()
    expect(wrapper.get('.alert-stub').attributes('type')).toBe('warning')
    expect(wrapper.get('.alert-stub').text()).toContain('无法确定备注是否已写入')
    expect(createTaskApi).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('reports a corrupt confirmation in the detail even when the list has a stale status', async () => {
    const { listTasksApi, getTaskApi } = await api()
    const task = { ...doneTask, status: 'AWAITING_CONFIRM' }
    vi.mocked(listTasksApi).mockResolvedValueOnce([task])
    vi.mocked(getTaskApi).mockResolvedValueOnce({ task, steps: [], pendingConfirmationError: '确认记录损坏' })
    const wrapper = await mountTasks()
    await wrapper.get('.task-item').trigger('click')
    await flushPromises()
    expect(wrapper.get('.alert-stub').text()).toContain('确认记录损坏')
    expect(wrapper.get('.task-meta').text()).toContain('待人工核对')
    expect(wrapper.find('.task-rerun').exists()).toBe(false)
    wrapper.unmount()
  })

  it('filters queued retries and ignores a late response for the previous selection', async () => {
    const { listTasksApi, getTaskApi, streamTaskEvents } = await api()
    const retry = { ...doneTask, status: 'RUNNING', phase: 'WAITING_RETRY', retryCount: 2, retryReason: 'MODEL',
      retryAt: '2026-12-15T04:00:00', eventVersion: 4, resultText: null }
    vi.mocked(listTasksApi).mockResolvedValueOnce([failedTask, retry])
    let finish!: (value: agentTaskApi.AgentTaskDetail) => void
    vi.mocked(getTaskApi).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
      .mockResolvedValueOnce({ task: retry, steps: [], timeline: [
        { version: 4, type: 'RETRY', reason: 'MODEL', createdAt: '2026-12-15T03:59:50' },
      ] })
    vi.mocked(streamTaskEvents).mockReturnValueOnce(new Promise(() => {}))
    const wrapper = await mountTasks()
    try {
      await wrapper.findAll('.task-item')[0]!.trigger('click')
      await wrapper.findAll('.filter-chips button').find(b => b.text() === '等待重试')!.trigger('click')
      expect(wrapper.findAll('.task-item')).toHaveLength(1)
      await wrapper.get('.task-item').trigger('click')
      await flushPromises()
      finish({ task: failedTask, steps: [] })
      await flushPromises()
      expect(wrapper.get('.recovery').text()).toContain('重试 2 次')
      expect(wrapper.get('.recovery').text()).toContain('模型服务繁忙')
      expect(wrapper.get('.recovery').text()).toContain('04:00:00')
      expect(wrapper.get('.recovery').text()).toContain('安排重试')
    } finally { wrapper.unmount() }
  })

  it('shows step timeline and audit details of a selected task', async () => {
    const { getTaskApi, getTaskAuditsApi, getTaskEvidenceApi } = await api()
    vi.mocked(getTaskApi).mockResolvedValue({
      task: doneTask,
      steps: [
        {
          id: 's1',
          seq: 1,
          kind: 'tool',
          toolName: 'ticket.search',
          status: 'DONE',
          argsJson: '{"keyword":"VPN"}',
          observationJson: '{"total":3}',
          createdAt: '2026-09-03T08:00:10',
        },
        {
          id: 's2',
          seq: 2,
          kind: 'summary',
          toolName: null,
          status: 'DONE',
          argsJson: null,
          observationJson: null,
          createdAt: '2026-09-03T08:00:20',
        },
      ],
    })
    vi.mocked(getTaskAuditsApi).mockResolvedValue([
      {
        id: 'aud-1',
        taskId: 'task-done',
        source: 'task',
        toolName: 'ticket.search',
        argsDigest: '{"keyword":"VPN"}',
        resultDigest: '{"total":3}',
        writeOperation: false,
        confirmed: null,
        allowed: true,
        createdAt: '2026-09-03T08:00:10',
      },
    ])
    vi.mocked(getTaskEvidenceApi).mockResolvedValue([{
      id: 'task-done:1', taskId: 'task-done', seq: 1, toolName: 'kb.search',
      observationJson: JSON.stringify({ chunks: [{ chunkId: 'chunk-A', content: '完整 VPN 处置手册正文' }] }),
      confirmed: false,
    }])

    const wrapper = await mountTasks()
    await wrapper.get('.task-item').trigger('click')
    await flushPromises()
    await vi.dynamicImportSettled()
    await flushPromises()

    expect(wrapper.findAll('.timeline-item-stub')).toHaveLength(2)
    expect(wrapper.text()).toContain('ticket.search')
    await wrapper.get('.play').trigger('click')
    expect(wrapper.get('.detail').text()).toContain('结果共 3 条')
    await wrapper.get('[aria-label="下一步"]').trigger('click')
    expect(wrapper.get('.detail').text()).toContain('生成任务报告')
    await wrapper.get('[aria-label="上一步"]').trigger('click')
    const actions = await api()
    for (const op of [actions.createTaskApi, actions.streamTaskEvents, actions.cancelTaskApi,
      actions.confirmTaskApi, actions.getTaskEvidenceApi]) expect(op).not.toHaveBeenCalled()
    expect(getTaskApi).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('审计明细')
    expect(wrapper.text()).toContain('放行')
    expect(wrapper.text()).toContain('共 3 条工单')
    await wrapper.findAll('button').find((button) => button.text() === '加载完整证据')!.trigger('click')
    await flushPromises()
    expect(getTaskEvidenceApi).toHaveBeenCalledWith('task-done')
    expect(wrapper.text()).toContain('完整 VPN 处置手册正文')
    expect(wrapper.get('.detail').text()).toContain('没有匹配记录')
    vi.mocked(getTaskApi).mockResolvedValueOnce({ task: failedTask, steps: [] })
    await wrapper.findAll('.task-item')[1]!.trigger('click')
    await flushPromises()
    expect(wrapper.find('.detail').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('完整 VPN 处置手册正文')
    wrapper.unmount()
  })

  it('ignores a late detail response after another task is selected', async () => {
    const { getTaskApi } = await api()
    let resolveFirst!: (detail: agentTaskApi.AgentTaskDetail) => void
    vi.mocked(getTaskApi)
      .mockImplementationOnce(() => new Promise<agentTaskApi.AgentTaskDetail>(resolve => { resolveFirst = resolve }))
      .mockResolvedValueOnce({ task: failedTask, steps: [] })
    const wrapper = await mountTasks()
    await wrapper.findAll('.task-item')[0]!.trigger('click')
    await wrapper.findAll('.task-item')[1]!.trigger('click')
    await flushPromises()
    resolveFirst({ task: doneTask, steps: [] })
    await flushPromises()
    expect(wrapper.get('.task-item.selected').text()).toContain(failedTask.goal)
    expect(wrapper.text()).not.toContain(doneTask.resultText)
  })

  it('checks for a completed write before rerunning a failed task from the list', async () => {
    const { getTaskApi, createTaskApi } = await api()
    vi.mocked(getTaskApi).mockResolvedValue({
      task: failedTask,
      steps: [{ id: 'write', seq: 4, kind: 'tool', toolName: 'ticket.comment', status: 'DONE',
        createdAt: null, observationJson: null, argsJson: null }],
    })
    const wrapper = await mountTasks()
    await wrapper.get('.task-rerun button').trigger('click')
    await flushPromises()
    expect(wrapper.get('.recovery').text()).toContain('工单备注已写入')
    expect(wrapper.find('.task-rerun').exists()).toBe(false)
    expect(createTaskApi).not.toHaveBeenCalled()
  })

  it('reruns a failed task with the same goal and streams the new task', async () => {
    const { createTaskApi, getTaskApi } = await api()
    vi.mocked(getTaskApi).mockResolvedValueOnce({ task: failedTask, steps: [] })
    vi.mocked(createTaskApi).mockResolvedValue({ taskId: 'task-new' })
    streamScripts.push([
      ['plan', { steps: [{ seq: 1, tool: 'ticket.search', title: '检索工单' }] }],
      ['step', { seq: 1, tool: 'ticket.search', title: '检索工单', status: 'DONE', observation: '{"total":1}' }],
      ['result', { summary: '重跑完成' }],
    ])

    const wrapper = await mountTasks()
    await wrapper
      .findAll('.task-item')
      .find((item) => item.text().includes('转派 VPN 工单'))!
      .get('button')
      .trigger('click')
    await flushPromises()
    await vi.dynamicImportSettled()
    await flushPromises()

    expect(createTaskApi).toHaveBeenCalledWith('转派 VPN 工单')
    const { streamTaskEvents } = await api()
    expect(streamTaskEvents).toHaveBeenCalledWith('task-new', expect.any(Function), expect.anything())
    expect(wrapper.text()).toContain('检索工单')
    expect(wrapper.text()).toContain('重跑完成')
  })

  it('shows a rerun that starts waiting for confirmation without another list refresh', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { listTasksApi, getTaskApi, createTaskApi, streamTaskEvents } = await api()
    vi.mocked(listTasksApi).mockResolvedValueOnce([failedTask])
    vi.mocked(createTaskApi).mockResolvedValue({ taskId: 'task-new' })
    vi.mocked(getTaskApi).mockResolvedValueOnce({ task: failedTask, steps: [] }).mockResolvedValue({
      task: {
        id: 'task-new', goal: failedTask.goal, status: 'AWAITING_CONFIRM', createdAt: '', updatedAt: '', eventVersion: 2,
      },
      steps: [],
      pendingConfirmation: { confirmationId: 'confirm-new', tool: 'ticket.comment', title: '新确认', preview: {} },
    })
    vi.mocked(streamTaskEvents).mockReturnValueOnce(new Promise(() => {}))
    const wrapper = await mountTasks()
    try {
      await wrapper.get('.task-rerun button').trigger('click')
      await flushPromises()
      await vi.advanceTimersByTimeAsync(2000)
      await flushPromises()
      expect(listTasksApi).toHaveBeenCalledTimes(1)
      expect(wrapper.findAll('.task-item')).toHaveLength(2)
      expect(wrapper.text()).toContain('等待确认')
      await wrapper.findAll('.filter-chips button').find(button => button.text() === 'AWAITING_CONFIRM')!.trigger('click')
      expect(wrapper.findAll('.task-item')).toHaveLength(1)
      expect(wrapper.get('.confirm-link').attributes('href')).toContain('taskId=task-new')
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it('resumes the selected task after a failed rerun', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const running = {
      id: 'task-a', goal: '运行中的任务', status: 'RUNNING', resultText: null, errorText: null,
      createdAt: '2026-09-03T10:00:00', updatedAt: '2026-09-03T10:00:00', eventVersion: 1,
    }
    const { listTasksApi, getTaskApi, createTaskApi, streamTaskEvents } = await api()
    vi.mocked(listTasksApi).mockResolvedValueOnce([running, failedTask])
    vi.mocked(getTaskApi)
      .mockResolvedValueOnce({ task: running, steps: [] })
      .mockResolvedValueOnce({ task: failedTask, steps: [] })
      .mockResolvedValueOnce({
        task: { ...running, status: 'DONE', resultText: '任务 A 已完成', eventVersion: 4 },
        steps: [],
      })
    vi.mocked(createTaskApi).mockRejectedValueOnce(new Error('创建失败'))
    vi.mocked(streamTaskEvents).mockReturnValue(new Promise(() => {}))
    const wrapper = await mountTasks()
    try {
      await wrapper.findAll('.task-item').find(item => item.text().includes('运行中的任务'))!.trigger('click')
      await flushPromises()
      await wrapper.get('.task-rerun button').trigger('click')
      await flushPromises()
      await wrapper.findAll('.task-item').find(item => item.text().includes('运行中的任务'))!.trigger('click')
      await flushPromises()
      await vi.advanceTimersByTimeAsync(8100)
      await flushPromises()
      await vi.dynamicImportSettled()
      expect(wrapper.text()).toContain('已完成')
      expect(wrapper.text()).toContain('任务 A 已完成')
      const reads = vi.mocked(getTaskApi).mock.calls.length
      await vi.advanceTimersByTimeAsync(8100)
      expect(getTaskApi).toHaveBeenCalledTimes(reads)
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it('does not move focus back when rerun creation fails after another task is selected', async () => {
    const running = {
      id: 'task-a', goal: '运行中的任务', status: 'RUNNING', resultText: null, errorText: null,
      createdAt: '2026-09-03T10:00:00', updatedAt: '2026-09-03T10:00:00', eventVersion: 1,
    }
    const other = { ...doneTask, id: 'task-c', goal: '另一个任务' }
    const { listTasksApi, getTaskApi, createTaskApi, streamTaskEvents } = await api()
    vi.mocked(listTasksApi).mockResolvedValueOnce([running, failedTask, other])
    vi.mocked(getTaskApi).mockImplementation(async (id: string) => ({
      task: id === failedTask.id ? failedTask : id === 'task-c' ? other : running,
      steps: [],
    }))
    vi.mocked(streamTaskEvents).mockReturnValue(new Promise(() => {}))
    let rejectCreate: (error: Error) => void = () => {}
    vi.mocked(createTaskApi).mockReturnValueOnce(new Promise((_resolve, reject) => { rejectCreate = reject }))
    const wrapper = await mountTasks()
    try {
      await wrapper.findAll('.task-item').find(item => item.text().includes('运行中的任务'))!.trigger('click')
      await flushPromises()
      await wrapper.get('.task-rerun button').trigger('click')
      await wrapper.findAll('.task-item').find(item => item.text().includes('另一个任务'))!.trigger('click')
      await flushPromises()
      const subscriptions = vi.mocked(streamTaskEvents).mock.calls.length
      rejectCreate(new Error('创建失败'))
      await flushPromises()
      expect(wrapper.get('.task-item.selected').text()).toContain('另一个任务')
      expect(streamTaskEvents).toHaveBeenCalledTimes(subscriptions)
      expect(wrapper.get('.task-item.selected').text()).not.toContain('运行中的任务')
    } finally {
      wrapper.unmount()
    }
  })

  it('accepts a same-version phase change for an unselected row after the retry deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { listTasksApi } = await api()
    const waiting = {
      ...doneTask, status: 'RUNNING', phase: 'WAITING_RETRY', eventVersion: 5,
    }
    vi.mocked(listTasksApi)
      .mockResolvedValueOnce([waiting])
      .mockResolvedValueOnce([{ ...waiting, phase: 'QUEUED' }])
    const wrapper = await mountTasks()
    try {
      expect(wrapper.get('.task-item').text()).toContain('等待重试')
      await vi.advanceTimersByTimeAsync(10100)
      await flushPromises()
      expect(listTasksApi).toHaveBeenCalledTimes(2)
      expect(wrapper.get('.task-item').text()).toContain('等待执行')
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it('keeps polling a rerun after the selection moves to another task', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { listTasksApi, createTaskApi, getTaskApi, streamTaskEvents } = await api()
    const active = {
      ...doneTask, id: 'new', goal: 'rerun22', status: 'RUNNING', eventVersion: 2, resultText: null,
    }
    const waiting = { ...active, status: 'AWAITING_CONFIRM', eventVersion: 3 }
    vi.mocked(listTasksApi)
      .mockResolvedValueOnce([failedTask, doneTask])
      .mockResolvedValue([waiting, failedTask, doneTask])
    vi.mocked(getTaskApi).mockImplementation(async (id: string) => ({
      task: id === failedTask.id ? failedTask : id === 'new' ? active : { ...doneTask, eventVersion: 7 },
      steps: [],
    }))
    vi.mocked(streamTaskEvents).mockReturnValueOnce(new Promise(() => {}))
    vi.mocked(createTaskApi).mockResolvedValueOnce({ taskId: 'new' })
    const wrapper = await mountTasks()
    try {
      await wrapper.get('.task-rerun button').trigger('click')
      await flushPromises()
      await vi.advanceTimersByTimeAsync(1510)
      await flushPromises()
      expect(wrapper.findAll('.task-item')).toHaveLength(3)
      await wrapper.findAll('.task-item').find(item => item.text().includes(doneTask.goal))!.trigger('click')
      await flushPromises()
      expect(wrapper.get('.task-item.selected').text()).toContain(doneTask.goal)
      const detailReads = vi.mocked(getTaskApi).mock.calls.map(args => args[0])
      await vi.advanceTimersByTimeAsync(21000)
      await flushPromises()
      expect(listTasksApi.mock.calls.length).toBeGreaterThan(1)
      expect(detailReads).toContain('new')
      expect(wrapper.get('.task-item.selected').text()).toContain(doneTask.goal)
      expect(wrapper.findAll('.task-item').find(item => item.text().includes('rerun22'))!.text())
        .toContain('AWAITING_CONFIRM')
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })
})
