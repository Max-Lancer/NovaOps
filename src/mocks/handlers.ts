import { delay, http, HttpResponse, passthrough } from 'msw'
import type { CreateInspection, SubmitInspection } from '@/api/assetInspection'
import {
  InspectionError, mockCompleteInspection, mockCreateInspection, mockInspectionDetail,
  mockInspectionList, mockRaiseInspectionTicket,
} from './assetInspectionMock'
import type { AuthTokenDto, LoginRequestDto, LoginResponseDto, UserProfile } from '@/types/auth'
import type { MenuDataDto } from '@/types/menu'
import type { TicketMessageDraft } from '@/api/ticketMessages'
import {
  listMockTicketMessages, listMockTicketMessageSummaries, markMockTicketHandoff,
  markMockTicketMessagesRead, notifyMockTicketMessageChange, openMockTicketMessageEvents,
  sendMockTicketMessage, TicketMessageError,
} from './ticketMessagesMock'
import { getMockConversation, listMockConversations, openMockChat } from './agentChatMock'
import { cancelMockTask, confirmMockTask, createMockTask, getMockTask, getMockTaskStats, listMockTasks, openMockTaskStream } from './agentTaskMock'
import type {
  AssetActionDto,
  AssetDetailDto,
  AssetListQueryDto,
  CreateAssetDto,
  UpdateAssetDto,
} from '@/types/asset'
import type {
  CreateCommentDto,
  CreateTicketDto,
  TicketActionDto,
  TicketDetailDto,
  TicketRetrospectiveDto,
  RetrospectiveDraft,
  RetrospectiveEdit,
  TicketListQueryDto,
  UpdateTicketDto,
} from '@/types/ticket'
import type { KbChunkDto, KbDocumentDto, KbListQueryDto, SaveKbDto } from '@/types/kb'
import {
  buildMenuData,
  buildSession,
  buildUserProfile,
  getSessionFromAccessToken,
  getUser,
  refreshSession,
  roles,
  mockPermissionCatalog, saveMockRole, deleteMockRole,
  listMockUsers,
  registerMockUser,
  setMockUserPassword,
  setMockUserRole,
  setMockUserStatus,
  verifyMockUser,
} from './db'
import {
  getKbDetail,
  getKbVersions,
  queryKbList,
  saveKb,
} from './kbDb'
import {
  actionAsset,
  createAsset,
  getAssetDetail,
  getAssetsByIds,
  queryAssets,
  updateAsset,
} from './assetDb'
import {
  actionTicket,
  createTicket,
  createTicketComment,
  getTicketDetail,
  listRelatedTicketsByAsset,
  listTicketComments,
  queryTickets,
  queryClaimQueue,
  queryMine,
  queryReported,
  getReportedTicket,
  buildTicketMetrics,
  updateTicket,
  uploadTicketAttachment,
} from './ticketDb'

const ok = <T>(data: T, message = 'ok') => {
  return HttpResponse.json({
    code: 0,
    message,
    data,
  })
}

const fail = (code: number, message: string) => {
  return HttpResponse.json({
    code,
    message,
    data: null,
  })
}

const useTicketMessages = async (request: Request, resolve: (username: string) => unknown) => {
  if (shouldPassthroughTicketBackend) return passthrough()
  const session = getSession(request)
  if (!session) return fail(401, 'token 无效')
  try {
    return ok(await resolve(session.username))
  } catch (reason) {
    if (reason instanceof TicketMessageError) return fail(reason.code, reason.message)
    throw reason
  }
}

const useAssetInspection = async (
  request: Request, run: (actor: Parameters<typeof mockInspectionList>[0]) => unknown,
) => {
  if (shouldPassthroughTicketBackend) return passthrough()
  const session = getSession(request)
  if (!session) return fail(401, 'token 无效')
  const user = getUser(session.username)
  try {
    return ok(await run({
      ...ticketActor(session.username), username: session.username, displayName: user?.displayName || session.username,
    }))
  } catch (error) {
    if (error instanceof InspectionError) return fail(error.code, error.message)
    throw error
  }
}

const mockSystemHealth = (fresh = false) => {
  const checkedAt = new Date().toISOString()
  const previousAt = new Date(Date.now() - 60 * 60 * 1000).toISOString()
  const build = (at: string, latencyOffset: number) => [
    { batchId: fresh ? 'chk-new' : 'chk-last', moduleCode: 'ticket', moduleName: '工单', status: 'up', latencyMs: 12 + latencyOffset, message: '工单数据可查询', checkedAt: at },
    { batchId: fresh ? 'chk-new' : 'chk-last', moduleCode: 'asset', moduleName: '资产', status: 'up', latencyMs: 15 + latencyOffset, message: '资产数据可查询', checkedAt: at },
    { batchId: fresh ? 'chk-new' : 'chk-last', moduleCode: 'kb', moduleName: '知识库', status: 'degraded', latencyMs: 40 + latencyOffset, message: '文档库可用，Qdrant 不可用', checkedAt: at },
    { batchId: fresh ? 'chk-new' : 'chk-last', moduleCode: 'agent', moduleName: '智能体工作台', status: 'up', latencyMs: 28 + latencyOffset, message: '模型网关地址可达（未校验鉴权）', checkedAt: at },
  ]
  const latest = build(checkedAt, fresh ? 1 : 0)
  return { latest, history: [...build(previousAt, 8), ...latest] }
}

const mockSystemLogs = () => [
  { id: 'log-1', requestId: 'req-mock-1', method: 'GET', path: '/api/tickets', httpStatus: 200, resultCode: 0, resultMessage: 'ok', durationMs: 36, username: 'admin', createdAt: new Date().toISOString() },
  { id: 'log-2', requestId: 'req-mock-2', method: 'POST', path: '/api/tickets/A-TICKET-0001/actions', httpStatus: 200, resultCode: 0, resultMessage: '工单流转成功', durationMs: 58, username: 'admin', createdAt: new Date(Date.now() - 5 * 60 * 1000).toISOString() },
  { id: 'log-3', requestId: 'req-mock-3', method: 'GET', path: '/api/auth/users', httpStatus: 200, resultCode: 403, resultMessage: '无权限执行该操作', exceptionType: 'BusinessException', durationMs: 8, username: 'guest', createdAt: new Date(Date.now() - 30 * 60 * 1000).toISOString() },
  { id: 'log-4', requestId: 'req-mock-4', method: 'POST', path: '/api/tickets', httpStatus: 200, resultCode: 400, resultMessage: '请求参数不合法', exceptionType: 'MethodArgumentNotValidException', durationMs: 12, username: 'staff', createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString() },
]

const ticketActor = (username: string) => {
  const user = getUser(username)
  return {
    permissions: buildUserProfile(username).permissions,
    userId: user?.id || username,
  }
}

const relatedTicketsForActor = (assetId: string, username: string) => {
  const actor = ticketActor(username)
  return listRelatedTicketsByAsset(assetId, actor.permissions.includes('ticket:view') ? undefined : actor.userId)
}

const ACTION_PERMISSION: Record<string, string> = {
  assign: 'ticket:assign',
  transfer: 'ticket:transfer',
  close: 'ticket:close',
  advance: 'ticket:advance',
  reject: 'ticket:reject',
  approve: 'ticket:approve',
  claim: 'ticket:claim',
  approve_claim: 'ticket:claim:approve',
  reject_claim: 'ticket:claim:approve',
}

const mockMode = (import.meta.env.VITE_ENABLE_MOCK || 'full').toLowerCase()
const shouldPassthroughTicketBackend = mockMode === 'partial'
const mockDocuments: KbDocumentDto[] = [{ id:'mock-doc-1',title:'NovaOps 使用手册',fileName:'novaops-guide.md',fileType:'md',fileSize:4096,status:'READY',chunkCount:2,createdBy:'u-admin',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString() }]
const mockChunks: Record<string,KbChunkDto[]> = { 'mock-doc-1': [{id:'chunk-1',documentId:'mock-doc-1',chunkIndex:0,content:'NovaOps 是企业知识与运维协作平台。',vectorId:'vector-1'},{id:'chunk-2',documentId:'mock-doc-1',chunkIndex:1,content:'知识库文档支持 RAG 检索并附带来源引用。',vectorId:'vector-2'}] }
// 分片上传会话（Mock）：记录已接收的分片序号，用于验证续传进度与秒传判定
const mockUploadSessions = new Map<string,{fileName:string;fileSize:number;contentHash:string;chunks:Set<number>}>()
const getSession = (request: Request) => {
  return getSessionFromAccessToken(request.headers.get('Authorization'))
}

const useMockTaskSession = (
  request: Request,
  handler: (session: { username: string; canComment: boolean; permissions: string[] }) => Response | Promise<Response>,
) => {
  if (shouldPassthroughTicketBackend) return passthrough()
  const session = getSession(request)
  if (!session) return fail(401, 'token 无效')
  const { permissions } = buildMenuData(session.username)
  if (!permissions.includes('agent:task')) return fail(403, '无权使用 Agent 工作台')
  return handler({ username: session.username, canComment: permissions.includes('ticket:comment'), permissions })
}

const drafts = new Map<string, { value: RetrospectiveDraft; title: string }>()

function reviewSources(ticket: TicketDetailDto) {
  const closed = ticket.timeline.filter(event => event.toStatus === 'done')
  const end = closed[0]
  if (closed.length !== 1 || !end || !['close', 'approve'].includes(end.action)) return []
  const resetAt = ticket.timeline.reduce((time, item) =>
    ['reject', 'transfer'].includes(item.action) && item.createdAt > time ? item.createdAt : time, '')
  const review = ticket.timeline.filter(item => item.action === 'advance' &&
    item.createdAt > resetAt && item.createdAt <= end.createdAt)
  const cycle = end.fromStatus === 'review' && review.length === 1 ? [...review, end] : [end]
  return cycle.flatMap(({ id, action, remark, createdAt }) =>
    remark?.trim() ? [{ id, action, remark, createdAt }] : [])
}

async function handleReview(request: Request, id: string, action: 'load' | 'save' | 'publish' | 'preview') {
  if (shouldPassthroughTicketBackend) return passthrough()
  const session = getSession(request)
  if (!session) return fail(401, 'token 无效')
  const body = action === 'save' || action === 'publish' ? await request.json() as RetrospectiveEdit : null
  const { permissions, userId } = ticketActor(session.username)
  if (!permissions.includes('ticket:view') || !permissions.includes('agent:task')) return fail(403, '无权访问复盘')
  const ticket = getTicketDetail(id)
  if (!ticket) return fail(404, '工单不存在')
  if (ticket.status !== 'done') return fail(409, '工单尚未完成')
  const current = drafts.get(id)
  const draft = current?.value
  const sources = reviewSources(ticket)
  const respond = (data: RetrospectiveDraft) => {
    if (!permissions.includes('kb:view')) return ok({ ...data, documentId: null, documentStatus: null })
    const document = mockDocuments.find(item => item.id === data.documentId)
    return ok({ ...data, documentStatus: data.documentId ? document?.status ?? 'DELETED' : null })
  }
  if (action === 'load') return draft ? respond(draft) : ok(null)
  if (action === 'preview') {
    if (!sources.length) return fail(409, '缺少处理备注')
    return ok<TicketRetrospectiveDto>({
      ticketId: id, summary: ticket.title, resolution: sources.map(item => item.remark).join('\n'),
      followUp: '模拟预览，请对照流转记录核实处理结果。', sources,
    })
  }
  if (!body || !Number.isInteger(body.version)) return fail(400, '请提供版本号')
  const now = new Date().toISOString()
  if (action === 'save') {
    if (draft?.status === 'PUBLISHED' || body.version !== (draft?.version ?? 0)) return fail(409, '草稿冲突')
    if ([body.summary, body.resolution, body.followUp].some(text =>
      typeof text !== 'string' || !text.trim() || text.length > 1000)) return fail(400, '正文不合法')
    if (!Array.isArray(body.sourceIds) || !body.sourceIds.length) return fail(400, '缺少引用')
    const selected = sources.filter(item => body.sourceIds.includes(item.id))
    if (selected.length !== body.sourceIds.length) return fail(409, '引用无效')
    const value: RetrospectiveDraft = {
      ticketId: id, status: 'DRAFT', version: body.version + 1, updatedAt: now,
      summary: body.summary.trim(), resolution: body.resolution.trim(), followUp: body.followUp.trim(), sources: selected,
    }
    drafts.set(id, { value, title: ticket.title })
    return respond(value)
  }
  if (!['ticket:approve', 'kb:view', 'kb:edit'].every(code => permissions.includes(code))) {
    return fail(403, '无权发布')
  }
  if (draft?.status === 'PUBLISHED' && [draft.version, draft.version - 1].includes(body.version)) return respond(draft)
  if (!draft || draft.version !== body.version || current?.title !== ticket.title ||
    draft.sources.some(source => !sources.some(item => JSON.stringify(item) === JSON.stringify(source)))) {
    return fail(409, '请重新核对草稿')
  }
  const documentId = 'mock-review-' + crypto.randomUUID()
  const content = [draft.summary, draft.resolution, draft.followUp].join('\n\n')
  mockDocuments.unshift({
    id: documentId, title: '工单复盘 · ' + documentId, fileName: '复盘.md', fileType: 'md',
    fileSize: new TextEncoder().encode(content).length, status: 'READY', chunkCount: 1,
    createdBy: userId, createdAt: now, updatedAt: now,
  })
  mockChunks[documentId] = [{ id: documentId + '-chunk', documentId, chunkIndex: 0, content, vectorId: documentId + '-vector' }]
  Object.assign(draft, { status: 'PUBLISHED', documentId, version: draft.version + 1, updatedAt: now })
  return respond(draft)
}

export const handlers = [
  http.post('/api/auth/login', async ({ request }) => {
    if (shouldPassthroughTicketBackend) {
      return passthrough()
    }
    await delay(350)
    const payload = (await request.json()) as LoginRequestDto

    const user = getUser(payload.username)
    if (!user) {
      // 用户不存在 → 模糊报错避免账号枚举（与后端一致，不再自助注册）
      return fail(403, '账号或密码错误')
    }
    if (payload.password !== user.password) {
      return fail(403, '账号或密码错误')
    }
    if (!user.enabled) return fail(403, '账号未激活或已被禁用')

    const session = buildSession({ username: user.username })
    const data: LoginResponseDto = { ...session }
    return ok(data, '登录成功')
  }),

  http.post('/api/auth/register', async ({ request }) => {
    if (shouldPassthroughTicketBackend) {
      return passthrough()
    }
    await delay(300)
    const payload = (await request.json()) as { username: string; email: string; password: string }
    try {
      const activationToken = registerMockUser(payload.username, payload.email, payload.password)
      return ok({ activationToken }, '注册成功')
    } catch (error) {
      return fail(409, (error as Error).message)
    }
  }),

  http.get('/api/auth/verify', async ({ request }) => {
    if (shouldPassthroughTicketBackend) {
      return passthrough()
    }
    await delay(200)
    const url = new URL(request.url)
    const token = url.searchParams.get('token') || ''
    return verifyMockUser(token) ? ok(null, '激活成功，请登录') : fail(400, '激活链接无效或已使用')
  }),

  http.get('/api/auth/roles', async ({ request }) => {
    if (shouldPassthroughTicketBackend) {
      return passthrough()
    }
    const session = getSession(request)
    if (!session || !buildUserProfile(session.username).roles.includes('admin')) return fail(403, '仅系统管理员可操作')
    await delay(100)
    return ok(roles)
  }),

  http.get('/api/auth/permissions', ({ request }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    const session = getSession(request)
    if (!session || !buildUserProfile(session.username).roles.includes('admin')) return fail(403, '仅系统管理员可操作')
    return ok(mockPermissionCatalog)
  }),
  http.post('/api/auth/roles', async ({ request }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    const session = getSession(request)
    if (!session || !buildUserProfile(session.username).roles.includes('admin')) return fail(403, '仅系统管理员可操作')
    try { saveMockRole(undefined, await request.json() as { name: string; description: string; permissions: string[] }); return ok(null, '角色已创建') }
    catch (error) { return fail(400, (error as Error).message) }
  }),
  http.put('/api/auth/roles/:id', async ({ request, params }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    const session = getSession(request)
    if (!session || !buildUserProfile(session.username).roles.includes('admin')) return fail(403, '仅系统管理员可操作')
    try { saveMockRole(String(params.id), await request.json() as { name: string; description: string; permissions: string[] }); return ok(null, '角色已更新') }
    catch (error) { return fail(400, (error as Error).message) }
  }),
  http.delete('/api/auth/roles/:id', ({ request, params }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    const session = getSession(request)
    if (!session || !buildUserProfile(session.username).roles.includes('admin')) return fail(403, '仅系统管理员可操作')
    try { deleteMockRole(String(params.id)); return ok(null, '角色已删除') }
    catch (error) { return fail(400, (error as Error).message) }
  }),

  http.post('/api/auth/refresh', async ({ request }) => {
    if (shouldPassthroughTicketBackend) {
      return passthrough()
    }
    await delay(250)
    const payload = (await request.json()) as { refreshToken: string }
    const nextSession = refreshSession(payload.refreshToken)
    if (!nextSession) {
      return fail(401, 'refresh token 已失效')
    }
    return ok<AuthTokenDto>(nextSession, '刷新成功')
  }),

  http.get('/api/auth/me', async ({ request }) => {
    if (shouldPassthroughTicketBackend) {
      return passthrough()
    }
    await delay(200)
    const session = getSession(request)
    if (!session) {
      return fail(401, 'token 无效')
    }
    const profile: UserProfile = buildUserProfile(session.username)
    return ok(profile)
  }),

  http.get('/api/auth/menu', async ({ request }) => {
    if (shouldPassthroughTicketBackend) {
      return passthrough()
    }
    await delay(220)
    const session = getSession(request)
    if (!session) {
      return fail(401, 'token 无效')
    }
    const menuData: MenuDataDto = buildMenuData(session.username)
    return ok(menuData)
  }),

  http.get('/api/auth/users', async ({ request }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    const session = getSession(request)
    if (!session || getUser(session.username)?.roles[0] !== 'admin') return fail(403, '仅系统管理员可操作')
    const url = new URL(request.url)
    const page = Number(url.searchParams.get('page') || 1)
    const pageSize = Number(url.searchParams.get('pageSize') || 10)
    const keyword = (url.searchParams.get('keyword') || '').toLowerCase()
    const roleId = url.searchParams.get('roleId')
    const enabledText = url.searchParams.get('enabled')
    const filtered = listMockUsers().filter((item) => (!keyword || `${item.username} ${item.displayName}`.toLowerCase().includes(keyword)) && (!roleId || item.roleId === roleId) && (enabledText === null || item.enabled === (enabledText === 'true')))
    return ok({ list: filtered.slice((page - 1) * pageSize, page * pageSize), page, pageSize, total: filtered.length })
  }),

  http.get('/api/auth/user-options', async ({ request }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    const session = getSession(request)
    if (!session) return fail(401, 'token 无效')
    const allowedPermissions = ['ticket:create', 'ticket:assign', 'ticket:transfer', 'asset:claim']
    const permissions = buildUserProfile(session.username).permissions
    if (!allowedPermissions.some((permission) => permissions.includes(permission))) {
      return fail(403, '无权限执行该操作')
    }
    return ok(
      listMockUsers()
        .filter((user) => user.enabled)
        .map(({ id, username, displayName }) => ({ id, username, displayName }))
    )
  }),

  http.put('/api/auth/users/:id/status', async ({ request, params }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    const session = getSession(request)
    if (!session || getUser(session.username)?.roles[0] !== 'admin') return fail(403, '仅系统管理员可操作')
    const payload = await request.json() as { enabled: boolean }
    return setMockUserStatus(String(params.id), payload.enabled) ? ok(null, '用户状态已更新') : fail(404, '用户不存在')
  }),

  http.put('/api/auth/users/:id/role', async ({ request, params }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    const session = getSession(request)
    if (!session || getUser(session.username)?.roles[0] !== 'admin') return fail(403, '仅系统管理员可操作')
    const payload = await request.json() as { roleId: string }
    if (getUser(session.username)?.id === String(params.id) && payload.roleId !== 'role-admin') return fail(400, '不能移除当前管理员的管理员身份')
    return setMockUserRole(String(params.id), payload.roleId) ? ok(null, '用户身份已更新') : fail(404, '用户或身份不存在')
  }),

  http.put('/api/auth/users/:id/password', async ({ request, params }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    const session = getSession(request)
    if (!session || getUser(session.username)?.roles[0] !== 'admin') return fail(403, '仅系统管理员可操作')
    const payload = await request.json() as { password: string }
    return setMockUserPassword(String(params.id), payload.password) ? ok(null, '密码已重置') : fail(404, '用户不存在')
  }),

  http.get('/api/agent/conversations', ({ request }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    const session = getSession(request)
    if (!session) return fail(401, 'token 无效')
    if (!buildMenuData(session.username).permissions.includes('agent:chat')) return fail(403, '无权使用 AI 问答')
    return ok(listMockConversations(session.username))
  }),

  http.get('/api/agent/conversations/:id', ({ request, params }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    const session = getSession(request)
    if (!session) return fail(401, 'token 无效')
    if (!buildMenuData(session.username).permissions.includes('agent:chat')) return fail(403, '无权使用 AI 问答')
    const detail = getMockConversation(session.username, String(params.id))
    return detail ? ok(detail) : fail(404, '会话不存在')
  }),

  http.post('/api/agent/chat', async ({ request }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    const session = getSession(request)
    if (!session) return fail(401, 'token 无效')
    if (!buildMenuData(session.username).permissions.includes('agent:chat')) return fail(403, '无权使用 AI 问答')
    const { conversationId, content } = await request.json() as { conversationId?: string; content?: string }
    if (!content?.trim()) return fail(400, '请输入问题')
    return openMockChat(session.username, content, conversationId) ?? fail(404, '会话不存在')
  }),

  http.post('/api/agent/tasks', ({ request }) => useMockTaskSession(request, async ({ username }) => {
    const { goal } = await request.json() as { goal?: string }
    if (!goal?.trim()) return fail(400, '请输入任务目标')
    return ok(createMockTask(username, goal.trim()))
  })),

  http.post('/api/agent/tasks/diagnosis', ({ request }) => useMockTaskSession(request, async ({ username, permissions }) => {
    if (!permissions.includes('ticket:view')) return fail(403, '无权读取工单进行诊断')
    const body = await request.json() as { ticketId?: string }
    if (typeof body.ticketId !== 'string' || !body.ticketId.trim()) return fail(400, '缺少工单编号')
    const ticket = getTicketDetail(body.ticketId.trim())
    if (!ticket) return fail(404, '工单不存在')
    return ok(createMockTask(username, '诊断工单 ' + ticket.id, ticket.id))
  })),

  http.post('/api/agent/tasks/:id/stream', ({ request, params }) => useMockTaskSession(request, ({ username, canComment, permissions }) => {
    const task = getMockTask(username, String(params.id))
    if (!task) return fail(404, '任务不存在')
    return openMockTaskStream(task, canComment, permissions) ?? fail(409, '任务已开始，请查看任务详情')
  })),

  http.post('/api/agent/tasks/:id/confirm', ({ request, params }) => useMockTaskSession(request, async ({ username, canComment }) => {
    const task = getMockTask(username, String(params.id))
    if (!task) return fail(404, '任务不存在')
    const { confirmationId, approved } = await request.json() as { confirmationId?: string; approved?: boolean }
    if (!confirmationId || typeof approved !== 'boolean') return fail(400, '确认信息无效')
    if (approved && !canComment) return fail(403, '无权添加工单备注')
    if (!confirmMockTask(task, confirmationId, approved)) return fail(409, '这项确认已处理或失效')
    return ok({ taskId: task.record.id, approved })
  })),

  http.post('/api/agent/tasks/:id/cancel', ({ request, params }) => useMockTaskSession(request, ({ username }) => {
    const task = getMockTask(username, String(params.id))
    if (!task) return fail(404, '任务不存在')
    cancelMockTask(task)
    return ok(null, '取消请求已处理')
  })),

  http.get('/api/agent/tasks', ({ request }) => useMockTaskSession(request, ({ username }) => ok(listMockTasks(username)))),

  http.get('/api/agent/tasks/stats', ({ request }) => useMockTaskSession(request, ({ username }) => ok(getMockTaskStats(username)))),

  http.get('/api/agent/tasks/:id', ({ request, params }) => useMockTaskSession(request, ({ username }) => {
    const task = getMockTask(username, String(params.id))
    return task
      ? ok({ task: task.record, steps: task.steps, timeline: task.timeline, pendingConfirmation: task.pending })
      : fail(404, '任务不存在')
  })),

  http.get('/api/agent/tasks/:id/evidence', ({ request, params }) => useMockTaskSession(request, ({ username }) => {
    const task = getMockTask(username, String(params.id))
    return task ? ok(task.evidence) : fail(404, '任务不存在')
  })),

  http.get('/api/agent/tasks/:id/audits', ({ request, params }) => useMockTaskSession(request, ({ username }) => {
    const task = getMockTask(username, String(params.id))
    return task ? ok(task.audits) : fail(404, '任务不存在')
  })),

  http.get('/api/tickets', async ({ request }) => {
    if (shouldPassthroughTicketBackend) {
      return passthrough()
    }
    await delay(280)
    const session = getSession(request)
    if (!session) {
      return fail(401, 'token 无效')
    }
    const url = new URL(request.url)
    const query: TicketListQueryDto = {
      page: Number(url.searchParams.get('page') || 1),
      pageSize: Number(url.searchParams.get('pageSize') || 10),
      status: (url.searchParams.get('status') || undefined) as TicketListQueryDto['status'],
      priority: (url.searchParams.get('priority') || undefined) as TicketListQueryDto['priority'],
      keyword: url.searchParams.get('keyword') || undefined,
      startDate: url.searchParams.get('startDate') || undefined,
      endDate: url.searchParams.get('endDate') || undefined,
      deadline: (url.searchParams.get('deadline') || undefined) as TicketListQueryDto['deadline'],
      deadlineAsOf: url.searchParams.get('deadlineAsOf') || undefined,
    }
    if (!buildUserProfile(session.username).permissions.includes('ticket:view')) return fail(403, '无权查看工单')
    if (query.deadline && query.deadline !== 'overdue' && query.deadline !== 'due-soon') {
      return fail(400, '无效的截止时间筛选')
    }
    return ok(queryTickets(query))
  }),

  http.get('/api/tickets/claim-queue', async ({ request }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    const session = getSession(request)
    if (!session) return fail(401, 'token 无效')
    const permissions = buildUserProfile(session.username).permissions
    if (!permissions.includes('ticket:claim')) return fail(403, '无权限执行该操作')
    const url = new URL(request.url)
    const user = getUser(session.username)
    return ok(queryClaimQueue(user?.id || session.username, Number(url.searchParams.get('page') || 1), Number(url.searchParams.get('pageSize') || 50)))
  }),

  http.get('/api/tickets/mine', async ({ request }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    const session = getSession(request)
    if (!session) return fail(401, 'token 无效')
    const url = new URL(request.url)
    const user = getUser(session.username)
    return ok(queryMine(user?.id || session.username, Number(url.searchParams.get('page') || 1), Number(url.searchParams.get('pageSize') || 10)))
  }),

  http.get('/api/tickets/reported', ({ request }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    const session = getSession(request)
    if (!session) return fail(401, 'token 无效')
    const { searchParams } = new URL(request.url)
    return ok(queryReported(ticketActor(session.username).userId,
      Number(searchParams.get('page') || 1), Number(searchParams.get('pageSize') || 10)))
  }),

  http.get('/api/tickets/reported/:id', ({ request, params }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    const session = getSession(request)
    if (!session) return fail(401, 'token 无效')
    const ticket = getReportedTicket(String(params.id), ticketActor(session.username).userId)
    return ticket ? ok(ticket) : fail(404, '工单不存在')
  }),

  http.post('/api/tickets/message-events', ({ request }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    const session = getSession(request)
    return session ? openMockTicketMessageEvents(ticketActor(session.username).userId) : fail(401, 'token 无效')
  }),

  http.get('/api/tickets/message-summaries', ({ request }) => useTicketMessages(request, (username) => {
    const ids = new URL(request.url).searchParams.get('ticketIds')?.split(',').filter(Boolean) ?? []
    return listMockTicketMessageSummaries(ids, ticketActor(username).userId)
  })),

  http.get('/api/tickets/:id/messages', ({ request, params }) => useTicketMessages(request, (username) => {
    const query = new URL(request.url).searchParams
    const number = (key: string) => query.has(key) ? Number(query.get(key)) : undefined
    return listMockTicketMessages(String(params.id), ticketActor(username).userId,
      number('beforeId'), number('afterId'), number('limit') ?? 30)
  })),

  http.post('/api/tickets/:id/messages', ({ request, params }) => useTicketMessages(request, async (username) => {
    const draft = await request.json() as TicketMessageDraft
    const user = getUser(username)
    return sendMockTicketMessage(String(params.id), ticketActor(username).userId, user?.displayName ?? username, draft)
  })),

  http.put('/api/tickets/:id/messages/read', ({ request, params }) => useTicketMessages(request, async (username) => {
    const body = await request.json() as { lastReadId: number }
    markMockTicketMessagesRead(String(params.id), ticketActor(username).userId, body?.lastReadId)
    return null
  })),

  http.get('/api/tickets/:id', async ({ request, params }) => {
    if (shouldPassthroughTicketBackend) {
      return passthrough()
    }
    await delay(220)
    const session = getSession(request)
    if (!session) {
      return fail(401, 'token 无效')
    }
    const ticket = getTicketDetail(String(params.id))
    if (!ticket) {
      return fail(404, '工单不存在')
    }
    const actor = ticketActor(session.username)
    if (!actor.permissions.includes('ticket:view') && ticket.assigneeId !== actor.userId) {
      return fail(403, '无权限执行该操作')
    }
    return ok<TicketDetailDto>(ticket)
  }),

  http.get('/api/tickets/:id/similar', ({ request, params }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    const session = getSession(request)
    if (!session) return fail(401, 'token 无效')
    const { permissions } = ticketActor(session.username)
    if (!['ticket:view', 'agent:task', 'kb:view'].every(code => permissions.includes(code))) {
      return fail(403, '无权访问复盘')
    }
    const ticket = getTicketDetail(String(params.id))
    if (!ticket) return fail(404, '工单不存在')
    const parts = ticket.title.toLowerCase()
      .replace(/工单|问题|故障|异常|处理|报修|无法|失败|请求|反馈/g, ' ')
      .match(/[\p{Script=Han}]+|[a-z0-9]+/gu) ?? []
    const words = new Set<string>()
    for (const part of parts) {
      if (/^[a-z0-9]/.test(part)) {
        if (part.length > 1 && !/^(\d+|tenant|ticket|issue|error|problem)$/.test(part)) words.add(part)
      } else {
        for (let i = 1; i < part.length; i++) words.add(part.slice(i - 1, i + 1))
      }
    }
    const candidates = [...drafts.values()].flatMap(({ value }) => {
      const { ticketId, documentId, updatedAt, summary, resolution } = value
      if (!documentId || ticketId === ticket.id ||
        !mockDocuments.some(doc => doc.id === documentId && doc.status === 'READY')) return []
      const other = getTicketDetail(ticketId)
      if (other?.status !== 'done') return []
      const matchedKeywords = [...words].slice(0, 12).filter(word => other.title.toLowerCase().includes(word))
      return matchedKeywords.length ? [{ ticketId, documentId, summary, resolution, matchedKeywords, updatedAt }] : []
    })
    candidates.sort((a, b) => b.matchedKeywords.length - a.matchedKeywords.length ||
      b.updatedAt.localeCompare(a.updatedAt) || a.ticketId.localeCompare(b.ticketId))
    return ok(candidates.slice(0, 3).map(({ ticketId, documentId, summary, resolution, matchedKeywords }) =>
      ({ ticketId, documentId, summary, resolution, matchedKeywords })))
  }),

  http.post('/api/tickets/:id/retrospective/preview', ({ request, params }) =>
    handleReview(request, String(params.id), 'preview')),
  http.get('/api/tickets/:id/retrospective/draft', ({ request, params }) =>
    handleReview(request, String(params.id), 'load')),
  http.put('/api/tickets/:id/retrospective/draft', ({ request, params }) =>
    handleReview(request, String(params.id), 'save')),
  http.post('/api/tickets/:id/retrospective/publish', ({ request, params }) =>
    handleReview(request, String(params.id), 'publish')),

  http.post('/api/tickets', async ({ request }) => {
    if (shouldPassthroughTicketBackend) {
      return passthrough()
    }
    await delay(260)
    const session = getSession(request)
    if (!session) {
      return fail(401, 'token 无效')
    }
    const payload = (await request.json()) as CreateTicketDto
    if (!payload.title || !payload.description) {
      return fail(400, '标题与描述为必填项')
    }
    const created = createTicket(session.username, payload)
    return ok(created, '工单创建成功')
  }),

  http.put('/api/tickets/:id', async ({ request, params }) => {
    if (shouldPassthroughTicketBackend) {
      return passthrough()
    }
    await delay(240)
    const session = getSession(request)
    if (!session) {
      return fail(401, 'token 无效')
    }
    const payload = (await request.json()) as UpdateTicketDto
    const updated = updateTicket(String(params.id), session.username, payload)
    if (!updated) {
      return fail(404, '工单不存在')
    }
    return ok(updated, '工单更新成功')
  }),

  http.post('/api/tickets/:id/actions', async ({ request, params }) => {
    if (shouldPassthroughTicketBackend) {
      return passthrough()
    }
    await delay(220)
    const session = getSession(request)
    if (!session) {
      return fail(401, 'token 无效')
    }
    const payload = (await request.json()) as TicketActionDto
    const ticket = getTicketDetail(String(params.id))
    if (!ticket) {
      return fail(404, '工单不存在')
    }
    const actor = ticketActor(session.username)
    const assigneeAdvance = payload.action === 'advance' && ticket.assigneeId === actor.userId
    const required = ACTION_PERMISSION[payload.action]
    if (!assigneeAdvance && (!required || !actor.permissions.includes(required))) {
      return fail(403, '无权限执行该操作')
    }
    try {
      const updated = actionTicket(String(params.id), session.username, payload)
      if (!updated) {
        return fail(404, '工单不存在')
      }
      if (payload.action === 'transfer' && updated.assigneeId && updated.assigneeId !== ticket.assigneeId &&
        updated.assigneeId !== ticket.creatorId) {
        markMockTicketHandoff(updated.id, updated.assigneeId)
      }
      if (updated.status !== ticket.status || updated.assigneeId !== ticket.assigneeId) {
        notifyMockTicketMessageChange(ticket.creatorId, ticket.assigneeId, updated.assigneeId)
      }
      return ok(updated, '工单流转成功')
    } catch (error) {
      return fail(409, (error as Error).message)
    }
  }),

  http.get('/api/tickets/:id/comments', async ({ request, params }) => {
    if (shouldPassthroughTicketBackend) {
      return passthrough()
    }
    await delay(160)
    const session = getSession(request)
    if (!session) {
      return fail(401, 'token 无效')
    }
    const ticket = getTicketDetail(String(params.id))
    if (!ticket) {
      return fail(404, '工单不存在')
    }
    const actor = ticketActor(session.username)
    if (!actor.permissions.includes('ticket:view') && ticket.assigneeId !== actor.userId) {
      return fail(403, '无权限执行该操作')
    }
    const comments = listTicketComments(String(params.id))
    if (!comments) {
      return fail(404, '工单不存在')
    }
    return ok(comments)
  }),

  http.post('/api/tickets/:id/comments', async ({ request, params }) => {
    if (shouldPassthroughTicketBackend) {
      return passthrough()
    }
    await delay(180)
    const session = getSession(request)
    if (!session) {
      return fail(401, 'token 无效')
    }
    const payload = (await request.json()) as CreateCommentDto
    if (!payload.content?.trim()) {
      return fail(400, '评论内容不能为空')
    }
    const ticket = getTicketDetail(String(params.id))
    if (!ticket) {
      return fail(404, '工单不存在')
    }
    const actor = ticketActor(session.username)
    if (!actor.permissions.includes('ticket:comment') && ticket.assigneeId !== actor.userId) {
      return fail(403, '无权限执行该操作')
    }
    const created = createTicketComment(
      String(params.id),
      session.username,
      payload
    )
    if (!created) {
      return fail(404, '工单不存在')
    }
    return ok(created, '评论创建成功')
  }),

  http.post('/api/tickets/:id/attachments', async ({ request, params }) => {
    if (shouldPassthroughTicketBackend) {
      return passthrough()
    }
    await delay(240)
    const session = getSession(request)
    if (!session) {
      return fail(401, 'token 无效')
    }
    const form = await request.formData()
    const file = form.get('file')
    if (!(file instanceof File) || !file.name) {
      return fail(400, '附件不能为空')
    }
    const ticket = getTicketDetail(String(params.id))
    if (!ticket) {
      return fail(404, '工单不存在')
    }
    const actor = ticketActor(session.username)
    if (!actor.permissions.includes('ticket:comment') && ticket.assigneeId !== actor.userId) {
      return fail(403, '无权限执行该操作')
    }
    const attachment = uploadTicketAttachment(String(params.id), file.name, file.size)
    if (!attachment) {
      return fail(404, '工单不存在')
    }
    return ok(attachment, '附件上传成功')
  }),

  http.get('/api/tickets/:id/attachments/:attachmentId/download', async ({ request, params }) => {
    if (shouldPassthroughTicketBackend) {
      return passthrough()
    }
    const session = getSession(request)
    if (!session) {
      return fail(401, 'token 无效')
    }
    const ticket = getTicketDetail(String(params.id))
    if (!ticket) {
      return fail(404, '工单不存在')
    }
    const actor = ticketActor(session.username)
    if (!actor.permissions.includes('ticket:view') && ticket.assigneeId !== actor.userId) {
      return fail(403, '无权限执行该操作')
    }
    return new HttpResponse(new Blob(['Mock 附件内容'], { type: 'application/octet-stream' }), {
      headers: { 'Content-Type': 'application/octet-stream' },
    })
  }),

  http.get('/api/assets/:assetId/inspections', ({ request, params }) => useAssetInspection(request, (actor) =>
    mockInspectionList(actor, String(params.assetId), Number(new URL(request.url).searchParams.get('page') ?? 1)))),
  http.get('/api/assets/:assetId/inspections/:id', ({ request, params }) => useAssetInspection(request, (actor) =>
    mockInspectionDetail(actor, String(params.assetId), String(params.id)))),
  http.post('/api/assets/:assetId/inspections', ({ request, params }) => useAssetInspection(request, async (actor) =>
    mockCreateInspection(actor, String(params.assetId), await request.json() as CreateInspection))),
  http.post('/api/assets/:assetId/inspections/:id/complete', ({ request, params }) => useAssetInspection(request, async (actor) =>
    mockCompleteInspection(actor, String(params.assetId), String(params.id), await request.json() as SubmitInspection))),
  http.post('/api/assets/:assetId/inspections/:id/ticket', ({ request, params }) => useAssetInspection(request, (actor) =>
    mockRaiseInspectionTicket(actor, String(params.assetId), String(params.id)))),

  http.get('/api/assets', async ({ request }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    await delay(220)
    const session = getSession(request)
    if (!session) {
      return fail(401, 'token 无效')
    }
    const url = new URL(request.url)
    const query: AssetListQueryDto = {
      page: Number(url.searchParams.get('page') || 1),
      pageSize: Number(url.searchParams.get('pageSize') || 10),
      status: (url.searchParams.get('status') || undefined) as AssetListQueryDto['status'],
      type: (url.searchParams.get('type') || undefined) as AssetListQueryDto['type'],
      keyword: url.searchParams.get('keyword') || undefined,
    }
    return ok(queryAssets(query))
  }),

  http.get('/api/assets/batch', async ({ request }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    await delay(180)
    const session = getSession(request)
    if (!session) {
      return fail(401, 'token 无效')
    }
    const url = new URL(request.url)
    const ids = (url.searchParams.get('ids') || '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean)
    return ok(getAssetsByIds(ids))
  }),

  http.get('/api/assets/:id', async ({ request, params }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    await delay(220)
    const session = getSession(request)
    if (!session) {
      return fail(401, 'token 无效')
    }
    if (!ticketActor(session.username).permissions.includes('asset:view')) return fail(403, '无权限执行该操作')
    const asset = getAssetDetail(String(params.id))
    if (!asset) {
      return fail(404, '资产不存在')
    }
    const detail: AssetDetailDto = {
      ...asset,
      relatedTickets: relatedTicketsForActor(asset.id, session.username),
    }
    return ok(detail)
  }),

  http.post('/api/assets', async ({ request }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    await delay(240)
    const session = getSession(request)
    if (!session) {
      return fail(401, 'token 无效')
    }
    const payload = (await request.json()) as CreateAssetDto
    if (!payload.name || !payload.spec) {
      return fail(400, '资产名称与规格为必填项')
    }
    const asset = createAsset(payload)
    const detail: AssetDetailDto = {
      ...asset,
      relatedTickets: [],
    }
    return ok(detail, '资产入库成功')
  }),

  http.put('/api/assets/:id', async ({ request, params }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    await delay(220)
    const session = getSession(request)
    if (!session) {
      return fail(401, 'token 无效')
    }
    const payload = (await request.json()) as UpdateAssetDto
    const updated = updateAsset(String(params.id), payload)
    if (!updated) {
      return fail(404, '资产不存在')
    }
    const detail: AssetDetailDto = {
      ...updated,
      relatedTickets: relatedTicketsForActor(updated.id, session.username),
    }
    return ok(detail, '资产更新成功')
  }),

  http.post('/api/assets/:id/actions', async ({ request, params }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    await delay(200)
    const session = getSession(request)
    if (!session) {
      return fail(401, 'token 无效')
    }
    const payload = (await request.json()) as AssetActionDto
    try {
      const updated = actionAsset(String(params.id), session.username, payload)
      if (!updated) {
        return fail(404, '资产不存在')
      }
      const detail: AssetDetailDto = {
        ...updated,
        relatedTickets: relatedTicketsForActor(updated.id, session.username),
      }
      return ok(detail, '资产状态更新成功')
    } catch (error) {
      return fail(409, (error as Error).message)
    }
  }),

  http.get('/api/ops/dashboard/metrics', async ({ request }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    await delay(220)
    const session = getSession(request)
    if (!session) {
      return fail(401, 'token 无效')
    }
    const permissions = buildUserProfile(session.username).permissions
    if (!permissions.includes('dashboard:view')) {
      return fail(403, '无权限执行该操作')
    }
    const url = new URL(request.url)
    try {
      return ok(buildTicketMetrics(url.searchParams.get('startDate') || undefined, url.searchParams.get('endDate') || undefined))
    } catch (error) {
      return fail(400, (error as Error).message)
    }
  }),

  http.get('/api/kb/documents', async ({ request }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    const session=getSession(request); if(!session)return fail(401,'token 无效'); if(!buildUserProfile(session.username).permissions.includes('kb:view'))return fail(403,'无权限执行该操作')
    const url=new URL(request.url),page=Number(url.searchParams.get('page')||1),pageSize=Number(url.searchParams.get('pageSize')||10),keyword=url.searchParams.get('keyword')||'',fileType=url.searchParams.get('fileType'),status=url.searchParams.get('status')
    const filtered=mockDocuments.filter(item=>(!keyword||`${item.title}${item.fileName}`.includes(keyword))&&(!fileType||item.fileType===fileType)&&(!status||item.status===status))
    return ok({list:filtered.slice((page-1)*pageSize,page*pageSize),page,pageSize,total:filtered.length})
  }),

  http.post('/api/kb/documents', async ({ request }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    const session=getSession(request); if(!session)return fail(401,'token 无效'); if(!buildUserProfile(session.username).permissions.includes('kb:edit'))return fail(403,'无权限执行该操作')
    const form=await request.formData(),file=form.get('file') as File,title=String(form.get('title')||file.name),id=`mock-doc-${Date.now()}`,ext=(file.name.split('.').pop()||'md') as KbDocumentDto['fileType'],now=new Date().toISOString()
    const document:KbDocumentDto={id,title,fileName:file.name,fileType:ext,fileSize:file.size,status:'PARSING',chunkCount:0,createdBy:session.username,createdAt:now,updatedAt:now};mockDocuments.unshift(document)
    window.setTimeout(()=>{document.status='READY';document.chunkCount=1;document.updatedAt=new Date().toISOString();mockChunks[id]=[{id:`${id}-chunk`,documentId:id,chunkIndex:0,content:`${file.name} 的 Mock 解析内容`,vectorId:`${id}-vector`}]},800)
    return ok(document,'文件已上传，正在解析')
  }),

  http.post('/api/kb/uploads/init', async ({ request }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    const session=getSession(request); if(!session)return fail(401,'token 无效'); if(!buildUserProfile(session.username).permissions.includes('kb:edit'))return fail(403,'无权限执行该操作')
    const body=(await request.json()) as {fileName:string;fileSize:number;contentHash:string;chunkSize?:number}
    const ready=mockDocuments.find(item=>item.contentHash===body.contentHash&&item.status==='READY')
    if(ready)return ok({instant:true,documentId:ready.id,uploaded:[]})
    const hit=[...mockUploadSessions.entries()].find(([,item])=>item.contentHash===body.contentHash)
    const sessionId=hit?hit[0]:`mock-up-${Date.now()}`
    if(!hit)mockUploadSessions.set(sessionId,{fileName:body.fileName,fileSize:body.fileSize,contentHash:body.contentHash,chunks:new Set()})
    return ok({instant:false,sessionId,uploaded:[...mockUploadSessions.get(sessionId)!.chunks].sort((a,b)=>a-b)})
  }),

  http.post('/api/kb/uploads/:sessionId/chunks', async ({ request,params }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    if(!getSession(request))return fail(401,'token 无效');if(!buildUserProfile(getSession(request)!.username).permissions.includes('kb:edit'))return fail(403,'无权限执行该操作')
    const record=mockUploadSessions.get(String(params.sessionId));if(!record)return fail(404,'上传会话不存在或已过期')
    const form=await request.formData();if(!form.get('file'))return fail(400,'分片内容不能为空')
    record.chunks.add(Number(new URL(request.url).searchParams.get('index')||0))
    return ok(null,'分片已接收')
  }),

  http.post('/api/kb/uploads/:sessionId/merge', async ({ request,params }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    const session=getSession(request); if(!session)return fail(401,'token 无效'); if(!buildUserProfile(session.username).permissions.includes('kb:edit'))return fail(403,'无权限执行该操作')
    const sessionId=String(params.sessionId),record=mockUploadSessions.get(sessionId);if(!record)return fail(404,'上传会话不存在或已过期')
    const id=`mock-doc-${Date.now()}`,ext=(record.fileName.split('.').pop()||'md') as KbDocumentDto['fileType'],now=new Date().toISOString()
    const document:KbDocumentDto={id,title:record.fileName,fileName:record.fileName,fileType:ext,fileSize:record.fileSize,status:'PARSING',chunkCount:0,contentHash:record.contentHash,createdBy:session.username,createdAt:now,updatedAt:now};mockDocuments.unshift(document)
    window.setTimeout(()=>{document.status='READY';document.chunkCount=1;document.updatedAt=new Date().toISOString();mockChunks[id]=[{id:`${id}-chunk`,documentId:id,chunkIndex:0,content:`${record.fileName} 的 Mock 解析内容`,vectorId:`${id}-vector`}]},800)
    mockUploadSessions.delete(sessionId)
    return ok(document,'文件已上传，正在解析')
  }),

  http.get('/api/kb/documents/:id/chunks', async ({ request,params }) => { if(shouldPassthroughTicketBackend)return passthrough();if(!getSession(request))return fail(401,'token 无效');if(!buildUserProfile(getSession(request)!.username).permissions.includes('kb:view'))return fail(403,'无权限执行该操作');return ok(mockChunks[String(params.id)]||[]) }),
  http.put('/api/kb/documents/:id', async ({ request,params }) => { if(shouldPassthroughTicketBackend)return passthrough();if(!getSession(request))return fail(401,'token 无效');if(!buildUserProfile(getSession(request)!.username).permissions.includes('kb:edit'))return fail(403,'无权限执行该操作');const item=mockDocuments.find(value=>value.id===String(params.id));if(!item)return fail(404,'文档不存在');item.title=String(((await request.json()) as {title:string}).title);item.updatedAt=new Date().toISOString();return ok(null,'标题已更新') }),
  http.post('/api/kb/documents/:id/retry', async ({ request,params }) => { if(shouldPassthroughTicketBackend)return passthrough();if(!getSession(request))return fail(401,'token 无效');if(!buildUserProfile(getSession(request)!.username).permissions.includes('kb:edit'))return fail(403,'无权限执行该操作');const item=mockDocuments.find(value=>value.id===String(params.id));if(!item)return fail(404,'文档不存在');if(item.status!=='FAILED')return fail(409,'仅解析失败的文档可以重试');item.status='PARSING';item.errorMsg=undefined;item.updatedAt=new Date().toISOString();window.setTimeout(()=>{item.status='READY';item.chunkCount=1;item.updatedAt=new Date().toISOString();mockChunks[item.id]=[{id:`${item.id}-chunk`,documentId:item.id,chunkIndex:0,content:`${item.fileName} 的 Mock 解析内容`,vectorId:`${item.id}-vector`}]},800);return ok(item,'已重新提交解析') }),
  http.delete('/api/kb/documents/:id', async ({ request,params }) => { if(shouldPassthroughTicketBackend)return passthrough();if(!getSession(request))return fail(401,'token 无效');if(!buildUserProfile(getSession(request)!.username).permissions.includes('kb:edit'))return fail(403,'无权限执行该操作');const index=mockDocuments.findIndex(value=>value.id===String(params.id));if(index<0)return fail(404,'文档不存在');mockDocuments.splice(index,1);delete mockChunks[String(params.id)];return ok(null,'文档已删除') }),

  http.get('/api/kb', async ({ request }) => {
    await delay(220)
    const session = getSession(request)
    if (!session) {
      return fail(401, 'token 无效')
    }
    const url = new URL(request.url)
    const query: KbListQueryDto = {
      page: Number(url.searchParams.get('page') || 1),
      pageSize: Number(url.searchParams.get('pageSize') || 10),
      keyword: url.searchParams.get('keyword') || undefined,
      tag: url.searchParams.get('tag') || undefined,
    }
    return ok(queryKbList(query))
  }),

  http.get('/api/kb/:id/versions', async ({ request, params }) => {
    await delay(200)
    const session = getSession(request)
    if (!session) {
      return fail(401, 'token 无效')
    }
    const versions = getKbVersions(String(params.id))
    if (!versions) {
      return fail(404, '文章不存在')
    }
    return ok(versions)
  }),

  http.get('/api/kb/:id', async ({ request, params }) => {
    await delay(180)
    const session = getSession(request)
    if (!session) {
      return fail(401, 'token 无效')
    }
    const detail = getKbDetail(String(params.id))
    if (!detail) {
      return fail(404, '文章不存在')
    }
    return ok(detail)
  }),

  http.post('/api/kb/save', async ({ request }) => {
    await delay(240)
    const session = getSession(request)
    if (!session) {
      return fail(401, 'token 无效')
    }
    const payload = (await request.json()) as SaveKbDto
    if (!payload.title || !payload.content) {
      return fail(400, '标题和正文不能为空')
    }
    return ok(saveKb(session.username, payload), '保存成功')
  }),

  http.get('/api/system/health', async ({ request }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    await delay(120)
    const session = getSession(request)
    if (!session) return fail(401, 'token 无效')
    if (!buildUserProfile(session.username).permissions.includes('system:observe')) return fail(403, '无权限执行该操作')
    return ok(mockSystemHealth())
  }),

  http.post('/api/system/health/check', async ({ request }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    await delay(180)
    const session = getSession(request)
    if (!session) return fail(401, 'token 无效')
    if (!buildUserProfile(session.username).permissions.includes('system:observe')) return fail(403, '无权限执行该操作')
    return ok(mockSystemHealth(true), '检查完成')
  }),

  http.get('/api/system/logs', async ({ request }) => {
    if (shouldPassthroughTicketBackend) return passthrough()
    await delay(120)
    const session = getSession(request)
    if (!session) return fail(401, 'token 无效')
    if (!buildUserProfile(session.username).permissions.includes('system:observe')) return fail(403, '无权限执行该操作')
    const url = new URL(request.url)
    const page = Number(url.searchParams.get('page') || 1)
    const pageSize = Number(url.searchParams.get('pageSize') || 10)
    const keyword = (url.searchParams.get('keyword') || '').trim().toLowerCase()
    const method = (url.searchParams.get('method') || '').trim().toUpperCase()
    const resultCodeRaw = url.searchParams.get('resultCode')
    const resultCode = resultCodeRaw == null || resultCodeRaw === '' ? undefined : Number(resultCodeRaw)
    const startMs = url.searchParams.get('startDate') ? new Date(url.searchParams.get('startDate') || '').getTime() : undefined
    const endMs = url.searchParams.get('endDate') ? new Date(url.searchParams.get('endDate') || '').getTime() : undefined
    const filtered = mockSystemLogs().filter((item) => {
      if (keyword) {
        const haystack = `${item.path} ${item.username || ''} ${item.requestId} ${item.resultMessage || ''}`.toLowerCase()
        if (!haystack.includes(keyword)) return false
      }
      if (method && item.method !== method) return false
      if (resultCode !== undefined && !Number.isNaN(resultCode) && item.resultCode !== resultCode) return false
      const created = new Date(item.createdAt).getTime()
      if (startMs !== undefined && !Number.isNaN(startMs) && created < startMs) return false
      if (endMs !== undefined && !Number.isNaN(endMs) && created > endMs) return false
      return true
    })
    const list = filtered.slice((page - 1) * pageSize, page * pageSize)
    return ok({ list, page, pageSize, total: filtered.length })
  }),
]
