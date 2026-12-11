import request from '@/utils/request'
import { streamSse } from '@/utils/sse'

type TicketMessageSignal = 'ready' | 'updated' | 'heartbeat'

export const streamTicketMessageEvents = (onEvent: (event: TicketMessageSignal) => void, signal: AbortSignal) =>
  streamSse<TicketMessageSignal>('/tickets/message-events', {}, onEvent, signal, true, {
    events: ['ready', 'updated', 'heartbeat'], serviceName: '工单消息',
  })

export interface TicketMessage {
  id: number
  authorId: string
  authorName: string
  content: string
  createdAt: string
}

export interface TicketMessagePage {
  messages: TicketMessage[]
  canSend: boolean
  hasMore: boolean
}

export interface TicketMessageSummary {
  ticketId: string
  unreadCount: number
  handoffPending: boolean
}

export interface TicketMessageDraft {
  clientMessageId: string
  content: string
}

const messagesPath = (id: string) => '/tickets/' + encodeURIComponent(id) + '/messages'

export const getTicketMessages = (
  id: string, params: { beforeId?: number; afterId?: number } = {}, signal?: AbortSignal,
) => request.get<TicketMessagePage>(messagesPath(id), { params, signal, skipErrorToast: true })

export const sendTicketMessage = (id: string, draft: TicketMessageDraft, signal?: AbortSignal) =>
  request.post<TicketMessage>(messagesPath(id), draft, { signal, skipErrorToast: true })

export const markTicketMessagesRead = (id: string, lastReadId: number, signal?: AbortSignal) =>
  request.put<void>(messagesPath(id) + '/read', { lastReadId }, { signal, skipErrorToast: true })

export const getTicketMessageSummaries = (ticketIds: string[], signal?: AbortSignal) =>
  request.get<TicketMessageSummary[]>('/tickets/message-summaries', {
    params: { ticketIds: ticketIds.join(',') }, signal, skipErrorToast: true,
  })
