import { outcomeCases } from './taskOutcome.fixtures'
import { defineComponent } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { useAuthStore } from '@/store/auth'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cancelTaskApi, confirmTaskApi, createTaskApi, createTicketDiagnosisApi, getTaskApi, getTaskEvidenceApi, listTasksApi, streamTaskEvents } from '@/api/agentTask'
import { advanceAuthSession } from '@/utils/request/token'
import AgentConsole from './console.vue'

enableAutoUnmount(afterEach)

type EventHandler = (event: string, data: Record<string, unknown>) => void

const streamScripts: Array<Array<[string, Record<string, unknown>]>> = []
const confirmCalls: Array<{ id: string; confirmationId: string; approved: boolean }> = []

vi.mock('@/api/agentTask', () => ({
  createTaskApi: vi.fn().mockResolvedValue({ taskId: 'task-1' }),
  createTicketDiagnosisApi: vi.fn().mockResolvedValue({ taskId: 'task-diagnosis' }),
  confirmTaskApi: vi.fn().mockImplementation(async (id: string, confirmationId: string, approved: boolean) => {
    confirmCalls.push({ id, confirmationId, approved })
    return { approved }
  }),
  cancelTaskApi: vi.fn(),
  getTaskApi: vi.fn(),
  getTaskAuditsApi: vi.fn().mockResolvedValue([]),
  getTaskEvidenceApi: vi.fn().mockResolvedValue([]),
  getTaskStatsApi: vi.fn().mockResolvedValue({
    total: 4,
    byStatus: { DONE: 2, FAILED: 1, RUNNING: 1 },
    successRate: 0.5,
    avgSteps: 2.5,
    writeOperations: 3,
    confirmedOperations: 2,
  }),
  listTasksApi: vi.fn().mockResolvedValue([]),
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
  'a-textarea': {
    props: ['value'],
    template: '<textarea :value="value" @input="$emit(\'update:value\', $event.target.value)" />',
  },
  'a-button': { template: '<button @click="$emit(\'click\', $event)"><slot /></button>' },
  'a-steps': { template: '<div class="steps-stub"><slot /></div>' },
  'a-step': {
    props: ['title', 'description'],
    template: '<div class="step-stub">{{ title }} {{ description }}</div>',
  },
  'a-timeline': { template: '<div class="timeline-stub"><slot /></div>' },
  'a-timeline-item': { template: '<div class="timeline-item-stub"><slot /></div>' },
  'a-tag': { template: '<span><slot /></span>' },
  'a-collapse': { template: '<div><slot /></div>' },
  'a-collapse-panel': { template: '<div><slot /></div>' },
  'a-alert': { template: '<div class="alert-stub"><slot name="message" />{{ message }}{{ description }}</div>', props: ['message', 'description'] },
  'a-modal': {
    props: ['open'],
    template: '<div class="modal-stub" v-if="open"><slot /><slot name="footer" /></div>',
  },
  'a-list': {
    props: ['dataSource'],
    template:
      '<div><template v-for="item in dataSource || []" :key="item.id"><slot name="renderItem" :item="item" /></template><slot /></div>',
  },
  'a-list-item': { template: '<div><slot /></div>' },
  'a-empty': { template: '<div class="empty-stub" />' },
}

const mountConsole = async (path = '/agent/console') => {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/agent/console', name: 'AgentConsole', component: AgentConsole }],
  })
  await router.push(path)
  const pinia = createPinia()
  useAuthStore(pinia).user = {
    id: 'test', username: 'test', displayName: 'Test', roles: [],
    permissions: ['agent:task', 'ticket:view', 'ticket:comment', 'ticket:assign'],
  }
  const wrapper = mount(AgentConsole, { global: { plugins: [pinia, router], stubs } })
  await flushPromises()
  return wrapper
}

describe('AgentConsole', () => {
  beforeEach(() => {
    streamScripts.length = 0
    confirmCalls.length = 0
    vi.clearAllMocks()
    vi.mocked(getTaskApi).mockReset()
    vi.mocked(listTasksApi).mockResolvedValue([])
  })

  it.each(outcomeCases)('shows $label from the persisted detail', async ({ detail, message, report }) => {
    vi.mocked(getTaskApi).mockResolvedValue(detail)
    const wrapper = await mountConsole('/agent/console?taskId=example')
    expect(wrapper.find('.modal-stub').exists()).toBe(false)
    if (report) await vi.waitFor(() => expect(wrapper.get('.md-preview-component').text()).toContain('报告正文'))
    else expect(wrapper.find('.task-report').exists()).toBe(false)
    if (message === '报告校验失败') expect(wrapper.get('.recovery').text()).toContain('工单备注已写入')
    expect(wrapper.get('.recovery').text()).toContain(message)
    if (detail.task.status === 'DONE' && message !== '写入结果待核实') {
      expect(wrapper.get('.recovery').text()).not.toContain('写入结果待核实')
    }
    if (detail.task.status === 'DONE' && message === '写入结果待核实') {
      expect(wrapper.get('.recovery').text()).toContain('第 1 步 · 工单备注已写入')
      expect(wrapper.findAll('button').find(b => b.text() === '启动任务')!.attributes('disabled')).toBeDefined()
      await wrapper.findAll('button').find(b => b.text() === '新建任务')!.trigger('click')
      expect(wrapper.get('textarea').element.value).toBe('')
    }
    if (detail.task.status === 'FAILED') {
      const start = wrapper.findAll('button').find(button => button.text() === '启动任务')!
      expect(start.attributes('disabled')).toBeDefined()
      await start.trigger('click')
      expect(wrapper.text()).toContain('任务未生成报告')
    }
    expect(wrapper.text()).not.toContain('private-data')
    expect(createTaskApi).not.toHaveBeenCalled()
    expect(confirmTaskApi).not.toHaveBeenCalled()
  })

  it('keeps a failed terminal recheck read-only and allows another check', async () => {
    const task = { id: 'finished', status: 'DONE', goal: '核实', createdAt: '', updatedAt: '' }
    vi.mocked(getTaskApi).mockResolvedValueOnce({ task, steps: [] })
      .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ task, steps: [] })
    const wrapper = await mountConsole('/agent/console?taskId=finished')
    const recheck = wrapper.findAll('button').find(b => b.text() === '重新查询详情')!
    await recheck.trigger('click')
    await flushPromises()
    expect(wrapper.findAll('button').some(b => b.text() === '停止')).toBe(false)
    expect(wrapper.text()).toContain('重新查询失败')
    await recheck.trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('重新查询失败')
    expect(getTaskApi).toHaveBeenCalledTimes(3)
    expect(cancelTaskApi).not.toHaveBeenCalled()
  })

  it('cannot submit a pending approval after the role loses comment permission', async () => {
    const task = { id: 'revoke', goal: '写入备注', status: 'AWAITING_CONFIRM', createdAt: '', updatedAt: '' }
    vi.mocked(getTaskApi).mockResolvedValue({
      task, steps: [], pendingConfirmation: { confirmationId: 'pending', tool: 'ticket.comment', title: '备注' },
    })
    const wrapper = await mountConsole('/agent/console?taskId=revoke')
    const approve = wrapper.get('.modal-stub').findAll('button').find(item => item.text() === '确认执行')!
    useAuthStore().user!.permissions = ['agent:task']
    await flushPromises()
    await approve.trigger('click')
    await flushPromises()
    expect(wrapper.find('.modal-stub').exists()).toBe(true)
    expect(wrapper.text()).toContain('仍可拒绝')
    expect(confirmTaskApi).not.toHaveBeenCalled()
    await wrapper.get('.modal-stub').findAll('button').find(item => item.text() === '拒绝')!.trigger('click')
    await flushPromises()
    expect(confirmTaskApi).toHaveBeenCalledWith('revoke', 'pending', false)
  })

  it('keeps a pending confirmation after approve fails with 403', async () => {
    const task = { id: 'denied-approve', goal: '诊断', status: 'AWAITING_CONFIRM', createdAt: '', updatedAt: '' }
    const waiting = {
      task, steps: [], pendingConfirmation: { confirmationId: 'still-open', tool: 'ticket.comment', title: '备注' },
    }
    vi.mocked(getTaskApi).mockResolvedValue(waiting)
    vi.mocked(confirmTaskApi).mockRejectedValueOnce(Object.assign(new Error('无权查看工单'), { code: 403 }))
    const wrapper = await mountConsole('/agent/console?taskId=denied-approve')
    await wrapper.get('.modal-stub').findAll('button').find(item => item.text() === '确认执行')!.trigger('click')
    await flushPromises()
    expect(wrapper.find('.modal-stub').exists()).toBe(true)
    expect(wrapper.get('.modal-stub').text()).toContain('备注')
  })

  it('allows only one decision while submitting and hides the action on permission loss', async () => {
    const task = { id: 'decision', goal: '核对', status: 'AWAITING_CONFIRM', createdAt: '', updatedAt: '' }
    vi.mocked(getTaskApi).mockResolvedValue({
      task, steps: [], pendingConfirmation: { confirmationId: 'one', tool: 'ticket.comment', title: '备注' },
    })
    let finish!: (value: Awaited<ReturnType<typeof confirmTaskApi>>) => void
    vi.mocked(confirmTaskApi).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const wrapper = await mountConsole('/agent/console?taskId=decision')
    const button = wrapper.get('.modal-stub').findAll('button').find(item => item.text() === '确认执行')!
    await Promise.all([button.trigger('click'), button.trigger('click')])
    expect(confirmTaskApi).toHaveBeenCalledTimes(1)
    useAuthStore().user!.permissions = ['agent:task']
    await flushPromises()
    expect(wrapper.find('.modal-stub').exists()).toBe(true)
    expect(wrapper.get('.modal-stub').findAll('button').find(item => item.text() === '确认执行')!.attributes('disabled')).toBeDefined()
    finish({ taskId: task.id, approved: true })
    await flushPromises()
    expect(confirmTaskApi).toHaveBeenCalledTimes(1)
  })

  it('runs a task and renders plan, steps, durations and result', async () => {
    streamScripts.push([
      ['plan', { steps: [{ seq: 1, tool: 'ticket.search', title: '检索工单', why: '找到目标工单' }], at: 500 }],
      ['step', { seq: 1, tool: 'ticket.search', title: '检索工单', status: 'DONE', observation: '{"total":1}', at: 1000 }],
      ['step', { seq: 2, tool: 'kb.search', title: '检索知识库', status: 'DONE', observation: '{"hits":2}', at: 2500 }],
      ['result', { summary: '任务完成报告', at: 3000 }],
    ])
    const wrapper = await mountConsole()

    await wrapper.get('textarea').setValue('查一下 VPN 工单')
    await wrapper.findAll('button').find((button) => button.text() === '启动任务')!.trigger('click')
    await flushPromises()
    await vi.dynamicImportSettled()
    await flushPromises()

    expect(wrapper.text()).toContain('检索工单')
    expect(wrapper.text()).toContain('找到目标工单')
    expect(wrapper.text()).toContain('任务完成报告')
    expect(wrapper.get('.md-preview-component').text()).toContain('任务完成报告')
    // 每步相对耗时（相邻事件 at 差）与报告卡总耗时（plan→result）
    expect(wrapper.text()).toContain('1.5s')
    expect(wrapper.text()).toContain('总耗时 2.5s')
  })

  it('renders task statistics cards on mount', async () => {
    const wrapper = await mountConsole()

    expect(wrapper.text()).toContain('总任务数')
    expect(wrapper.text()).toContain('成功率')
    expect(wrapper.text()).toContain('写操作确认率')
    expect(wrapper.text()).toContain('4')
    expect(wrapper.text()).toContain('50%')
    expect(wrapper.text()).toContain('67%')
  })

  it('asks for confirmation on confirm_required and sends approval', async () => {
    streamScripts.push([
      ['confirm_required', {
        seq: 1,
        tool: 'ticket.assign',
        title: '指派工单',
        confirmationId: 'confirm-123',
        preview: { ticketId: 'A-1', assignee: 'Jerry' },
      }],
    ])
    const wrapper = await mountConsole()

    await wrapper.get('textarea').setValue('指派工单')
    await wrapper.findAll('button').find((button) => button.text() === '启动任务')!.trigger('click')
    await flushPromises()

    expect(wrapper.get('.modal-stub').text()).toContain('指派工单')
    expect(wrapper.get('.modal-stub').text()).toContain('Jerry')

    await wrapper.get('.modal-stub').findAll('button').find((button) => button.text() === '确认执行')!.trigger('click')
    await flushPromises()

    expect(confirmCalls).toEqual([{ id: 'task-1', confirmationId: 'confirm-123', approved: true }])
  })

  it('renders error events as alert', async () => {
    streamScripts.push([
      ['error', { message: '已达最大步数上限' }],
    ])
    const wrapper = await mountConsole()

    await wrapper.get('textarea').setValue('会失败的任务')
    await wrapper.findAll('button').find((button) => button.text() === '启动任务')!.trigger('click')
    await flushPromises()

    expect(wrapper.get('.alert-stub').text()).toContain('已达最大步数上限')
  })

  it('blocks resubmission and clears confirmation when live execution needs review', async () => {
    streamScripts.push([
      ['confirm_required', { confirmationId: 'old', title: '已失效确认' }],
      ['error', { status: 'NEEDS_REVIEW', message: '备注写入结果不明确' }],
    ])
    const wrapper = await mountConsole()
    await wrapper.get('textarea').setValue('写入工单备注')
    const start = wrapper.findAll('button').find(button => button.text() === '启动任务')!
    await start.trigger('click')
    await flushPromises()
    expect(wrapper.find('.modal-stub').exists()).toBe(false)
    expect(wrapper.get('.alert-stub').text()).toContain('待人工核对')
    expect(wrapper.get('.alert-stub').text()).toContain('备注写入结果不明确')
    expect(start.attributes('disabled')).toBeDefined()
    await start.trigger('click')
    expect(createTaskApi).toHaveBeenCalledTimes(1)
    await wrapper.findAll('button').find(button => button.text() === '新建任务')!.trigger('click')
    await flushPromises()
    expect(wrapper.get('textarea').element.value).toBe('')
    expect(wrapper.find('.alert-stub').exists()).toBe(false)
    wrapper.unmount()
  })

  it.each([
    { status: 'NEEDS_REVIEW', errorText: '请检查工单备注', pendingConfirmationError: undefined },
    { status: 'AWAITING_CONFIRM', errorText: '', pendingConfirmationError: '确认记录损坏' },
  ])('stops polling and keeps history visible for $status requiring review', async detail => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const task = { id: 'check', goal: '添加备注', createdAt: '', updatedAt: '', ...detail }
    vi.mocked(listTasksApi).mockResolvedValueOnce([{ ...task }])
    vi.mocked(getTaskApi).mockResolvedValueOnce({
      task,
      pendingConfirmationError: detail.pendingConfirmationError,
      pendingConfirmation: { confirmationId: 'stale', tool: 'ticket.comment', title: '已失效确认' },
      steps: [{ id: 's1', seq: 1, kind: 'tool', toolName: 'ticket.detail', status: 'DONE',
        argsJson: null, observationJson: '已读取工单', createdAt: '' }],
    })
    const wrapper = await mountConsole('/agent/console?taskId=check')
    try {
      expect(wrapper.get('.alert-stub').text()).toContain(detail.pendingConfirmationError || detail.errorText)
      expect(wrapper.find('.modal-stub').exists()).toBe(false)
      expect(wrapper.find('.timeline-stub').exists()).toBe(true)
      expect(wrapper.get('.recent-item').text()).toContain('待人工核对')
      await vi.advanceTimersByTimeAsync(3500)
      expect(getTaskApi).toHaveBeenCalledTimes(1)
      expect(confirmTaskApi).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it('submits a pinned ticket diagnosis from the workbench', async () => {
    const wrapper = await mountConsole('/agent/console?ticketId=T-7')
    expect(wrapper.text()).toContain('工单辅助诊断')
    await wrapper.findAll('button').find((button) => button.text() === '开始诊断')!.trigger('click')
    await flushPromises()
    expect(createTicketDiagnosisApi).toHaveBeenCalledWith('T-7')
    expect(createTaskApi).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('clears the previous ticket and ignores late stream events', async () => {
    let finish!: () => void
    vi.mocked(streamTaskEvents).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const wrapper = await mountConsole('/agent/console?ticketId=A')
    try {
      await wrapper.findAll('button').find(button => button.text() === '开始诊断')!.trigger('click')
      await flushPromises()
      const [, emit, signal] = vi.mocked(streamTaskEvents).mock.calls[0]!
      emit('result', { summary: '旧报告' })
      emit('confirm_required', { confirmationId: 'old', title: '旧确认' })
      await flushPromises()
      expect(wrapper.vm.$router.currentRoute.value.query.taskId).toBe('task-diagnosis')
      expect(wrapper.text()).toContain('旧报告')
      // A delayed confirmation after the terminal result must not reopen the dialog.
      expect(wrapper.find('.modal-stub').exists()).toBe(false)
      await wrapper.vm.$router.push('/agent/console?ticketId=B&taskId=task-diagnosis')
      emit('result', { summary: '延迟报告' })
      emit('confirm_required', { confirmationId: 'late' })
      finish()
      await flushPromises()
      expect(wrapper.vm.$router.currentRoute.value.query).toEqual({ ticketId: 'B' })
      expect(getTaskApi).not.toHaveBeenCalled()
      expect(signal.aborted).toBe(true)
      expect(wrapper.text()).not.toMatch(/旧报告|延迟报告|执行中/)
      expect(wrapper.find('.modal-stub').exists()).toBe(false)
      expect(wrapper.text()).toContain('开始诊断')
    } finally {
      wrapper.unmount()
    }
  })

  it('ignores a diagnosis created after navigation to another ticket', async () => {
    let resolve!: (value: { taskId: string }) => void
    vi.mocked(createTicketDiagnosisApi).mockReturnValueOnce(new Promise(done => { resolve = done }))
    const wrapper = await mountConsole('/agent/console?ticketId=A')
    try {
      await wrapper.findAll('button').find(button => button.text() === '开始诊断')!.trigger('click')
      await flushPromises()
      await wrapper.vm.$router.push('/agent/console?ticketId=B')
      resolve({ taskId: 'late' })
      await flushPromises()
      expect(wrapper.vm.$router.currentRoute.value.query).toEqual({ ticketId: 'B' })
      expect(streamTaskEvents).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })

  it('preserves the new ticket history when the previous detail arrives late', async () => {
    const detail = (id: string) => ({
      task: { id, goal: id, status: 'DONE', resultText: id + '报告', createdAt: '', updatedAt: '' },
      steps: [],
    })
    let resolve!: (value: ReturnType<typeof detail>) => void
    vi.mocked(getTaskApi).mockReturnValueOnce(new Promise(done => { resolve = done }))
      .mockResolvedValueOnce(detail('new'))
    const wrapper = await mountConsole('/agent/console?ticketId=A&taskId=old')
    try {
      await wrapper.vm.$router.push('/agent/console?ticketId=B&taskId=new')
      await flushPromises()
      resolve(detail('old'))
      await flushPromises()
      expect(wrapper.text()).toContain('new报告')
      expect(wrapper.text()).not.toContain('old报告')
    } finally {
      wrapper.unmount()
    }
  })

  it('keeps the new confirmation when the previous submission finishes', async () => {
    const detail = (id: string) => ({
      task: { id, goal: id, status: 'AWAITING_CONFIRM', createdAt: '', updatedAt: '' },
      steps: [],
      pendingConfirmation: { confirmationId: id, tool: 'ticket.comment', title: id, preview: {} },
    })
    vi.mocked(getTaskApi).mockResolvedValueOnce(detail('old')).mockResolvedValueOnce(detail('new'))
    let finish!: (value: Awaited<ReturnType<typeof confirmTaskApi>>) => void
    vi.mocked(confirmTaskApi).mockReturnValueOnce(new Promise(done => { finish = done }))
    const wrapper = await mountConsole('/agent/console?ticketId=A&taskId=old')
    try {
      await wrapper.get('.modal-stub').findAll('button').find(button => button.text() === '确认执行')!.trigger('click')
      await wrapper.vm.$router.push('/agent/console?ticketId=B&taskId=new')
      await flushPromises()
      finish({ taskId: 'old', approved: true })
      await flushPromises()
      expect(wrapper.get('.modal-stub').text()).toContain('new')
      expect(getTaskApi).toHaveBeenCalledTimes(2)
    } finally {
      wrapper.unmount()
    }
  })

  it('opens the confirmation for each direct task URL', async () => {
    const pending = (id: string) => ({
      task: { id, goal: '处理 ' + id, status: 'AWAITING_CONFIRM', createdAt: '', updatedAt: '' },
      steps: [],
      pendingConfirmation: { confirmationId: 'confirm-' + id, tool: 'ticket.comment', title: '备注 ' + id, preview: {} },
    })
    vi.mocked(getTaskApi).mockResolvedValueOnce(pending('one')).mockResolvedValueOnce(pending('two'))
    const first = await mountConsole('/agent/console?taskId=one')
    expect(first.get('.modal-stub').text()).toContain('备注 one')
    first.unmount()
    const second = await mountConsole('/agent/console?taskId=two')
    expect(second.get('.modal-stub').text()).toContain('备注 two')
    expect(getTaskApi).toHaveBeenNthCalledWith(1, 'one')
    expect(getTaskApi).toHaveBeenNthCalledWith(2, 'two')
    second.unmount()
  })

  it('renders recovery counters and suppresses a replayed consumed approval', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const task = { id: 'replay', goal: '处理', status: 'AWAITING_CONFIRM', createdAt: '', updatedAt: '',
      recoveryCount: 2, retryCount: 1, eventVersion: 5 }
    const waiting = { task, pendingConfirmation: { confirmationId: 'used', tool: 'ticket.comment', title: '备注' }, steps: [] }
    vi.mocked(getTaskApi).mockResolvedValueOnce(waiting).mockResolvedValueOnce(waiting)
      .mockResolvedValueOnce({ task: { ...task, eventVersion: 7, status: 'RUNNING', phase: 'RECOVERING' }, steps: [] })
    vi.mocked(streamTaskEvents).mockReturnValueOnce(new Promise(() => {}))
    const wrapper = await mountConsole('/agent/console?taskId=replay')
    try {
      expect(wrapper.get('.recovery').text()).toContain('恢复 2 次')
      await wrapper.get('.modal-stub').findAll('button').find(b => b.text() === '确认执行')!.trigger('click')
      await flushPromises()
      expect(wrapper.find('.modal-stub').exists()).toBe(false)
      await wrapper.get('textarea').setValue('编辑中的目标')
      const replay = vi.mocked(streamTaskEvents).mock.calls[0]![1]
      replay('confirm_required', { confirmationId: 'used', leaseEpoch: 1 })
      await vi.advanceTimersByTimeAsync(50)
      expect(wrapper.get('.recovery').text()).toContain('恢复中')
      expect(wrapper.get('textarea').element.value).toBe('编辑中的目标')
      expect(wrapper.find('.modal-stub').exists()).toBe(false)
      expect(confirmTaskApi).toHaveBeenCalledTimes(1)
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it('restores confirm dialog from pending task detail and re-pulls detail after approval', async () => {
    const task = { id: 'task-h1', goal: '转派工单', status: 'AWAITING_CONFIRM', createdAt: '', updatedAt: '' }
    vi.mocked(listTasksApi).mockResolvedValue([task])
    vi.mocked(getTaskApi)
      .mockResolvedValueOnce({
        task,
        steps: [],
        pendingConfirmation: {
          confirmationId: 'confirm-789',
          tool: 'ticket.assign',
          title: '指派工单',
          preview: { ticketId: 'A-1', assignee: 'Jerry' },
        },
      })
      // 确认成功后重拉的详情：挂起已消失
      .mockResolvedValueOnce({ task: { ...task, status: 'RUNNING' }, steps: [] })

    const wrapper = await mountConsole()
    await wrapper.get('.recent-item').trigger('click')
    await flushPromises()
    await vi.dynamicImportSettled()
    await flushPromises()

    expect(wrapper.get('.modal-stub').text()).toContain('指派工单')
    expect(wrapper.get('.modal-stub').text()).toContain('Jerry')

    await wrapper.get('.modal-stub').findAll('button').find((button) => button.text() === '确认执行')!.trigger('click')
    await flushPromises()

    expect(confirmCalls).toEqual([{ id: 'task-h1', confirmationId: 'confirm-789', approved: true }])
    expect(getTaskApi).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.modal-stub').exists()).toBe(false)
  })

  it('follows the original task after a cancellation conflict', async () => {
    const task = { id: 'task-1', goal: '写备注', status: 'RUNNING', createdAt: '', updatedAt: '' }
    vi.mocked(streamTaskEvents).mockReturnValueOnce(new Promise(() => {}))
    vi.mocked(cancelTaskApi).mockRejectedValueOnce({ response: { data: { message: '工单已写入' } } })
    vi.mocked(getTaskApi).mockResolvedValueOnce({ task, steps: [] })
    const wrapper = await mountConsole()
    await wrapper.get('textarea').setValue('写备注')
    await wrapper.findAll('button').find(b => b.text() === '启动任务')!.trigger('click')
    await flushPromises()
    await wrapper.findAll('button').find(b => b.text() === '停止')!.trigger('click')
    await flushPromises()
    expect(getTaskApi).toHaveBeenCalledWith('task-1')
    expect(wrapper.text()).toContain('未能停止任务。工单已写入')
    expect(createTaskApi).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('keeps a queued task cancellable after the stream ends without a result', async () => {
    const task = { id: 'task-1', goal: '写备注', status: 'RUNNING', createdAt: '', updatedAt: '' }
    vi.mocked(getTaskApi).mockResolvedValueOnce({ task, steps: [] })
      .mockResolvedValueOnce({ task: { ...task, status: 'CANCELLED', errorText: '用户取消任务' }, steps: [] })
    const wrapper = await mountConsole()
    await wrapper.get('textarea').setValue('写备注')
    await wrapper.findAll('button').find(b => b.text() === '启动任务')!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('正在定期查询任务进度')
    await wrapper.findAll('button').find(b => b.text() === '停止')!.trigger('click')
    await flushPromises()
    expect(cancelTaskApi).toHaveBeenCalledExactlyOnceWith('task-1', expect.any(Number))
    expect(wrapper.text()).toContain('用户取消任务')
    expect(wrapper.text()).not.toContain('正在定期查询任务进度')
    wrapper.unmount()
  })

  it('cancels only the ID returned by a stopped create and leaves the newer run active', async () => {
    let resolveStopped!: (data: { taskId: string }) => void
    let finishLatest!: () => void
    vi.mocked(createTaskApi)
      .mockResolvedValueOnce({ taskId: 'previous' })
      .mockReturnValueOnce(new Promise((resolve) => { resolveStopped = resolve }))
      .mockResolvedValueOnce({ taskId: 'latest' })
    vi.mocked(streamTaskEvents)
      .mockImplementationOnce(async (_id, emit) => { emit('result', { summary: '前一次完成' }) })
      .mockReturnValueOnce(new Promise((resolve) => { finishLatest = resolve }))
    const wrapper = await mountConsole()
    const start = async (goal: string) => {
      await wrapper.get('textarea').setValue(goal)
      await wrapper.findAll('button').find((button) => button.text() === '启动任务')!.trigger('click')
      await flushPromises()
    }
    await start('前一次任务')
    await start('创建请求仍在等待的任务')
    await wrapper.findAll('button').find((button) => button.text() === '停止')!.trigger('click')
    expect(cancelTaskApi).not.toHaveBeenCalled()

    await start('当前任务')
    resolveStopped({ taskId: 'stopped' })
    await flushPromises()
    expect(cancelTaskApi).toHaveBeenCalledExactlyOnceWith('stopped', expect.any(Number))
    expect(vi.mocked(streamTaskEvents).mock.calls.map(([id]) => id)).toEqual(['previous', 'latest'])
    const [, latestEvent, latestSignal] = vi.mocked(streamTaskEvents).mock.calls[1]!
    expect(latestSignal.aborted).toBe(false)
    expect(wrapper.text()).toContain('执行中…')

    latestEvent('result', { summary: '当前任务结果' })
    finishLatest()
    await flushPromises()
    expect(wrapper.text()).toContain('当前任务结果')
    wrapper.unmount()
  })

  it('ignores old SSE events and late history detail after starting the live task', async () => {
    const history = { id: 'history', goal: '历史目标', status: 'AWAITING_CONFIRM', createdAt: '', updatedAt: '' }
    let resolveHistory!: (detail: Awaited<ReturnType<typeof getTaskApi>>) => void
    let finishOld!: () => void
    let finishLive!: () => void
    vi.mocked(listTasksApi).mockResolvedValueOnce([history])
    vi.mocked(getTaskApi).mockReturnValueOnce(new Promise((resolve) => { resolveHistory = resolve }))
    vi.mocked(createTaskApi)
      .mockResolvedValueOnce({ taskId: 'old-live' })
      .mockResolvedValueOnce({ taskId: 'new-live' })
    vi.mocked(streamTaskEvents)
      .mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve }))
      .mockReturnValueOnce(new Promise((resolve) => { finishLive = resolve }))
    const wrapper = await mountConsole()
    await wrapper.get('.recent-item').trigger('click')
    await wrapper.get('textarea').setValue('停止旧流')
    await wrapper.findAll('button').find((button) => button.text() === '启动任务')!.trigger('click')
    await flushPromises()
    const [, oldEvent, oldSignal] = vi.mocked(streamTaskEvents).mock.calls[0]!
    await wrapper.findAll('button').find((button) => button.text() === '停止')!.trigger('click')
    expect(oldSignal.aborted).toBe(true)
    await wrapper.get('textarea').setValue('保持当前运行')
    await wrapper.findAll('button').find((button) => button.text() === '启动任务')!.trigger('click')
    await flushPromises()
    const oldPending = { confirmationId: 'old', tool: 'ticket.assign', title: '旧任务确认' }
    resolveHistory({ task: history, steps: [], pendingConfirmation: oldPending })
    oldEvent('confirm_required', oldPending)
    oldEvent('result', { summary: '旧结果' })
    finishOld()
    await flushPromises()

    expect(wrapper.get('textarea').element.value).toBe('保持当前运行')
    expect(wrapper.find('.modal-stub').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('旧结果')
    expect(wrapper.text()).toContain('执行中…')
    finishLive()
    await flushPromises()
    wrapper.unmount()
  })

  it('clears displayed evidence after access is revoked and ignores a late reload', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const task = {
      id: 'live', goal: '查看证据', status: 'RUNNING', createdAt: '', updatedAt: '', eventVersion: 2,
    }
    const marker = {
      id: 'ev-marker', taskId: 'live', seq: 1, toolName: 'ticket.comment',
      observationJson: '{"mark":"测试标记"}', confirmed: true,
    }
    let releaseLate: (rows: typeof marker[]) => void = () => {}
    vi.mocked(getTaskApi).mockResolvedValueOnce({ task, steps: [] })
      .mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 403 }))
      .mockResolvedValue({ task: { ...task, eventVersion: 9, resultText: '迟到结果' }, steps: [],
        pendingConfirmation: { confirmationId: 'late', tool: 'ticket.comment', title: '迟到确认', preview: {} } })
    vi.mocked(getTaskEvidenceApi).mockResolvedValueOnce([marker]).mockImplementationOnce(
      () => new Promise(resolve => { releaseLate = resolve }),
    )
    vi.mocked(streamTaskEvents).mockReturnValueOnce(new Promise(() => {}))
    const wrapper = await mountConsole('/agent/console?taskId=live')
    try {
      await flushPromises()
      expect(wrapper.text()).toContain('加载完整证据')
      await wrapper.findAll('button').find(button => button.text() === '加载完整证据')!.trigger('click')
      await flushPromises()
      expect(wrapper.text()).toContain('测试标记')
      await wrapper.findAll('button').find(button => button.text() === '刷新证据')!.trigger('click')
      await vi.advanceTimersByTimeAsync(4100)
      await flushPromises()
      expect(wrapper.text()).toContain('无权')
      expect(wrapper.text()).not.toContain('测试标记')
      expect(wrapper.find('.modal-stub').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('完整工具证据')
      releaseLate([{ ...marker, id: 'ev-late', observationJson: '{"mark":"迟到标记"}' }])
      await flushPromises()
      await vi.advanceTimersByTimeAsync(5000)
      expect(wrapper.text()).not.toContain('测试标记')
      expect(wrapper.text()).not.toContain('迟到标记')
      expect(wrapper.text()).not.toContain('迟到结果')
      expect(wrapper.text()).not.toContain('迟到确认')
      expect(getTaskApi).toHaveBeenCalledTimes(2)
      expect(confirmTaskApi).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it('keeps evidence and retries after a temporary detail failure', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const task = { id: 'live', goal: '查看证据', status: 'RUNNING', createdAt: '', updatedAt: '', eventVersion: 2 }
    vi.mocked(getTaskApi).mockResolvedValueOnce({ task, steps: [] })
      .mockRejectedValueOnce(new Error('暂时不可用'))
      .mockResolvedValueOnce({ task: { ...task, eventVersion: 3 }, steps: [] })
    vi.mocked(getTaskEvidenceApi).mockResolvedValue([{
      id: 'ev-marker', taskId: 'live', seq: 1, toolName: 'ticket.comment',
      observationJson: '{"mark":"测试标记"}', confirmed: false,
    }])
    vi.mocked(streamTaskEvents).mockReturnValue(new Promise(() => {}))
    const wrapper = await mountConsole('/agent/console?taskId=live')
    try {
      await flushPromises()
      await wrapper.findAll('button').find(button => button.text() === '加载完整证据')!.trigger('click')
      await flushPromises()
      await vi.advanceTimersByTimeAsync(4100)
      await flushPromises()
      expect(wrapper.text()).toContain('测试标记')
      expect(wrapper.text()).toContain('重试')
      await vi.advanceTimersByTimeAsync(3100)
      await flushPromises()
      expect(getTaskApi).toHaveBeenCalledTimes(3)
      expect(wrapper.text()).toContain('测试标记')
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it('restores the same confirmation after route forward and hides it once handled elsewhere', async () => {
    const waiting = {
      task: { id: 'history', goal: '历史目标', status: 'AWAITING_CONFIRM', createdAt: '', updatedAt: '', eventVersion: 4 },
      steps: [],
      pendingConfirmation: { confirmationId: 'confirm-history', tool: 'ticket.comment', title: '历史确认', preview: { note: '同一确认' } },
    }
    const handled = { task: { ...waiting.task, status: 'RUNNING', eventVersion: 5 }, steps: [] }
    vi.mocked(getTaskApi).mockResolvedValueOnce(waiting).mockResolvedValueOnce(waiting).mockResolvedValueOnce(handled)
    vi.mocked(streamTaskEvents).mockImplementation(() => new Promise(() => {}))
    const wrapper = await mountConsole('/agent/console')
    const router = wrapper.vm.$router
    try {
      await router.push({ path: '/agent/console', query: { taskId: 'history' } })
      await flushPromises()
      expect(wrapper.get('.modal-stub').text()).toContain('历史确认')
      expect(wrapper.get('.modal-stub').text()).toContain('同一确认')
      expect(getTaskApi).toHaveBeenCalledTimes(1)
      router.back()
      await flushPromises()
      router.forward()
      await flushPromises()
      expect(wrapper.get('.modal-stub').text()).toContain('历史确认')
      expect(wrapper.get('.modal-stub').text()).toContain('同一确认')
      expect(getTaskApi).toHaveBeenCalledTimes(2)
      expect(vi.mocked(streamTaskEvents).mock.calls.length).toBe(2)
      expect(vi.mocked(streamTaskEvents).mock.calls[0]![2].aborted).toBe(true)
      expect(vi.mocked(streamTaskEvents).mock.calls[1]![2].aborted).toBe(false)
      router.back()
      await flushPromises()
      router.forward()
      await flushPromises()
      expect(wrapper.find('.modal-stub').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('历史确认')
      expect(createTaskApi).not.toHaveBeenCalled()
      expect(confirmTaskApi).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })

  it('keeps a draft edited before the first snapshot and still loads a selected history goal', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.mocked(streamTaskEvents).mockReturnValue(new Promise(() => {}))
    vi.mocked(getTaskApi).mockResolvedValueOnce({
      task: { id: 'task-1', goal: '目标A', status: 'RUNNING', createdAt: '', updatedAt: '', eventVersion: 1 },
      steps: [],
    }).mockResolvedValueOnce({
      task: { id: 'history', goal: '历史目标', status: 'DONE', resultText: '历史结果', createdAt: '', updatedAt: '', eventVersion: 2 },
      steps: [],
    })
    const wrapper = await mountConsole()
    try {
      await wrapper.get('textarea').setValue('目标A')
      await wrapper.findAll('button').find(button => button.text() === '启动任务')!.trigger('click')
      await flushPromises()
      await wrapper.get('textarea').setValue('草稿B')
      await vi.advanceTimersByTimeAsync(1510)
      await flushPromises()
      expect(wrapper.get('textarea').element.value).toBe('草稿B')
      await wrapper.vm.$router.push('/agent/console?taskId=history')
      await flushPromises()
      expect(wrapper.get('textarea').element.value).toBe('历史目标')
      expect(createTaskApi).toHaveBeenCalledTimes(1)
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it('keeps a newer draft when the stream ends before the first snapshot', async () => {
    let endStream: () => void = () => {}
    vi.mocked(createTaskApi).mockResolvedValueOnce({ taskId: 'job' })
    vi.mocked(streamTaskEvents).mockImplementationOnce(() => new Promise<void>(resolve => { endStream = resolve }))
    vi.mocked(getTaskApi).mockResolvedValueOnce({
      task: { id: 'job', goal: 'A', createdAt: '', updatedAt: '', status: 'RUNNING', eventVersion: 1 },
      steps: [],
    })
    const wrapper = await mountConsole()
    try {
      await wrapper.get('textarea').setValue('A')
      await wrapper.findAll('button').find(button => button.text() === '启动任务')!.trigger('click')
      await flushPromises()
      await wrapper.get('textarea').setValue('B')
      endStream()
      await flushPromises()
      expect(wrapper.find('.recovery').exists()).toBe(true)
      expect(wrapper.get('textarea').element.value).toBe('B')
    } finally {
      wrapper.unmount()
    }
  })

  it('clears the recent task goal after the account loses access', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const task = {
      id: 'job', goal: 'private-goal-22', createdAt: '', updatedAt: '', status: 'RUNNING', eventVersion: 1,
    }
    const denied = Object.assign(new Error('denied'), { code: 403 })
    vi.mocked(listTasksApi).mockResolvedValueOnce([task]).mockRejectedValueOnce(denied)
    vi.mocked(getTaskApi).mockResolvedValueOnce({ task, steps: [] }).mockRejectedValueOnce(denied)
    vi.mocked(streamTaskEvents).mockImplementationOnce(() => new Promise(() => {}))
    const wrapper = await mountConsole('/agent/console?taskId=job')
    try {
      expect(wrapper.get('.recent-goal').text()).toBe(task.goal)
      await vi.advanceTimersByTimeAsync(4100)
      await flushPromises()
      expect(wrapper.text()).toContain('无权')
      expect(wrapper.text()).not.toContain(task.goal)
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it('does not cancel a stopped task using a newer auth session', async () => {
    let resolveStopped!: (data: { taskId: string }) => void
    vi.mocked(createTaskApi).mockReturnValueOnce(new Promise((resolve) => { resolveStopped = resolve }))
    const wrapper = await mountConsole()
    await wrapper.get('textarea').setValue('旧账号任务')
    await wrapper.findAll('button').find((button) => button.text() === '启动任务')!.trigger('click')
    await wrapper.findAll('button').find((button) => button.text() === '停止')!.trigger('click')
    advanceAuthSession()
    resolveStopped({ taskId: 'prior-account' })
    await flushPromises()
    expect(cancelTaskApi).not.toHaveBeenCalled()
    expect(streamTaskEvents).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})
