import { defineComponent } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AgentTasks from './tasks.vue'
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
  'a-card': { props: ['title'], template: '<div><slot name="title" />{{ title }}<slot /></div>' },
  'a-button': { props: ['loading'], template: '<button @click="$emit(\'click\', $event)"><slot /></button>' },
  'a-tag': { template: '<span><slot /></span>' },
  'a-alert': { template: '<div class="alert-stub"><slot name="message" />{{ message }}{{ description }}</div>', props: ['message', 'description'] },
  'a-empty': { template: '<div class="empty-stub">{{ description }}</div>', props: ['description'] },
  'a-list': {
    props: ['dataSource'],
    template:
      '<div><template v-for="item in dataSource || []" :key="item.id"><slot name="renderItem" :item="item" /></template><slot /></div>',
  },
  'a-list-item': { template: '<div @click="$emit(\'click\')"><slot /></div>' },
  'a-collapse': { template: '<div><slot /></div>' },
  'a-collapse-panel': { props: ['header'], template: '<div class="collapse-panel-stub">{{ header }}<slot /></div>' },
  'a-timeline': { template: '<div class="timeline-stub"><slot /></div>' },
  'a-timeline-item': { template: '<div class="timeline-item-stub"><slot /></div>' },
}

const mountTasks = async () => {
  const wrapper = mount(AgentTasks, { global: { plugins: [createPinia()], stubs } })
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
    expect(wrapper.text()).toContain('审计明细')
    expect(wrapper.text()).toContain('放行')
    expect(wrapper.text()).toContain('共 3 条工单')
    await wrapper.findAll('button').find((button) => button.text() === '加载完整证据')!.trigger('click')
    await flushPromises()
    expect(getTaskEvidenceApi).toHaveBeenCalledWith('task-done')
    expect(wrapper.text()).toContain('完整 VPN 处置手册正文')
  })

  it('reruns a failed task with the same goal and streams the new task', async () => {
    const { createTaskApi } = await api()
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
})
