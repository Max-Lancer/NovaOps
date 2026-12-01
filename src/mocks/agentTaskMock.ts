import type {
  AgentTaskAuditDto, AgentTaskDto, AgentTaskEvidenceDto, AgentTaskPendingConfirmation,
  AgentTaskStatsDto, AgentTaskStepDto,
} from '@/api/agentTask'
import { mockSseResponse, type MockSseWriter } from './agentMockSse'
import { createTicketComment, getTicketDetail } from './ticketDb'

interface MockTask {
  owner: string
  record: AgentTaskDto
  steps: AgentTaskStepDto[]
  audits: AgentTaskAuditDto[]
  evidence: AgentTaskEvidenceDto[]
  pending?: AgentTaskPendingConfirmation
  stream?: MockSseWriter
}

const tasks = new Map<string, MockTask>()
const sampleTicketId = 'A-TICKET-0001'

const updateStatus = (task: MockTask, status: string) => {
  task.record.status = status
  task.record.updatedAt = new Date().toISOString()
}

export const createMockTask = (owner: string, goal: string) => {
  const id = crypto.randomUUID()
  const createdAt = new Date().toISOString()
  tasks.set(id, {
    owner,
    record: { id, goal, status: 'CREATED', createdAt, updatedAt: createdAt },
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

const recordTool = (task: MockTask, tool: string, title: string, args: Record<string, unknown>, result: Record<string, unknown>, confirmed = false) => {
  const at = Date.now()
  const seq = task.steps.length + 1
  const payload = JSON.stringify(result)
  task.steps.push({
    id: crypto.randomUUID(), seq, kind: 'tool', toolName: tool, status: 'DONE',
    argsJson: JSON.stringify(args), observationJson: JSON.stringify({ observation: payload, at }),
    createdAt: new Date(at).toISOString(),
  })
  const evidence = { id: crypto.randomUUID(), taskId: task.record.id, seq, toolName: tool, observationJson: payload, confirmed }
  task.evidence.push(evidence)
  addAudit(task, tool, args, result, tool === 'ticket.comment', confirmed)
  task.stream?.send('step', { seq, tool, title, status: 'DONE', observation: payload, at })
  task.stream?.send('evidence', { id: evidence.id, tool, confirmed, at })
}

const finishTask = (task: MockTask, summary: string) => {
  task.pending = undefined
  task.record.resultText = summary
  updateStatus(task, 'DONE')
  task.stream?.send('result', { summary, at: Date.now() })
  task.stream?.close()
}

export const openMockTaskStream = (task: MockTask, canComment: boolean) => {
  if (task.record.status !== 'CREATED') return undefined
  updateStatus(task, 'RUNNING')

  const goal = task.record.goal
  const wantsComment = /(?:添加|写入|补充)(?:处理)?备注/u.test(goal)
  const ticketId = goal.match(/\bA-TICKET-\d{4}\b/iu)?.[0]?.toUpperCase()
  const note = goal.match(/(?:添加|写入|补充)(?:处理)?备注[：:]\s*(.+)/su)?.[1]?.trim()
  const offerConfirmation = Boolean(wantsComment && ticketId && note && canComment)
  return mockSseResponse((writer) => {
    task.stream = writer
    const plan = [{ seq: 1, tool: 'ticket.detail', title: '查看工单', why: '核对工单编号和当前状态' }]
    if (offerConfirmation) {
      plan.push({ seq: 2, tool: 'ticket.comment', title: '添加工单备注', why: '预览备注并等待人工确认' })
    }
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
    return () => { task.stream = undefined }
  })
}

export const confirmMockTask = (task: MockTask, confirmationId: string, approved: boolean) => {
  const pending = task.pending
  if (!pending || task.record.status !== 'AWAITING_CONFIRM' || pending.confirmationId !== confirmationId) return false
  task.pending = undefined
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
    finishTask(task, `已将确认的备注写入工单 ${ticketId}。`)
  } else {
    addAudit(task, 'ticket.comment', { ticketId }, { approved: false }, true, false)
    finishTask(task, `已拒绝为工单 ${ticketId} 添加备注。`)
  }
  return true
}

export const cancelMockTask = (task: MockTask) => {
  if (!['CREATED', 'RUNNING', 'AWAITING_CONFIRM'].includes(task.record.status)) return
  task.pending = undefined
  updateStatus(task, 'CANCELLED')
  task.stream?.close()
}
