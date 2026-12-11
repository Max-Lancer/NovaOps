import type {
  TicketMessage, TicketMessageDraft, TicketMessagePage, TicketMessageSummary,
} from '@/api/ticketMessages'
import { mockSseResponse, type MockSseWriter } from './agentMockSse'
import { getTicketDetail } from './ticketDb'

export class TicketMessageError extends Error {
  readonly code: number

  constructor(code: number, message: string) {
    super(message)
    this.code = code
  }
}

const history = new Map<string, Array<TicketMessage & { clientMessageId: string }>>()
const readStates = new Map<string, { lastReadId: number; handoffPending: boolean }>()
type TicketMessageEvent = 'ready' | 'updated'
const subscriptions = new Map<string, Set<MockSseWriter<TicketMessageEvent>>>()
let lastId = 0

export function openMockTicketMessageEvents(userId: string) {
  return mockSseResponse<TicketMessageEvent>((writer) => {
    const listeners = subscriptions.get(userId) ?? new Set<MockSseWriter<TicketMessageEvent>>()
    listeners.add(writer)
    subscriptions.set(userId, listeners)
    writer.send('ready', {})
    return () => {
      listeners.delete(writer)
      if (listeners.size === 0) subscriptions.delete(userId)
    }
  })
}

export function notifyMockTicketMessageChange(...users: (string | undefined)[]) {
  for (const user of new Set(users)) {
    if (!user) continue
    subscriptions.get(user)?.forEach((writer) => { writer.send('updated', {}) })
  }
}
const storageKey = (ticketId: string, userId: string) => JSON.stringify([ticketId, userId])
const rows = (ticketId: string) => history.get(ticketId) ?? []
const canSend = (status: string) => status === 'processing' || status === 'review'

function conversation(ticketId: string, userId: string) {
  const ticket = getTicketDetail(ticketId)
  if (!ticket || (ticket.creatorId !== userId && ticket.assigneeId !== userId)) {
    throw new TicketMessageError(404, '工单沟通不存在')
  }
  if (!ticket.assigneeId || (!canSend(ticket.status) && ticket.status !== 'done')) {
    throw new TicketMessageError(409, '工单开始处理后可使用沟通')
  }
  return ticket
}

export function listMockTicketMessages(
  ticketId: string, userId: string, before: number | undefined, after: number | undefined, limit: number,
): TicketMessagePage {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
    (before !== undefined && (!Number.isSafeInteger(before) || before < 1 || after !== undefined)) ||
    (after !== undefined && (!Number.isSafeInteger(after) || after < 0))) {
    throw new TicketMessageError(400, '消息分页参数不正确')
  }
  const ticket = conversation(ticketId, userId)
  const items = after !== undefined ? rows(ticketId).filter((item) => item.id > after)
    : rows(ticketId).filter((item) => before === undefined || item.id < before)
  const page = after !== undefined ? items.slice(0, limit) : items.slice(-limit)
  return {
    messages: page.map(toResponse), hasMore: items.length > limit, canSend: canSend(ticket.status),
  }
}

function toResponse({ id, authorId, authorName, content, createdAt }: TicketMessage): TicketMessage {
  return { id, authorId, authorName, content, createdAt }
}

export function sendMockTicketMessage(
  ticketId: string, userId: string, authorName: string, draft: TicketMessageDraft,
): TicketMessage {
  const ticket = conversation(ticketId, userId)
  if (!canSend(ticket.status)) throw new TicketMessageError(409, '已完成工单的沟通记录仅可查看')
  if (typeof draft?.content !== 'string' || !draft.content.trim() || draft.content.length > 2000 ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(draft.clientMessageId)) {
    throw new TicketMessageError(400, '消息内容或客户端消息 ID 不正确')
  }
  const content = draft.content.trim()
  const items = rows(ticketId)
  const existing = items.find((item) => item.authorId === userId && item.clientMessageId === draft.clientMessageId)
  if (existing) {
    if (existing.content !== content) throw new TicketMessageError(409, '同一客户端消息 ID 对应不同内容')
    return toResponse(existing)
  }
  const item = { id: ++lastId, authorId: userId, authorName, content,
    clientMessageId: draft.clientMessageId, createdAt: new Date().toISOString() }
  items.push(item)
  history.set(ticketId, items)
  notifyMockTicketMessageChange(ticket.creatorId, ticket.assigneeId)
  return toResponse(item)
}

export function markMockTicketMessagesRead(ticketId: string, userId: string, id: number) {
  conversation(ticketId, userId)
  if (!Number.isSafeInteger(id) || id < 0 || (id > 0 && !rows(ticketId).some((item) => item.id === id))) {
    throw new TicketMessageError(400, '指定的消息不在当前工单中')
  }
  const key = storageKey(ticketId, userId)
  readStates.set(key, {
    lastReadId: Math.max(readStates.get(key)?.lastReadId ?? 0, id), handoffPending: false,
  })
}

export function markMockTicketHandoff(ticketId: string, userId: string) {
  const items = rows(ticketId)
  readStates.set(storageKey(ticketId, userId), { lastReadId: items[items.length - 1]?.id ?? 0, handoffPending: true })
}

export function listMockTicketMessageSummaries(ids: string[], userId: string): TicketMessageSummary[] {
  if (ids.length > 100) throw new TicketMessageError(400, '一次最多查询 100 张工单')
  return [...new Set(ids)].flatMap((id) => {
    try {
      conversation(id, userId)
    } catch (error) {
      if (error instanceof TicketMessageError) return []
      throw error
    }
    const state = readStates.get(storageKey(id, userId))
    return [{
      ticketId: id,
      handoffPending: state?.handoffPending ?? false,
      unreadCount: rows(id).filter((item) => item.authorId !== userId && item.id > (state?.lastReadId ?? 0)).length,
    }]
  })
}
