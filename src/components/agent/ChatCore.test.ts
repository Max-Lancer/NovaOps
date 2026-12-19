/* eslint-disable vue/one-component-per-file */
import { defineComponent } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { Modal } from 'ant-design-vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getConversationApi, getConversationsApi } from '@/api/agent'
import { setupAntd } from '@/plugins/antd'
import { useChatStore } from '@/store/chat'
import { streamSse } from '@/utils/sse'
import ChatCore from './ChatCore.vue'

enableAutoUnmount(afterEach)

const senderFocus = vi.hoisted(() => vi.fn())
const scrollToBottom = vi.hoisted(() => vi.fn())

vi.mock('@/api/agent', () => ({
  getConversationApi: vi.fn(),
  getConversationsApi: vi.fn(),
}))

vi.mock('@/utils/sse', () => ({ streamSse: vi.fn() }))

vi.mock('vue-element-plus-x', async () => {
  const { defineComponent } = await import('vue')
  return {
    BubbleList: defineComponent({
      props: { list: { type: Array, required: true } },
      methods: { scrollToBottom },
      template: '<div class="bubble-list-stub"><div v-for="item in list" :key="item.key" class="message" :class="item.role"><slot name="avatar" :item="item"/><slot name="content" :item="item"/><slot name="footer" :item="item"/></div></div>',
    }),
    Welcome: defineComponent({ template: '<div class="welcome-stub" />' }),
    XSender: defineComponent({
      methods: { focus: senderFocus },
      template: '<div class="x-sender-stub" />',
    }),
  }
})

vi.mock('md-editor-v3', () => ({
  MdPreview: defineComponent({
    name: 'MdPreview',
    props: { editorId: { type: String, required: true }, modelValue: { type: String, required: true } },
    template: '<div class="md-preview-component" :data-editor-id="editorId">{{ modelValue }}</div>',
  }),
}))

describe('ChatCore', () => {
  let store: ReturnType<typeof useChatStore>

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useChatStore()
    senderFocus.mockReset()
    scrollToBottom.mockReset()
    vi.mocked(streamSse).mockReset()
    vi.mocked(getConversationsApi).mockResolvedValue([])
    store.messages = [
      { id: 'user-1', role: 'user', content: '第一行\n第二行 **不应解析**' },
      { id: 'assistant-1', role: 'assistant', content: '这是 **Markdown** 回复' },
    ]
  })

  it('renders user content as plain text and assistant content with the markdown preview', async () => {
    const wrapper = mount(ChatCore, {
      global: {
        stubs: {
          'a-tag': true,
          'a-modal': true,
          'a-alert': true,
          UserOutlined: true,
          RobotOutlined: true,
        },
      },
    })
    await vi.dynamicImportSettled()
    await flushPromises()

    const userMessage = wrapper.get('.message.user')
    expect(userMessage.get('.user-message').text()).toBe('第一行\n第二行 **不应解析**')
    expect(userMessage.find('.markdown-preview').exists()).toBe(false)
    expect(wrapper.get('.message.assistant').get('.md-preview-component').text()).toBe('这是 **Markdown** 回复')
    expect(wrapper.find('.x-sender-stub').exists()).toBe(true)
  })

  it('renders the real evidence chunk returned by the backend', async () => {
    store.messages = [{
      id: 'assistant-evidence',
      role: 'assistant',
      content: '使用 pnpm 安装。',
      route: 'RAG',
      retrievalExecuted: true,
      retrievedCount: 2,
      validatedCount: 1,
      validationStatus: 'PASSED',
      citations: [{ index: 1, documentId: 'doc-1', documentName: 'Guide.md', chunkId: 'chunk-12', content: 'pnpm add package', score: 0.86 }],
      evidence: [{ index: 1, documentId: 'doc-1', documentName: 'Guide.md', chunkId: 'chunk-12', content: 'pnpm add package', score: 0.86 }],
    }]
    const wrapper = mount(ChatCore, {
      global: {
        stubs: {
          'a-tag': { template: '<span><slot /></span>' },
          'a-modal': true,
          'a-alert': true,
          'a-collapse': { template: '<div><slot /></div>' },
          'a-collapse-panel': { template: '<div><slot /></div>' },
          UserOutlined: true,
          RobotOutlined: true,
        },
      },
    })
    await vi.dynamicImportSettled()
    await flushPromises()

    expect(wrapper.text()).toContain('知识检索')
    expect(wrapper.text()).toContain('chunk-12')
    expect(wrapper.text()).toContain('pnpm add package')
    expect(wrapper.text()).toContain('检索 2 条 · 有效 1 条')
  })

  it('opens the selected source text from live and saved citations', async () => {
    const firstCitation = {
      index: 1,
      documentId: 'doc-1',
      documentName: '运维手册.md',
      chunkId: 'chunk-1',
      content: '先检查资产状态。',
      score: 0.91,
    }
    const secondCitation = {
      ...firstCitation,
      index: 2,
      chunkId: 'chunk-2',
      content: '再检查工单记录。\n<example>保留原文格式</example>',
    }
    const conversation = {
      id: 'history-1',
      userId: 'user-1',
      title: '历史对话',
      createdAt: '2026-11-30',
      updatedAt: '2026-11-30',
    }

    store.newConversation()
    vi.mocked(getConversationsApi).mockResolvedValue([])
    vi.mocked(streamSse).mockImplementation(async (_path, _body, onEvent) => {
      onEvent('delta', { conversationId: 'live-1', content: '请查看引用。' })
      onEvent('citation', { citations: [firstCitation, secondCitation] })
      onEvent('done', {})
    })
    vi.mocked(getConversationApi).mockResolvedValue({
      conversation,
      messages: [{
        id: '2026-saved-answer',
        conversationId: conversation.id,
        role: 'assistant',
        content: '先检查资产状态。',
        citationsJson: JSON.stringify([firstCitation]),
        createdAt: conversation.createdAt,
      }],
    })

    const wrapper = mount(ChatCore, { attachTo: document.body, global: { components: { AModal: Modal } } })
    await wrapper.get('.suggestions button').trigger('click')
    await flushPromises()

    await wrapper.findAll('.citation-trigger')[1]!.trigger('click')
    await flushPromises()
    const liveDialog = document.body.querySelector('[role="dialog"]')!
    expect(liveDialog.querySelector('.citation-title')?.textContent).toBe('[2] 运维手册.md')
    expect(liveDialog.querySelector('.citation-excerpt')?.textContent).toBe(secondCitation.content)
    expect(liveDialog.querySelector('example')).toBeNull()

    await store.openConversation(conversation.id)
    await flushPromises()
    expect(document.body.querySelector('.citation-excerpt')).toBeNull()
    expect(wrapper.get('.md-preview-component').attributes('data-editor-id')).toBe('nova-chat-2026-saved-answer')
    expect(wrapper.find('.evidence-list').exists()).toBe(false)

    await wrapper.get('.citation-trigger').trigger('click')
    await flushPromises()
    const savedDialog = document.body.querySelector('[role="dialog"]')!
    expect(savedDialog.querySelector('.citation-title')?.textContent).toBe('[1] 运维手册.md')
    expect(savedDialog.querySelector('.citation-excerpt')?.textContent).toBe(firstCitation.content)

    savedDialog.querySelector<HTMLButtonElement>('.ant-modal-close')!.click()
    await flushPromises()
    expect(document.body.querySelector('.citation-excerpt')).toBeNull()
  })

  it.each([
    { reason: 'no_retrieved_chunks', count: 0, label: '未找到相关资料', hint: '设备型号、错误码或文档名称' },
    { reason: 'no_validated_chunks', count: 3, label: '检索到的资料不足以支持回答', hint: '具体故障现象或指定参考文档' },
    { reason: 'document_scope_not_found', count: 0, label: '未找到指定文档', hint: '完整文档标题' },
    { reason: 'document_scope_ambiguous', count: 0, label: '存在多份同名文档', hint: '唯一标题' },
    { reason: 'document_scope_not_ready', count: 0, label: '指定文档尚未就绪', hint: '成功入库' },
  ])('offers context for $reason in live and reopened chats', async ({ reason, count, label, hint }) => {
    const conversation = {
      id: 'rag-context', userId: 'user-1', title: '排查故障',
      createdAt: '2026-12-01', updatedAt: '2026-12-01',
    }
    const audit = {
      route: 'RAG', retrievalExecuted: true, retrievedCount: count, validatedCount: 0,
      validationStatus: 'NO_EVIDENCE', validationReason: reason,
    }
    store.newConversation()
    vi.mocked(streamSse).mockImplementationOnce(async (_path, _body, onEvent) => {
      onEvent('route', { conversationId: conversation.id, route: 'RAG' })
      onEvent('delta', { content: '缺少能回答该问题的资料。' })
      onEvent('meta', audit)
      onEvent('done', {})
    })
    vi.mocked(getConversationApi).mockResolvedValueOnce({
      conversation,
      messages: [
        { id: 'q1', conversationId: conversation.id, role: 'user', content: '如何排查故障？', createdAt: conversation.createdAt },
        {
          id: 'a1', conversationId: conversation.id, role: 'assistant', content: '缺少能回答该问题的资料。',
          executionJson: JSON.stringify(audit), createdAt: conversation.createdAt,
        },
      ],
    })

    const wrapper = mount(ChatCore, { global: { plugins: [{ install: setupAntd }] } })
    await wrapper.get('.suggestions button').trigger('click')
    await flushPromises()
    expect(wrapper.get('.execution-summary').text()).toContain(label)
    expect(wrapper.get('.execution-summary').text()).toContain('检索 ' + count + ' 条 · 有效 0 条')
    expect(wrapper.get('.answer-recovery').text()).toContain(hint)
    expect(wrapper.get('.answer-recovery button').text()).toBe('补充信息')
    await wrapper.get('.answer-recovery button').trigger('click')
    expect(senderFocus).toHaveBeenCalledWith('end')

    expect(await store.openConversation(conversation.id)).toBe(true)
    await flushPromises()
    expect(wrapper.get('.execution-summary').text()).toContain(label)
    expect(wrapper.get('.answer-recovery').text()).toContain(hint)
    await wrapper.get('.answer-recovery button').trigger('click')
    expect(senderFocus).toHaveBeenCalledTimes(2)
    expect(streamSse).toHaveBeenCalledTimes(1)
  })

  it('does not jump again when the first stream event assigns a conversation id', async () => {
    store.newConversation()
    let releaseRoute!: () => void
    const routeGate = new Promise<void>((resolve) => { releaseRoute = resolve })
    vi.mocked(streamSse).mockImplementationOnce(async (_path, _body, onEvent) => {
      await routeGate
      onEvent('route', { conversationId: 'live-new', route: 'CHAT' })
      onEvent('delta', { conversationId: 'live-new', content: '可以直接提问。' })
      onEvent('done', { conversationId: 'live-new' })
    })

    const wrapper = mount(ChatCore, { global: { plugins: [{ install: setupAntd }] } })
    await wrapper.get('.suggestions button').trigger('click')
    await flushPromises()
    expect(store.conversationId).toBe('')
    expect(store.messages).toHaveLength(2)
    expect(scrollToBottom).toHaveBeenCalledWith(false)
    scrollToBottom.mockClear()

    releaseRoute()
    await flushPromises()
    expect(store.conversationId).toBe('live-new')
    expect(store.messages[store.messages.length - 1]?.content).toBe('可以直接提问。')
    expect(scrollToBottom).not.toHaveBeenCalled()
  })

  it('jumps to latest after sending a question and after opening another conversation', async () => {
    const conversation = {
      id: 'history-scroll', userId: 'user-1', title: '历史对话',
      createdAt: '2026-12-01', updatedAt: '2026-12-01',
    }
    store.newConversation()
    vi.mocked(streamSse).mockImplementationOnce(async (_path, _body, onEvent) => {
      onEvent('delta', { content: '先看当前回答。' })
      onEvent('done', {})
    })
    vi.mocked(getConversationApi).mockResolvedValueOnce({
      conversation,
      messages: [
        { id: 'saved-q', conversationId: conversation.id, role: 'user', content: '旧问题', createdAt: conversation.createdAt },
        { id: 'saved-a', conversationId: conversation.id, role: 'assistant', content: '旧回答', createdAt: conversation.createdAt },
      ],
    })

    const wrapper = mount(ChatCore, { global: { plugins: [{ install: setupAntd }] } })
    await wrapper.get('.suggestions button').trigger('click')
    await flushPromises()
    expect(scrollToBottom).toHaveBeenCalledWith(false)
    scrollToBottom.mockClear()

    expect(await store.openConversation(conversation.id)).toBe(true)
    await flushPromises()
    expect(wrapper.get('.md-preview-component').text()).toBe('旧回答')
    expect(scrollToBottom).toHaveBeenCalledWith(false)
  })

  it('retries a reopened service failure once and keeps the previous turn visible', async () => {
    const conversation = {
      id: 'rag-retry', userId: 'user-1', title: '检查资产',
      createdAt: '2026-12-01', updatedAt: '2026-12-01',
    }
    const question = '如何检查资产状态？'
    const failedResponse = '知识库检索服务暂不可用，请稍后重试。'
    vi.mocked(getConversationApi).mockResolvedValueOnce({
      conversation,
      messages: [
        { id: 'before-q', conversationId: conversation.id, role: 'user', content: question, createdAt: conversation.createdAt },
        {
          id: 'before-a', conversationId: conversation.id, role: 'assistant', content: failedResponse,
          executionJson: JSON.stringify({
            route: 'RAG', retrievalExecuted: true, retrievedCount: 0, validatedCount: 0,
            validationStatus: 'SERVICE_UNAVAILABLE', validationReason: 'vector_store_unavailable',
          }),
          createdAt: conversation.createdAt,
        },
      ],
    })
    let finishStream!: () => void
    const response = new Promise<void>((resolve) => { finishStream = resolve })
    vi.mocked(streamSse).mockImplementationOnce(async (_path, _body, onEvent) => {
      await response
      onEvent('route', { conversationId: conversation.id, route: 'RAG' })
      onEvent('delta', { content: '请在资产页面核对状态。' })
      onEvent('meta', { retrievalExecuted: true, retrievedCount: 1, validatedCount: 1, validationStatus: 'PASSED' })
      onEvent('done', {})
    })

    await store.openConversation(conversation.id)
    const wrapper = mount(ChatCore, { global: { plugins: [{ install: setupAntd }] } })
    expect(wrapper.get('.execution-summary').text()).toContain('服务暂不可用')
    expect(wrapper.get('.execution-summary').text()).not.toContain('检索 0 条')
    const retry = wrapper.get('.answer-recovery button')
    expect(retry.text()).toBe('重试上一条问题')
    expect(streamSse).not.toHaveBeenCalled()

    await retry.trigger('click')
    await retry.trigger('click')
    expect(streamSse).toHaveBeenCalledTimes(1)
    expect(scrollToBottom).toHaveBeenCalledWith(false)
    expect(vi.mocked(streamSse).mock.calls[0]?.slice(0, 2)).toEqual([
      '/agent/chat',
      { conversationId: conversation.id, content: question },
    ])
    expect(store.messages.map((item) => item.content)).toEqual([question, failedResponse, question, ''])

    finishStream()
    await flushPromises()
    expect(store.messages[store.messages.length - 1]?.content).toBe('请在资产页面核对状态。')
    expect(wrapper.find('.answer-recovery').exists()).toBe(false)
    expect(store.conversationBusy).toBe(false)
  })

  it('renders a collapsible execution summary for assistant plan steps', async () => {
    store.messages = [
      {
        id: 'assistant-plan',
        role: 'assistant',
        content: '回答内容',
        reasoningExpanded: true,
        steps: [
          { action: 'search_kb', label: '检索知识库', reason: '查找资料', status: 'done', payload: { count: 3 } },
          { action: 'answer', label: '生成回答', reason: '组织答案', status: 'running' },
        ],
      },
    ]
    const wrapper = mount(ChatCore, {
      global: {
        stubs: {
          'a-collapse': { template: '<div class="collapse-stub"><slot /></div>' },
          'a-collapse-panel': { template: '<div><slot name="header"/><slot /></div>' },
          'a-steps': {
            props: ['items'],
            template: '<div class="steps-stub"><div v-for="item in items" :key="item.key">{{ item.title }} {{ item.description }}</div></div>',
          },
          'a-tag': true,
          'a-modal': true,
          'a-alert': true,
          UserOutlined: true,
          RobotOutlined: true,
        },
      },
    })
    await vi.dynamicImportSettled()
    await flushPromises()

    expect(wrapper.get('.reasoning-panel').text()).toContain('执行过程')
    expect(wrapper.get('.steps-stub').text()).toContain('检索知识库')
    expect(wrapper.get('.steps-stub').text()).toContain('检索到 3 条资料')
  })
})
