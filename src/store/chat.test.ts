import { createPinia, setActivePinia } from 'pinia'
import { defineComponent } from 'vue'
import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getConversationApi, getConversationsApi } from '@/api/agent'
import { refreshTokenApi } from '@/api/auth'
import { useChat } from '@/composables/useChat'
import type { ConversationDetailDto } from '@/types/agent'
import { streamSse } from '@/utils/sse'
import { useAuthStore } from './auth'
import { useChatStore } from './chat'

vi.mock('@/api/agent', () => ({
  getConversationApi: vi.fn(),
  getConversationsApi: vi.fn(),
}))

vi.mock('@/api/auth', () => ({
  loginApi: vi.fn(),
  meApi: vi.fn(),
  refreshTokenApi: vi.fn(),
}))

vi.mock('@/utils/sse', () => ({ streamSse: vi.fn() }))

const conversation = {
  id: 'saved',
  userId: 'user',
  title: '故障排查',
  createdAt: '2026-12-01T09:00:00',
  updatedAt: '2026-12-01T09:00:00',
}

const answer = {
  id: 'answer',
  conversationId: conversation.id,
  role: 'assistant' as const,
  content: '先核对设备型号。',
  createdAt: conversation.createdAt,
}

describe('saved chat history', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.mocked(getConversationApi).mockReset()
    vi.mocked(getConversationsApi).mockReset()
    vi.mocked(streamSse).mockReset()
    vi.mocked(refreshTokenApi).mockReset()
    localStorage.clear()
  })

  it('restores the displayed audit fields and the original citation text', async () => {
    const citation = {
      index: 1, documentId: 'doc', documentName: '手册', chunkId: 'chunk', score: 0.87, content: '先核对设备型号。',
    }
    vi.mocked(getConversationApi).mockResolvedValue({
      conversation,
      messages: [{
        ...answer,
        citationsJson: JSON.stringify([citation]),
        executionJson: JSON.stringify({
          route: 'RAG', reason: '需要知识库查找', validationStatus: 'PASSED',
          validationReason: 'grounding_and_citation_integrity_passed', retrievalExecuted: true,
          retrievedCount: 3, validatedCount: 1, validatedChunks: [{ chunkId: 'chunk' }],
        }),
        validationPassed: true,
      }],
    })

    const store = useChatStore()
    expect(await store.openConversation(conversation.id)).toBe(true)
    expect(store.conversationId).toBe(conversation.id)
    expect(store.messages[0]).toMatchObject({
      route: 'RAG', routeReason: '需要知识库查找', validationStatus: 'PASSED',
      validationReason: 'grounding_and_citation_integrity_passed', retrievalExecuted: true,
      retrievedCount: 3, validatedCount: 1, validationPassed: true, citations: [citation],
    })
    expect(store.messages[0]?.evidence).toBeUndefined()
  })

  it('keeps older messages readable when citation or execution data is malformed', async () => {
    vi.mocked(getConversationApi).mockResolvedValue({
      conversation,
      messages: [
        { ...answer, id: 'bad-json', executionJson: '{broken', citationsJson: '{}', validationPassed: false },
        {
          ...answer,
          id: 'partial-audit',
          executionJson: JSON.stringify({
            route: 'RAG', retrievalExecuted: 'yes', retrievedCount: -5, validatedCount: 0,
            validationStatus: 'UNKNOWN', validationReason: { unexpected: 'data' },
          }),
          citationsJson: '[null,{"index":1,"chunkId":"chunk","documentId":"doc","documentName":"手册","score":0.87}]',
        },
        { ...answer, id: 'legacy' },
      ],
    })

    const store = useChatStore()
    await store.openConversation(conversation.id)
    expect(store.messages.map((item) => item.content)).toEqual([answer.content, answer.content, answer.content])
    expect(store.messages[0]).toMatchObject({ validationPassed: false })
    expect(store.messages[0]?.citations).toBeUndefined()
    expect(store.messages[1]).toMatchObject({
      route: 'RAG', validatedCount: 0, citations: [{ chunkId: 'chunk', content: '' }],
    })
    expect(store.messages[1]?.retrievedCount).toBeUndefined()
    expect(store.messages[1]?.validationStatus).toBeUndefined()
    expect(store.messages[2]?.route).toBeUndefined()
  })

  it('keeps history loads and the active chat response from replacing each other', async () => {
    const store = useChatStore()
    store.conversationId = 'live'
    store.messages = [{ ...answer, id: 'live-answer' }]
    store.loading = true

    expect(await store.openConversation(conversation.id)).toBe(false)
    expect(store.newConversation()).toBe(false)
    expect(getConversationApi).not.toHaveBeenCalled()
    expect(store.conversationId).toBe('live')
    expect(store.messages[0]?.id).toBe('live-answer')

    store.loading = false
    let resolveHistory!: (data: ConversationDetailDto) => void
    vi.mocked(getConversationApi).mockReturnValueOnce(new Promise((resolve) => { resolveHistory = resolve }))
    const opening = store.openConversation(conversation.id)
    expect(store.conversationBusy).toBe(true)
    expect(store.newConversation()).toBe(false)
    expect(await store.openConversation('another')).toBe(false)
    resolveHistory({ conversation, messages: [answer] })
    expect(await opening).toBe(true)
    expect(store.conversationId).toBe(conversation.id)
    expect(store.conversationBusy).toBe(false)
  })

  it('clears visible chat on logout and ignores old history when a new account is opening its own', async () => {
    const auth = useAuthStore()
    const store = useChatStore()
    store.conversationId = 'prior'
    store.messages = [answer]
    store.lastError = 'prior error'
    store.conversations = [conversation]

    let resolveList!: (rows: typeof conversation[]) => void
    let resolvePrior!: (detail: ConversationDetailDto) => void
    let resolveCurrent!: (detail: ConversationDetailDto) => void
    vi.mocked(getConversationsApi).mockReturnValueOnce(new Promise((resolve) => { resolveList = resolve }))
    vi.mocked(getConversationApi)
      .mockReturnValueOnce(new Promise((resolve) => { resolvePrior = resolve }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveCurrent = resolve }))
    const loadingList = store.loadConversations()
    const openingPrior = store.openConversation(conversation.id)

    auth.logout()
    auth.setTokens('next-access', 'next-refresh')
    expect(store).toMatchObject({ conversationId: '', messages: [], conversations: [], lastError: '' })
    const openingCurrent = store.openConversation('own')

    resolveList([conversation])
    resolvePrior({ conversation, messages: [answer] })
    await loadingList
    expect(await openingPrior).toBe(false)
    expect(store).toMatchObject({ conversationId: '', messages: [], conversations: [], conversationBusy: true })
    resolveCurrent({ conversation: { ...conversation, id: 'own' }, messages: [] })
    expect(await openingCurrent).toBe(true)
    expect(store.conversationId).toBe('own')
  })

  it('aborts old chat on auth reset and prevents its response and finalizer from touching the new chat', async () => {
    const auth = useAuthStore()
    let chat!: ReturnType<typeof useChat>
    const wrapper = mount(defineComponent({
      setup() {
        chat = useChat()
        return () => null
      },
    }))
    let resolveOld!: () => void
    let resolveNew!: () => void
    vi.mocked(streamSse)
      .mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveNew = resolve }))
    vi.mocked(getConversationsApi).mockResolvedValue([])
    const oldAnswer = chat.send('账号 A 的问题')
    const [, , oldEvent, oldSignal] = vi.mocked(streamSse).mock.calls[0]!
    oldEvent('delta', { conversationId: 'old', content: '账号 A 的部分回答' })

    auth.clearAuth()
    expect(oldSignal.aborted).toBe(true)
    auth.setTokens('next-access', 'next-refresh')
    const newAnswer = chat.send('账号 B 的问题')
    const [, , newEvent, newSignal] = vi.mocked(streamSse).mock.calls[1]!
    oldEvent('delta', { conversationId: 'old', content: '账号 A 的迟到回答' })
    resolveOld()
    await oldAnswer
    expect(chat.store.conversationId).toBe('')
    expect(chat.store.messages.map(({ content }) => content)).toEqual(['账号 B 的问题', ''])
    expect(chat.store.loading).toBe(true)
    expect(newSignal.aborted).toBe(false)
    expect(getConversationsApi).not.toHaveBeenCalled()

    newEvent('delta', { conversationId: 'new', content: '账号 B 的回答' })
    resolveNew()
    await newAnswer
    expect(chat.store.conversationId).toBe('new')
    expect(chat.store.loading).toBe(false)
    wrapper.unmount()
  })

  it('keeps chat through same-account refresh and discards delayed refresh from a previous account', async () => {
    const auth = useAuthStore()
    const store = useChatStore()
    auth.setTokens('access', 'refresh')
    store.messages = [answer]
    vi.mocked(refreshTokenApi).mockResolvedValueOnce({ accessToken: 'rotated', refreshToken: 'rotated-refresh', expiresIn: 3600 })
    await auth.refresh()
    expect(auth.accessToken).toBe('rotated')
    expect(store.messages).toEqual([answer])

    let resolveOld!: (tokens: Awaited<ReturnType<typeof refreshTokenApi>>) => void
    vi.mocked(refreshTokenApi).mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve }))
    const oldRefresh = auth.refresh()
    auth.logout()
    auth.setTokens('next-access', 'next-refresh')
    resolveOld({ accessToken: 'old-access', refreshToken: 'old-refresh', expiresIn: 3600 })
    await expect(oldRefresh).rejects.toMatchObject({ name: 'AbortError' })
    expect(auth.accessToken).toBe('next-access')
  })
})
