import type { AgentTaskDetail, AgentTaskDto } from '@/api/agentTask'

export const taskDetailStatus = (detail: AgentTaskDetail) =>
  detail.pendingConfirmationError ? 'NEEDS_REVIEW' : detail.task.status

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
