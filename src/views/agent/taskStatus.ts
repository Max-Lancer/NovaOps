import type { TaskStepView } from '@/components/agent/TaskTimeline.vue'
import { parseStepObservation } from '@/utils/taskStep'
import type { AgentTaskDetail, AgentTaskDto } from '@/api/agentTask'

export const taskDetailStatus = (detail: AgentTaskDetail) =>
  detail.pendingConfirmationError ? 'NEEDS_REVIEW' : detail.task.status

export function taskDetailError(detail: AgentTaskDetail) {
  const error = detail.pendingConfirmationError || detail.task.errorText || ''
  return error.includes('HTTP 429') ? '服务请求已达限额，请稍后重新查询详情。' : error
}

export const taskPhase = (task: AgentTaskDto) =>
  task.status === 'RUNNING' ? task.phase || task.status : task.status

const labels: Record<string, string> = {
  QUEUED: '等待执行', WAITING_RETRY: '等待重试', RECOVERING: '恢复中', NEEDS_REVIEW: '待人工核对',
}

export const taskStatusLabel = (status: string) => labels[status] || status

export const taskStatusColor = (status: string) => {
  if (status === 'NEEDS_REVIEW' || status === 'WAITING_RETRY') return 'warning'
  if (status === 'DONE') return 'success'
  if (status === 'FAILED') return 'error'
  return 'processing'
}

export const reviewMessage = '待人工核对。任务已停止自动执行，请先核对工单和审计记录，避免重复操作。'

const writeActions = new Map([
  ['ticket.comment', '工单备注'], ['ticket.assign', '工单指派'],
  ['ticket.transfer', '工单转派'], ['ticket.close', '工单关闭操作'],
])

// 引擎的确认与实际执行共用全局步骤号。同一工具在一次任务中可能被多次调用。
function unresolvedWrite(detail: AgentTaskDetail) {
  if (taskDetailStatus(detail) !== 'DONE') return false
  const completed = new Map<number, string>()
  for (const step of detail.steps) {
    if (step.kind !== 'tool' || !step.toolName || !writeActions.has(step.toolName)) continue
    if (!['DONE', 'SKIPPED', 'FAILED'].includes(step.status)) return true
    if (step.seq != null) completed.set(step.seq, step.toolName)
  }
  return detail.steps.some(step => step.kind === 'confirm'
    && (step.seq == null || completed.get(step.seq) !== step.toolName))
}

// 后续生成报告也可能导致任务失败，不能将整个任务失败当作工单未写入。
const failedAfterWrite = (detail: AgentTaskDetail) =>
  taskDetailStatus(detail) === 'FAILED' && detail.steps.some(step =>
    step.kind === 'confirm' || (step.kind === 'tool' && writeActions.has(step.toolName || '')))

export const needsWriteCheck = (detail: AgentTaskDetail) => failedAfterWrite(detail) || unresolvedWrite(detail)

export const canReject = (tool: string, permissions: string[]) =>
  writeActions.has(tool) && permissions.includes('agent:task')

export const canApprove = (tool: string, permissions: string[]) =>
  canReject(tool, permissions) && permissions.includes(tool.replace('.', ':'))

export const canDecide = canApprove

export function pendingDecision(detail: AgentTaskDetail) {
  const pending = detail.pendingConfirmation
  if (taskDetailStatus(detail) !== 'AWAITING_CONFIRM' || !pending) return
  if (typeof pending.confirmationId === 'string' && pending.confirmationId.trim()
    && typeof pending.tool === 'string' && pending.tool.trim()) return pending
}

export const executionSteps = (detail: AgentTaskDetail): TaskStepView[] =>
  detail.steps.filter(step => step.kind === 'tool' || step.kind === 'summary').map((step, index) => ({
    id: step.id,
    revision: step.revision,
    seq: step.seq ?? index + 1,
    tool: step.toolName || '',
    title: step.toolName || step.kind,
    status: step.status,
    ...parseStepObservation(step.observationJson),
  }))

const failedReport = (detail: AgentTaskDetail) =>
  detail.steps.some(step => step.kind === 'summary' && step.status === 'FAILED')

export const taskReport = (detail: AgentTaskDetail) =>
  failedReport(detail) ? '' : detail.task.resultText || ''

// 确认记录只代表曾经请求授权。只有落库的工具步骤能够说明写操作的结果。
export function taskOutcome(detail: AgentTaskDetail) {
  const status = taskDetailStatus(detail)
  const messages: string[] = []
  const tools = detail.steps.filter(step => step.kind === 'tool')
  const failed = tools.filter(step => step.status === 'FAILED')
  const reportFailed = failedReport(detail)
  if (reportFailed) messages.push('报告校验失败，请核对执行步骤和原始证据。')
  if (failed.some(step => step.toolName === 'kb.search')) messages.push('知识检索失败，请核对报告的证据来源。')
  if (failed.some(step => step.toolName !== 'kb.search' && !writeActions.has(step.toolName || ''))) messages.push('部分工具执行失败，请查看失败步骤。')
  for (const step of tools) {
    const action = writeActions.get(step.toolName || '')
    if (!action) continue
    const prefix = step.seq == null ? '' : `第 ${step.seq} 步 · `
    if (step.status === 'DONE') messages.push(prefix + action + (step.toolName === 'ticket.comment' ? '已写入' : '已完成'))
    else if (step.status === 'SKIPPED') messages.push(prefix + action + '已跳过')
    else if (step.status === 'FAILED') messages.push(prefix + action + '失败，请核对工单。')
  }
  const unresolved = unresolvedWrite(detail)
  if (status === 'NEEDS_REVIEW' || unresolved) {
    messages.push('写入结果待核实，请先查看工单和审计记录。')
  }
  if (failedAfterWrite(detail)) {
    messages.push('任务失败前已涉及工单操作，请先核对工单，避免重复执行。')
    if (!detail.task.resultText && !reportFailed) messages.push('任务未生成报告。')
  }
  if (status === 'AWAITING_CONFIRM' && !pendingDecision(detail)) messages.push('正在核对确认信息，请稍候。')
  return { messages, partial: status === 'DONE' && (unresolved || reportFailed || failed.length > 0) }
}
