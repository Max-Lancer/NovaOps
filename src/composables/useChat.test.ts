import { enableAutoUnmount, mount } from '@vue/test-utils'
import { defineComponent, nextTick, reactive, watch } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useChat } from './useChat'

const store = reactive({
  conversationId: '',
  messages: [] as Array<Record<string, unknown>>,
  conversations: [],
  loading: false,
  lastError: '',
  loadConversations: vi.fn().mockResolvedValue(undefined),
})

const streamSse = vi.fn()

vi.mock('@/store/chat', () => ({ useChatStore: () => store }))
vi.mock('@/utils/sse', () => ({ streamSse: (...args: unknown[]) => streamSse(...args) }))
vi.mock('ant-design-vue', () => ({ message: { error: vi.fn() } }))

enableAutoUnmount(afterEach)

const mountChat = () => {
  let chat!: ReturnType<typeof useChat>
  mount(defineComponent({
    setup() {
      chat = useChat()
      return () => null
    },
  }))
  return chat
}

describe('useChat', () => {
  afterEach(() => { vi.useRealTimers() })

  beforeEach(() => {
    store.conversationId = ''
    store.messages = []
    store.loading = false
    store.lastError = ''
    store.loadConversations.mockClear()
    streamSse.mockReset()
  })

  it('stores the plan, updates a step by action, and folds it on done', async () => {
    streamSse.mockImplementation(async (_path, _body, onEvent) => {
      onEvent('plan', {
        conversationId: 'conv-1',
        steps: [
          { action: 'search_kb', label: '检索知识库', reason: '查找资料', status: 'pending' },
          { action: 'answer', label: '生成回答', reason: '组织答案', status: 'pending' },
        ],
      })
      onEvent('step', { action: 'search_kb', status: 'running' })
      onEvent('step', { action: 'search_kb', status: 'done', payload: { count: 3 } })
      onEvent('done', {})
    })

    await mountChat().send('如何使用当前知识库？')

    const assistant = store.messages[1]!
    expect(assistant.steps).toEqual([
      {
        action: 'search_kb',
        label: '检索知识库',
        reason: '查找资料',
        status: 'done',
        payload: { count: 3 },
      },
      { action: 'answer', label: '生成回答', reason: '组织答案', status: 'pending' },
    ])
    expect(assistant.reasoningExpanded).toBe(false)
  })

  it('coalesces bursty text into one reactive update per frame with a long history', async () => {
    vi.useFakeTimers()
    store.messages = Array.from({ length: 200 }, (_, i) => ({
      id: String(i), role: i % 2 ? 'assistant' : 'user', content: '工单记录'.repeat(64),
    }))
    const chat = mountChat()
    let expected = ''
    const expectedFrames: string[] = []
    const frames: unknown[] = []
    let writes = 0
    streamSse.mockImplementation(async (_path, _body, emit) => {
      const answer = store.messages[store.messages.length - 1]!
      const unwatch = watch(() => answer.content, () => { writes++ }, { flush: 'sync' })
      for (let frame = 0; frame < 60; frame++) {
        for (let i = 0; i < 20; i++) {
          const content = `更新 ${frame}.${i}。`
          expected += content
          emit('delta', { content })
          await nextTick()
        }
        vi.advanceTimersToNextFrame()
        expectedFrames.push(expected)
        frames.push(answer.content)
      }
      emit('done', {})
      unwatch()
    })

    await chat.send('汇总工单')
    expect(store.lastError).toBe('')
    expect(frames).toEqual(expectedFrames)
    expect(store.messages[store.messages.length - 1]?.content).toBe(expected)
    expect(writes).toBe(60)
  })

  it('publishes pending text before citation and done even when frames pause', async () => {
    vi.useFakeTimers()
    const chat = mountChat()
    const citation = { index: 1, documentName: '文档' }
    const observed: unknown[] = []
    streamSse.mockImplementation(async (_path, _body, emit) => {
      const answer = store.messages[1]!
      const unwatch = watch(() => answer.citations, () => observed.push(answer.content), { flush: 'sync' })
      emit('delta', { content: '依据' })
      emit('citation', { citations: [citation] })
      emit('delta', { content: '如下' })
      emit('done', {})
      observed.push(answer.content)
      unwatch()
    })

    await chat.send('查看依据')
    expect(observed).toEqual(['依据', '依据如下'])
    expect(store.messages[1]?.citations).toEqual([citation])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('flushes while frames are suspended even without a terminal event', async () => {
    vi.useFakeTimers()
    vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(0)
    const chat = mountChat()
    let duringStream: unknown
    streamSse.mockImplementation(async (_path, _body, emit) => {
      emit('delta', { content: '后台问答' })
      vi.advanceTimersByTime(120)
      duringStream = store.messages[1]?.content
    })
    await chat.send('汇总工单')
    expect(duringStream).toBe('后台问答')
  })

  it('discards the pending frame when the session is cleared before abort', async () => {
    vi.useFakeTimers()
    const chat = mountChat()
    streamSse.mockImplementationOnce(async (_path, _body, emit, signal) => {
      emit('delta', { content: '旧会话回答' })
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
      emit('delta', { content: '迟到片段' })
    })
    const sending = chat.send('旧会话问题')
    const oldAnswer = store.messages[1]!
    const controller = chat.store.streamController!
    chat.store.streamController = null
    store.messages = []
    store.loading = false
    controller.abort()
    vi.advanceTimersByTime(120)
    await sending
    expect(oldAnswer.content).toBe('')
    expect(store.messages).toEqual([])
    expect(store.loadConversations).not.toHaveBeenCalled()
  })

  it.each(['eof', 'error', 'stop'])('preserves the pending partial answer on %s', async (end) => {
    vi.useFakeTimers()
    const chat = mountChat()
    streamSse.mockImplementation(async (_path, _body, emit, signal) => {
      emit('delta', { content: '已收到的部分' })
      if (end === 'error') throw new Error('连接中断')
      if (end === 'stop') {
        chat.stop()
        emit('delta', { content: '迟到的内容' })
        signal.throwIfAborted()
      }
    })

    await chat.send('汇总工单')
    expect(store.messages[1]?.content).toBe('已收到的部分')
    expect(store.lastError).toBe(end === 'error' ? '连接中断' : '')
    expect(store.loading).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })
})
