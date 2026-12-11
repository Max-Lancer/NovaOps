import type { ChatSseEvent, CitationDto, ConversationDetailDto, QueryRoute, ValidationStatus } from '@/types/agent'
import { mockSseResponse } from './agentMockSse'

type MockConversation = ConversationDetailDto
type Frame = [ChatSseEvent, Record<string, unknown>]

const conversations = new Map<string, MockConversation>()

const source: CitationDto = {
  index: 1,
  documentId: 'mock-doc-1',
  documentName: 'NovaOps 使用手册',
  chunkId: 'chunk-2',
  content: '知识库文档支持 RAG 检索并附带来源引用。',
  score: 0.92,
}

export const listMockConversations = (owner: string) => [...conversations.values()]
  .map(({ conversation }) => conversation)
  .filter((conversation) => conversation.userId === owner)
  .sort((first, second) => second.updatedAt.localeCompare(first.updatedAt))

export const getMockConversation = (owner: string, id: string) => {
  const detail = conversations.get(id)
  return detail?.conversation.userId === owner ? detail : undefined
}

const classify = (content: string, simulateUnavailable: boolean): {
  route: QueryRoute
  status: ValidationStatus
  reason: string
  answer: string
  candidates: CitationDto[]
  evidence: CitationDto[]
} => {
  if (simulateUnavailable) {
    return {
      route: 'RAG', status: 'SERVICE_UNAVAILABLE', reason: 'vector_store_unavailable',
      answer: '知识库检索服务暂不可用，请稍后重试。', candidates: [], evidence: [],
    }
  }
  if (/ACME-X9/iu.test(content)) {
    return {
      route: 'RAG', status: 'NO_EVIDENCE', reason: 'no_retrieved_chunks',
      answer: '知识库中暂无相关内容，我无法基于可靠资料回答这个问题。', candidates: [], evidence: [],
    }
  }
  if (content.includes('报销凭证')) {
    return {
      route: 'RAG', status: 'NO_EVIDENCE', reason: 'no_validated_chunks',
      answer: '检索结果中没有通过相关性校验的可靠证据，我无法回答这个问题。', candidates: [source], evidence: [],
    }
  }
  if (/^(你好|您好|嗨|hi|hello)[!！。?？\s]*$/iu.test(content.trim())) {
    return {
      route: 'CHAT', status: 'NOT_APPLICABLE', reason: 'retrieval_not_required',
      answer: '你好，我是 Nova AI。你可以询问知识库中的具体内容。', candidates: [], evidence: [],
    }
  }
  if (/知识库.*(什么|哪些|有什么|内容|文档|资料|主题|概览|目录)/u.test(content) && !content.startsWith('模拟检索异常：')) {
    return {
      route: 'METADATA', status: 'NOT_APPLICABLE', reason: 'retrieval_not_required',
      answer: '当前演示知识库包含《NovaOps 使用手册》。', candidates: [], evidence: [],
    }
  }
  return {
    route: 'RAG', status: 'PASSED', reason: 'grounding_and_citation_integrity_passed',
    answer: '根据《NovaOps 使用手册》，NovaOps 支持检索知识库文档，回答时会附上对应来源引用。',
    candidates: [source], evidence: [source],
  }
}

export const openMockChat = (owner: string, content: string, id?: string) => {
  const startedAt = new Date().toISOString()
  const conversationId = id || crypto.randomUUID()
  const detail: MockConversation | undefined = id ? getMockConversation(owner, id) : {
    conversation: {
      id: conversationId,
      userId: owner,
      title: content.slice(0, 40),
      createdAt: startedAt,
      updatedAt: startedAt,
    },
    messages: [],
  } satisfies MockConversation
  if (!detail) return undefined
  conversations.set(conversationId, detail)

  const simulateUnavailable = content.startsWith('模拟检索异常：') &&
    !detail.messages.some((message) => message.role === 'user' && message.content === content)
  const outcome = classify(content, simulateUnavailable)
  detail.conversation.updatedAt = startedAt
  detail.messages.push({ id: crypto.randomUUID(), conversationId, role: 'user', content, createdAt: startedAt })
  const retrievalExecuted = outcome.route === 'RAG'
  const retrievalAction = outcome.route === 'METADATA' || retrievalExecuted
  const answerModelCalled = outcome.route === 'CHAT' || outcome.evidence.length > 0
  const validationPassed = outcome.status === 'PASSED' ? true : undefined
  const meta = {
    retrievalExecuted,
    retrievedCount: outcome.candidates.length,
    validatedCount: outcome.evidence.length,
    validationStatus: outcome.status,
    validationReason: outcome.reason,
    validationPassed,
  }
  const auditChunks = (chunks: CitationDto[]) => chunks.map(({ documentId, documentName, chunkId, score }) => ({
    documentId, documentName, chunkId, score,
  }))
  const audit = {
    ...meta,
    route: outcome.route,
    reason: 'Mock 受控路由结果',
    retrievedChunks: auditChunks(outcome.candidates),
    validatedChunks: auditChunks(outcome.evidence),
    citationChunkIds: outcome.evidence.map((chunk) => chunk.chunkId),
    answerModelCalled,
  }
  const frames: Frame[] = [['route', { route: outcome.route, reason: audit.reason }]]
  const steps = [
    ...(retrievalAction ? [{
      action: 'search_kb',
      label: outcome.route === 'METADATA' ? '检索文档元数据' : '检索知识库',
      query: content,
      reason: '定位可用资料',
      status: 'pending',
    }] : []),
    ...(answerModelCalled ? [{ action: 'answer', label: '生成回答', reason: '根据证据整理回答', status: 'pending' }] : []),
    ...(outcome.status === 'PASSED' ? [{ action: 'validate', label: '校验引用', reason: '核对回答依据', status: 'pending' }] : []),
  ]
  if (steps.length) frames.push(['plan', { steps }])
  if (retrievalAction) {
    frames.push(['step', { action: 'search_kb', status: 'running' }])
    frames.push(['step', { action: 'search_kb', status: outcome.status === 'SERVICE_UNAVAILABLE' ? 'failed' : 'done', payload: { count: meta.retrievedCount } }])
  }
  if (answerModelCalled) frames.push(['step', { action: 'answer', status: 'running' }])
  for (const fragment of outcome.answer.match(/.{1,12}/gu) ?? []) {
    frames.push(['delta', { content: fragment }])
  }
  if (answerModelCalled) frames.push(['step', { action: 'answer', status: 'done', payload: { characterCount: outcome.answer.length } }])
  if (outcome.status === 'PASSED') frames.push(['step', { action: 'validate', status: 'done', payload: { passed: true } }])
  frames.push(['citation', { citations: outcome.evidence }], ['evidence', { evidence: outcome.evidence }], ['meta', meta])

  return mockSseResponse((writer) => {
    let position = 0
    const timer = setInterval(() => {
      const frame = frames[position++]
      if (frame) {
        writer.send(frame[0], { conversationId, ...frame[1] })
        return
      }
      const createdAt = new Date().toISOString()
      detail.conversation.updatedAt = createdAt
      detail.messages.push({
        id: crypto.randomUUID(), conversationId, role: 'assistant', content: outcome.answer,
        citationsJson: JSON.stringify(outcome.evidence), executionJson: JSON.stringify(audit),
        validationPassed, createdAt,
      })
      writer.send('done', { conversationId })
      writer.close()
    }, 85)
    return () => clearInterval(timer)
  })
}
