import type {
  AgentTaskAuditDto, AgentTaskDto, AgentTaskEvidenceDto, AgentTaskPendingConfirmation,
  AgentTaskStatsDto, AgentTaskStepDto,
} from '@/api/agentTask'
import { mockSseResponse, type MockSseWriter } from './agentMockSse'
import { createTicketComment, getTicketDetail } from './ticketDb'
import { getAssetDetail } from './assetDb'

interface MockTask {
  timeline: import('@/api/agentTask').TaskTransition[]
  owner: string
  record: AgentTaskDto
  steps: AgentTaskStepDto[]
  audits: AgentTaskAuditDto[]
  evidence: AgentTaskEvidenceDto[]
  diagnosisTicketId?: string
  diagnosisReport?: string
  pending?: AgentTaskPendingConfirmation
  stream?: MockSseWriter
}

const tasks = new Map<string, MockTask>()
const sampleTicketId = 'A-TICKET-0001'

const transition = (task: MockTask, type: string, stepId?: string) => {
  const version = task.timeline.length + 1
  task.timeline.push({ version, type, stepId, createdAt: new Date().toISOString() })
  task.record.eventVersion = version
}

const updateStatus = (task: MockTask, status: string) => {
  task.record.status = status
  task.record.phase = status
  transition(task, status)
  task.record.updatedAt = new Date().toISOString()
}

export const createMockTask = (owner: string, goal: string, diagnosisTicketId?: string) => {
  const id = crypto.randomUUID()
  const createdAt = new Date().toISOString()
  tasks.set(id, {
    owner,
    diagnosisTicketId,
    timeline: [{ type: 'QUEUED', version: 1, createdAt }],
    record: { id, goal, status: 'CREATED', phase: 'QUEUED', retryCount: 0, recoveryCount: 0,
      eventVersion: 1, createdAt, updatedAt: createdAt },
    steps: [], audits: [], evidence: [],
  })
  return { taskId: id }
}

const ownedTasks = (owner: string) => [...tasks.values()].filter((task) => task.owner === owner)

export const listMockTasks = (owner: string) => ownedTasks(owner)
  .map((task) => task.record)
  .sort((first, second) => second.updatedAt.localeCompare(first.updatedAt))

export const getMockTask = (owner: string, id: string) => {
  const task = tasks.get(id)
  return task?.owner === owner ? task : undefined
}

export const getMockTaskStats = (owner: string): AgentTaskStatsDto => {
  const items = ownedTasks(owner)
  const byStatus: Record<string, number> = {}
  let steps = 0
  let writeOperations = 0
  let confirmedOperations = 0
  for (const task of items) {
    const { status } = task.record
    byStatus[status] = (byStatus[status] || 0) + 1
    steps += task.steps.length
    writeOperations += task.audits.filter((audit) => audit.writeOperation).length
    confirmedOperations += task.audits.filter((audit) => audit.writeOperation && audit.confirmed).length
  }
  const finished = (byStatus.DONE || 0) + (byStatus.FAILED || 0) + (byStatus.CANCELLED || 0)
  return {
    recoveryCount: 0, retryCount: 0, waitingRetry: 0,
    total: items.length, byStatus, successRate: finished ? (byStatus.DONE || 0) / finished : 0,
    avgSteps: items.length ? steps / items.length : 0, writeOperations, confirmedOperations,
  }
}

const addAudit = (task: MockTask, tool: string, args: Record<string, unknown>, result: Record<string, unknown>, writeOperation: boolean, confirmed: boolean) => {
  task.audits.push({
    id: crypto.randomUUID(), taskId: task.record.id, source: 'task', toolName: tool,
    argsDigest: JSON.stringify(args), resultDigest: JSON.stringify(result), writeOperation,
    confirmed, allowed: true, createdAt: new Date().toISOString(),
  })
}

const recordTool = (task: MockTask, tool: string, title: string, args: Record<string, unknown>, result: Record<string, unknown> | string, confirmed = false, status: 'DONE' | 'SKIPPED' = 'DONE') => {
  const at = Date.now()
  const seq = task.steps.length + 1
  const payload = typeof result === 'string' ? result : JSON.stringify(result)
  task.steps.push({
    id: crypto.randomUUID(), seq, kind: 'tool', toolName: tool, status,
    argsJson: JSON.stringify(args), observationJson: JSON.stringify({ observation: payload, at }),
    createdAt: new Date(at).toISOString(),
  })
  addAudit(task, tool, args, typeof result === 'string' ? { message: result } : result,
    tool === 'ticket.comment', confirmed)
  transition(task, 'STEP', task.steps[task.steps.length - 1]?.id)
  task.stream?.send('step', { seq, tool, title, status, observation: payload, at })
  if (status === 'DONE' && typeof result !== 'string') {
    const evidence = { id: crypto.randomUUID(), taskId: task.record.id, seq, toolName: tool, observationJson: payload, confirmed }
    task.evidence.push(evidence)
    task.stream?.send('evidence', { id: evidence.id, tool, confirmed, at })
  }
}

const finishTask = (task: MockTask, summary: string) => {
  task.pending = undefined
  task.record.resultText = summary
  updateStatus(task, 'DONE')
  task.stream?.send('result', { summary, at: Date.now() })
  task.stream?.close()
}

const prepareDiagnosis = (task: MockTask, writer: MockSseWriter, canComment: boolean, permissions: string[]) => {
  const ticket = getTicketDetail(task.diagnosisTicketId || '')
  if (!ticket) {
    finishTask(task, '未找到要诊断的工单。')
    return
  }
  const assets = permissions.includes('asset:view')
    ? ticket.assetIds.slice(0, 2).flatMap((id) => getAssetDetail(id) ?? []) : []
  const query = [
    Array.from(ticket.title.trim()).slice(0, 200).join(''),
    Array.from(ticket.description.trim().replace(/\s+/gu, ' ')).slice(0, 800).join(''),
  ].filter(Boolean).join(' ')
  const canSearch = permissions.includes('kb:view')
  const guide = canSearch && /VPN/iu.test(query)
    ? { documentName: 'VPN 故障排查手册（演示）', content: '先记录断连时间和客户端错误码，并核对网关连通性。' }
    : undefined
  const plan = [{ tool: 'ticket.detail', title: '查看工单' },
    ...assets.map(() => ({ tool: 'asset.detail', title: '查看关联资产' })),
    ...(canSearch ? [{ tool: 'kb.search', title: '检索处理资料' }] : []),
  ]
  task.record.planJson = JSON.stringify(plan)
  writer.send('plan', { steps: plan.map((step, index) => ({ ...step, seq: index + 1 })), at: Date.now() })
  recordTool(task, 'ticket.detail', '查看工单', { ticketId: ticket.id },
    { id: ticket.id, title: ticket.title, status: ticket.status })
  for (const asset of assets) {
    recordTool(task, 'asset.detail', '查看关联资产', { assetId: asset.id },
      { id: asset.id, name: asset.name, status: asset.status })
  }
  const emptyReason = '知识库中没有与查询相关的内容'
  if (canSearch) {
    recordTool(task, 'kb.search', '检索处理资料', { query, topK: 3 },
      guide ? { chunks: [guide] } : '执行成功但没有结果：' + emptyReason)
  }
  const followUp = guide ? '实际开始时间、发生频率和已尝试的步骤。'
    : canSearch ? emptyReason : '当前任务未执行知识库检索，请核对知识库权限。'
  task.diagnosisReport = [
    '### 已知事实', ticket.title,
    '### 排查建议', guide?.content || '缺少经过校验的知识库证据，未生成处置建议或备注。',
    '### 待核实信息', followUp,
  ].join('\n\n')
  if (!canComment || !guide) {
    finishTask(task, task.diagnosisReport)
    return
  }
  const args = { ticketId: ticket.id, content: guide.content }
  task.pending = {
    confirmationId: crypto.randomUUID(), tool: 'ticket.comment', title: '添加处置备注',
    args, preview: { ...args, title: ticket.title },
  }
  updateStatus(task, 'AWAITING_CONFIRM')
  writer.send('confirm_required', { ...task.pending, at: Date.now() })
}

export const openMockTaskStream = (task: MockTask, canComment: boolean, permissions: string[]) => {
  if (task.record.status !== 'CREATED') {
    if (!['RUNNING', 'AWAITING_CONFIRM'].includes(task.record.status)) return undefined
    return mockSseResponse(writer => {
      task.stream = writer
      writer.send('plan', { taskId: task.record.id, leaseEpoch: 1 })
      return () => { if (task.stream === writer) task.stream = undefined }
    })
  }
  updateStatus(task, 'RUNNING')

  const goal = task.record.goal
  const wantsComment = /(?:添加|写入|补充)(?:处理)?备注/u.test(goal)
  const ticketId = goal.match(/\bA-TICKET-\d{4}\b/iu)?.[0]?.toUpperCase()
  const note = goal.match(/(?:添加|写入|补充)(?:处理)?备注[：:]\s*(.+)/su)?.[1]?.trim()
  const offerConfirmation = Boolean(wantsComment && ticketId && note && canComment)
  return mockSseResponse((writer) => {
    task.stream = writer
    writer.send('plan', { taskId: task.record.id, leaseEpoch: 1 })
    if (task.diagnosisTicketId) {
      prepareDiagnosis(task, writer, canComment, permissions)
      return () => { if (task.stream === writer) task.stream = undefined }
    }
    const plan = [{ seq: 1, tool: 'ticket.detail', title: '查看工单', why: '核对工单编号和当前状态' }]
    if (offerConfirmation) {
      plan.push({ seq: 2, tool: 'ticket.comment', title: '添加工单备注', why: '预览备注并等待人工确认' })
    }
    task.record.planJson = JSON.stringify(plan)
    writer.send('plan', { steps: plan, at: Date.now() })

    setTimeout(() => {
      if (task.record.status !== 'RUNNING') return
      const ticket = getTicketDetail(ticketId ?? sampleTicketId)
      if (!ticket) {
        finishTask(task, `演示工单 ${ticketId} 未找到，请核对编号。`)
        return
      }
      recordTool(task, 'ticket.detail', '查看工单', { ticketId: ticket.id }, {
        id: ticket.id, title: ticket.title, status: ticket.status,
      })

      if (offerConfirmation) {
        const args = { ticketId: ticket.id, content: note }
        task.pending = {
          confirmationId: crypto.randomUUID(), tool: 'ticket.comment', title: '添加工单备注',
          args, preview: { ...args, title: ticket.title },
        }
        updateStatus(task, 'AWAITING_CONFIRM')
        writer.send('confirm_required', { ...task.pending, at: Date.now() })
      } else if (wantsComment) {
        finishTask(task, canComment ? '请提供演示工单编号和备注内容。' : '当前账号缺少工单备注权限。')
      } else {
        finishTask(task, `已查看 ${ticket.id}《${ticket.title}》。工单状态为 ${ticket.status}。`)
      }
    }, 480)

    // 关闭客户端页面后，挂起请求仍可通过任务详情找回。
    return () => { if (task.stream === writer) task.stream = undefined }
  })
}

export const confirmMockTask = (task: MockTask, confirmationId: string, approved: boolean) => {
  const pending = task.pending
  if (!pending || task.record.status !== 'AWAITING_CONFIRM' || pending.confirmationId !== confirmationId) return false
  task.pending = undefined
  transition(task, approved ? 'APPROVED' : 'REJECTED')
  const ticketId = String(pending.args?.ticketId ?? '')
  const content = String(pending.args?.content ?? '')
  if (approved) {
    const comment = createTicketComment(ticketId, task.owner, { content })
    if (!comment) {
      task.record.errorText = '写入备注时未找到工单。'
      updateStatus(task, 'FAILED')
      task.stream?.send('error', { message: task.record.errorText })
      task.stream?.close()
      return true
    }
    recordTool(task, 'ticket.comment', '添加工单备注', { ticketId, content }, { ticketId, commentId: comment.id }, true)
    finishTask(task, (task.diagnosisReport ? task.diagnosisReport + '\n\n' : '') + '已将确认的备注写入工单 ' + ticketId + '。')
  } else {
    recordTool(task, 'ticket.comment', '添加工单备注', { ticketId }, { approved: false }, false, 'SKIPPED')
    finishTask(task, (task.diagnosisReport ? task.diagnosisReport + '\n\n' : '') + '已拒绝为工单 ' + ticketId + ' 添加备注。')
  }
  return true
}

export const cancelMockTask = (task: MockTask) => {
  if (!['CREATED', 'RUNNING', 'AWAITING_CONFIRM'].includes(task.record.status)) return
  task.pending = undefined
  updateStatus(task, 'CANCELLED')
  task.stream?.close()
}
