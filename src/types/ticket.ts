export type TicketStatus = 'pending' | 'claiming' | 'processing' | 'review' | 'done'

export type TicketDeadlineFilter = 'due-soon' | 'overdue'

export type TicketPriority = 'low' | 'medium' | 'high' | 'urgent'

export type TicketActionType =
  | 'assign'
  | 'close'
  | 'reject'
  | 'transfer'
  | 'advance'
  | 'approve'
  | 'claim'
  | 'approve_claim'
  | 'reject_claim'

export interface TicketAttachmentDto {
  id: string
  name: string
  url: string
  size: number
  createdAt: string
}

export interface TicketCommentDto {
  id: string
  authorId: string
  authorName: string
  content: string
  createdAt: string
}

export interface TicketTimelineItemDto {
  id: string
  action: TicketActionType | 'create' | 'update'
  operatorId: string
  operatorName: string
  remark?: string
  fromStatus?: TicketStatus
  toStatus?: TicketStatus
  createdAt: string
}

export interface TicketRetrospectiveDto {
  ticketId: string
  summary: string
  resolution: string
  followUp: string
  sources: { id: string; action: string; remark: string; createdAt: string }[]
}

export interface SimilarTicket {
  ticketId: string
  documentId: string
  summary: string
  resolution: string
  matchedKeywords: string[]
}

export interface RetrospectiveDraft extends TicketRetrospectiveDto {
  version: number
  status: 'DRAFT' | 'PUBLISHED'
  documentId?: string | null
  documentStatus?: import('./kb').KbDocumentStatus | 'DELETED' | null
  updatedAt: string
}

export interface RetrospectiveEdit {
  version: number
  summary: string
  resolution: string
  followUp: string
  sourceIds: string[]
}

export interface TicketListItemDto {
  id: string
  title: string
  status: TicketStatus
  priority: TicketPriority
  assigneeId?: string
  assigneeName?: string
  claimantId?: string
  claimantName?: string
  creatorId: string
  creatorName: string
  createdAt: string
  updatedAt: string
  dueDate?: string
  assetIds: string[]
}

export interface TicketDetailDto extends TicketListItemDto {
  description: string
  timeline: TicketTimelineItemDto[]
  comments: TicketCommentDto[]
  attachments: TicketAttachmentDto[]
}

export interface ReportedTicketDto {
  id: string
  title: string
  status: TicketStatus
  priority: TicketPriority
  createdAt: string
  updatedAt: string
  description?: string | null
  progress: { status: TicketStatus; at: string }[]
}

export interface TicketListQueryDto {
  page?: number
  pageSize?: number
  status?: TicketStatus
  priority?: TicketPriority
  keyword?: string
  startDate?: string
  endDate?: string
  deadline?: TicketDeadlineFilter
  deadlineAsOf?: string
}

export interface CreateTicketDto {
  title: string
  description: string
  priority: TicketPriority
  assigneeId?: string
  dueDate?: string
  assetIds?: string[]
}

export interface UpdateTicketDto {
  title?: string
  description?: string
  priority?: TicketPriority
  dueDate?: string
  assetIds?: string[]
}

export interface TicketActionDto {
  action: TicketActionType
  assigneeId?: string
  remark?: string
}

export interface CreateCommentDto {
  content: string
}
