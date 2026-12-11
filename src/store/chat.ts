import { defineStore } from 'pinia'
import { getConversationApi, getConversationsApi } from '@/api/agent'
import type { ChatMessageDto, CitationDto, ConversationDto, QueryRoute, ValidationStatus } from '@/types/agent'

const routes: readonly QueryRoute[] = ['METADATA', 'RAG', 'CHAT', 'CLARIFY', 'REJECT']
const validationStatuses: readonly ValidationStatus[] = ['PASSED', 'NOT_APPLICABLE', 'NO_EVIDENCE', 'FAILED', 'SERVICE_UNAVAILABLE']

const parseJson = (raw?: string): unknown => {
  if (!raw) return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

const readSavedCitations = (raw?: string): CitationDto[] | undefined => {
  const citations = parseJson(raw)
  if (!Array.isArray(citations)) return undefined
  return citations.flatMap((item: Partial<CitationDto> | null) => {
    if (!item) return []
    const { index, documentId, documentName, chunkId, score, content } = item
    if (typeof index !== 'number' || !Number.isInteger(index) || typeof documentId !== 'string' ||
        typeof documentName !== 'string' || typeof chunkId !== 'string' ||
        typeof score !== 'number' || !Number.isFinite(score)) return []
    return [{ index, documentId, documentName, chunkId, score, content: typeof content === 'string' ? content : '' }]
  })
}

const readCount = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined

const readSavedExecution = (raw?: string) => {
  const execution = parseJson(raw)
  if (!execution || typeof execution !== 'object' || Array.isArray(execution)) return undefined
  const saved = execution as Record<string, unknown>
  return {
    route: routes.find((route) => route === saved.route),
    routeReason: typeof saved.reason === 'string' ? saved.reason : undefined,
    retrievalExecuted: typeof saved.retrievalExecuted === 'boolean' ? saved.retrievalExecuted : undefined,
    retrievedCount: readCount(saved.retrievedCount),
    validatedCount: readCount(saved.validatedCount),
    validationStatus: validationStatuses.find((status) => status === saved.validationStatus),
    validationReason: typeof saved.validationReason === 'string' ? saved.validationReason : undefined,
  }
}

const chatState = (sessionVersion = 0) => ({
  sessionVersion,
  streamController: null as AbortController | null,
  conversationId: '',
  conversations: [] as ConversationDto[],
  messages: [] as ChatMessageDto[],
  loading: false,
  openingConversation: false,
  lastError: '',
})

export const useChatStore = defineStore('chat', {
  state: () => chatState(),
  getters: {
    conversationBusy: (state) => state.loading || state.openingConversation,
  },
  actions: {
    clearSession() {
      const controller = this.streamController
      this.$patch((state) => {
        Object.assign(state, chatState(state.sessionVersion + 1))
      })
      controller?.abort()
    },
    async loadConversations() {
      const sessionVersion = this.sessionVersion
      const conversations = await getConversationsApi()
      if (this.sessionVersion === sessionVersion) this.conversations = conversations
    },
    async openConversation(id: string) {
      if (this.conversationBusy) return false
      const sessionVersion = this.sessionVersion
      this.openingConversation = true
      try {
        const data = await getConversationApi(id)
        if (this.sessionVersion !== sessionVersion) return false
        this.messages = data.messages.map((item) => ({
          id: item.id,
          role: item.role,
          content: item.content,
          citations: readSavedCitations(item.citationsJson),
          validationPassed: typeof item.validationPassed === 'boolean' ? item.validationPassed : undefined,
          createdAt: item.createdAt,
          ...readSavedExecution(item.executionJson),
        }))
        this.conversationId = id
        this.lastError = ''
        return true
      } catch (error) {
        if (this.sessionVersion !== sessionVersion) return false
        throw error
      } finally {
        if (this.sessionVersion === sessionVersion) this.openingConversation = false
      }
    },
    newConversation() {
      if (this.conversationBusy) return false
      this.conversationId = ''
      this.messages = []
      this.lastError = ''
      return true
    },
  },
})
