/* eslint-disable vue/one-component-per-file */
import { defineComponent } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setupAntd } from '@/plugins/antd'
import { setupRouterGuard } from '@/router/guard'
import { staticRoutes } from '@/router/staticRoutes'
import { pinia } from '@/store'
import { useAppStore } from '@/store/app'
import { useAuthStore } from '@/store/auth'
import { useChatStore } from '@/store/chat'
import { usePermissionStore } from '@/store/permission'
import request from '@/utils/request'

const loadChatUi = vi.hoisted(() => vi.fn((loader: () => Promise<unknown>) => loader()))
vi.mock('@/utils/chatUi', () => ({
  withChatUiStyles: loadChatUi,
  prefetchChatUi: vi.fn(),
}))
vi.mock('@/utils/request', () => ({ default: { get: vi.fn(), post: vi.fn() } }))

vi.mock('vue-element-plus-x', async () => {
  const { defineComponent } = await import('vue')
  return {
    BubbleList: defineComponent({
      props: { list: { type: Array, required: true } },
      methods: { scrollToBottom() {} },
      template: '<div><div v-for="item in list" :key="item.key"><slot name="content" :item="item" /><slot name="footer" :item="item" /></div></div>',
    }),
    Conversations: defineComponent({ template: '<div />' }),
    Welcome: defineComponent({ template: '<div />' }),
    XSender: defineComponent({ template: '<div />' }),
  }
})

vi.mock('md-editor-v3', async () => {
  const { defineComponent } = await import('vue')
  return {
    MdPreview: defineComponent({
      props: { modelValue: { type: String, required: true } },
      template: '<div>{{ modelValue }}</div>',
    }),
  }
})

enableAutoUnmount(afterEach)

const startStream = () => {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({
    start(streamController) {
      controller = streamController
    },
  })
  const encoder = new TextEncoder()
  return {
    response: new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }),
    emit(event: string, data: Record<string, unknown>) {
      controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
    },
    finish() {
      controller.close()
    },
  }
}

const mountWorkspace = async (permissions: string[], initialPath = '/agent') => {
  const auth = useAuthStore(pinia)
  auth.accessToken = 'test-token'
  auth.user = { id: 'test-user', username: 'nova', displayName: 'Nova', roles: [], permissions }
  const permissionStore = usePermissionStore(pinia)
  permissionStore.codes = permissions
  permissionStore.isRouteReady = true

  const router = createRouter({ history: createMemoryHistory(), routes: staticRoutes })
  router.addRoute('Root', { path: '/home', name: 'Home', component: { template: '<div>工作台</div>' } })
  setupRouterGuard(router)
  await router.push(initialPath)

  const wrapper = mount(defineComponent({ template: '<RouterView />' }), {
    attachTo: document.body,
    global: { plugins: [pinia, router, { install: setupAntd }] },
  })
  await vi.dynamicImportSettled()
  await flushPromises()
  return { wrapper, router }
}

describe('Agent workspace', () => {
  beforeEach(() => {
    useAppStore(pinia).$reset()
    useChatStore(pinia).$reset()
    usePermissionStore(pinia).$reset()
    vi.mocked(request.get).mockReset().mockImplementation(async (path) => (
      path === '/agent/tasks/stats'
        ? { total: 0, byStatus: {}, successRate: 0, avgSteps: 0, writeOperations: 0, confirmedOperations: 0 }
        : []
    ))
    vi.mocked(request.post).mockReset()
  })

  afterEach(() => vi.unstubAllGlobals())

  it('retains the direct chat query after a resource failure and sends once on retry', async () => {
    loadChatUi.mockRejectedValueOnce(new Error('stylesheet failed'))
    const chat = startStream()
    const fetchStream = vi.fn<typeof fetch>().mockResolvedValueOnce(chat.response)
    vi.stubGlobal('fetch', fetchStream)
    const { wrapper, router } = await mountWorkspace(['agent:chat'], '/agent/chat?q=VPN&from=home')
    expect(router.currentRoute.value.query).toEqual({ q: 'VPN', from: 'home' })
    expect(wrapper.get('.chat-entry [role="alert"]').text()).toContain('加载失败')
    expect(wrapper.find('.chat-core').exists()).toBe(false)
    expect(fetchStream).not.toHaveBeenCalled()

    const retry = wrapper.get('.chat-entry button')
    await Promise.all([retry.trigger('click'), retry.trigger('click')])
    await vi.dynamicImportSettled()
    await flushPromises()
    expect(wrapper.find('.chat-core').exists()).toBe(true)
    expect(router.currentRoute.value.query).toEqual({ from: 'home' })
    expect(fetchStream).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(fetchStream.mock.calls[0]![1]?.body))).toMatchObject({ content: 'VPN' })
    chat.emit('done', {})
    chat.finish()
    await flushPromises()
  })

  it('keeps terminal rechecks available after returning from the task center', async () => {
    const task = { id: 'finished', status: 'DONE', goal: '查询工单', eventVersion: 8 }
    const detailPath = '/agent/tasks/finished'
    vi.mocked(request.get).mockImplementation(async path => path === detailPath ? { task, steps: [] } : [])
    const { wrapper, router } = await mountWorkspace(['agent:task'], '/agent/console?taskId=finished')
    const reads = () => vi.mocked(request.get).mock.calls.filter(([path]) => path === detailPath).length
    expect(reads()).toBe(1)
    await router.push('/agent/tasks')
    await flushPromises()
    await router.push('/agent/console')
    await flushPromises()
    const recheck = wrapper.findAll('.recovery button').find(button => button.text() === '重新查询详情')!
    await recheck.trigger('click')
    await flushPromises()
    expect(reads()).toBe(2)
    expect(request.post).not.toHaveBeenCalled()
  })

  it('keeps both SSE streams alive across tabs and only confirms from the workbench', async () => {
    const chat = startStream()
    const task = startStream()
    const fetchStream = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(chat.response)
      .mockResolvedValueOnce(task.response)
    vi.stubGlobal('fetch', fetchStream)
    vi.mocked(request.post)
      .mockResolvedValueOnce({ taskId: 'task-1' })
      .mockResolvedValueOnce({ taskId: 'task-1', approved: true })

    const { wrapper, router } = await mountWorkspace(['agent:chat', 'agent:task', 'ticket:comment'])
    const selectTab = async (label: string, path: string) => {
      const tab = wrapper.findAll('.workspace-tabs [role="tab"]').find((item) => item.text().includes(label))
      await tab!.trigger('click')
      // Wait for lazy route components before asserting the selected tab.
      await vi.dynamicImportSettled()
      await vi.waitFor(() => expect(router.currentRoute.value.path).toBe(path))
      await flushPromises()
    }
    expect(router.currentRoute.value.path).toBe('/agent/chat')
    expect(wrapper.get('.ant-menu').text()).toContain('AI 助手')
    await wrapper.get('.chat-core .suggestions button').trigger('click')
    await flushPromises()
    const chatSignal = fetchStream.mock.calls[0]![1]!.signal!
    chat.emit('delta', { conversationId: 'chat-1', content: '上半段。' })

    await selectTab('Agent 工作台', '/agent/console')
    await wrapper.get('.agent-console textarea').setValue('为工单填写备注')
    await wrapper.findAll('.agent-console button').find((item) => item.text() === '启动任务')!.trigger('click')
    await flushPromises()
    const taskSignal = fetchStream.mock.calls[1]![1]!.signal!
    expect(chatSignal.aborted).toBe(false)

    await selectTab('AI 问答', '/agent/chat')
    expect(taskSignal.aborted).toBe(false)
    task.emit('confirm_required', {
      confirmationId: 'confirm-1',
      title: '添加工单备注',
      tool: 'ticket.comment',
      preview: { ticketId: 'ticket-1' },
    })
    chat.emit('delta', { conversationId: 'chat-1', content: '下半段。' })
    chat.emit('citation', { citations: [{
      index: 1, documentId: 'doc-1', documentName: '手册.md', chunkId: 'chunk-1', content: '原文依据', score: 0.9,
    }] })
    chat.emit('done', {})
    chat.finish()
    await flushPromises()
    expect(wrapper.get('.assistant-message').text()).toContain('上半段。下半段。')
    expect(wrapper.get('.citation-trigger').text()).toContain('手册.md')
    expect(wrapper.get('.pending-label').text()).toBe('待确认')
    expect(document.body.querySelector('[role="dialog"][aria-modal="true"]')).toBeNull()
    expect(request.post).toHaveBeenCalledTimes(1)

    await selectTab('Agent 工作台', '/agent/console')
    const modalButton = (label: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('.ant-modal button'))
      .find((item) => item.textContent?.replace(/\s/g, '') === label)!
    expect(document.body.querySelector('.ant-modal')?.textContent).toContain('添加工单备注')
    modalButton('稍后处理').click()
    await flushPromises()
    expect(request.post).toHaveBeenCalledTimes(1)
    expect(wrapper.get('.pending-label').text()).toBe('待确认')
    await wrapper.findAll('.agent-console button').find((item) => item.text() === '查看待确认')!.trigger('click')
    await flushPromises()
    modalButton('确认执行').click()
    await flushPromises()
    expect(request.post).toHaveBeenLastCalledWith('/agent/tasks/task-1/confirm', {
      confirmationId: 'confirm-1',
      approved: true,
    })
    task.emit('result', { summary: '任务已完成' })
    task.finish()
    await flushPromises()
    expect(wrapper.get('.agent-console').text()).toContain('任务已完成')
    expect(wrapper.find('.pending-label').exists()).toBe(false)
    expect(fetchStream).toHaveBeenCalledTimes(2)
    expect(useAppStore(pinia).tabs.filter((tab) => tab.path.startsWith('/agent')).map((tab) => tab.path)).toEqual(['/agent'])

    await wrapper.get('.workspace-link').trigger('click')
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/agent/tasks'))
    await flushPromises()
    expect(wrapper.get('.workspace-tabs [role="tab"][aria-selected="true"]').text()).toContain('Agent 工作台')
    await wrapper.get('.workspace-link').trigger('click')
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/agent/console'))
    await flushPromises()
    expect(wrapper.get('.agent-console').text()).toContain('任务已完成')

    await router.push('/home')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/home')
    const workspaceTab = wrapper.findAll('.tabs-wrap [role="tab"]').find((item) => item.text().includes('AI 助手'))
    await workspaceTab!.trigger('click')
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/agent/console'))
    await flushPromises()
    expect(wrapper.get('.agent-console').text()).toContain('任务已完成')
  })

  it.each([
    { permissions: ['agent:chat'], path: '/agent/chat', tab: 'AI 问答', forbiddenPath: '/agent/console' },
    { permissions: ['agent:task'], path: '/agent/console', tab: 'Agent 工作台', forbiddenPath: '/agent/chat' },
  ])('opens the authorized tab from /agent with $permissions', async ({ permissions, path, tab, forbiddenPath }) => {
    const { wrapper, router } = await mountWorkspace(permissions)
    expect(router.currentRoute.value.path).toBe(path)
    expect(wrapper.findAll('.workspace-tabs [role="tab"]').map((item) => item.text())).toEqual([tab])
    await router.push(forbiddenPath)
    expect(router.currentRoute.value.path).toBe('/403')
  })
})
