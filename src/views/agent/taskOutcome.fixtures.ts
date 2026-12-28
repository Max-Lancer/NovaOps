import type { AgentTaskDetail, AgentTaskStepDto } from '@/api/agentTask'

const step = (kind: string, toolName: string | null, status: string, seq = 1): AgentTaskStepDto => ({
  id: 'step-' + seq, seq, kind, toolName, status, createdAt: null, argsJson: null, observationJson: null,
})

const detail = (steps: AgentTaskStepDto[], status = 'DONE'): AgentTaskDetail => ({
  task: {
    id: 'example', goal: '核对工单', status, eventVersion: 4,
    createdAt: '2026-09-03T08:00:00', updatedAt: '2026-09-03T08:01:00',
    resultText: status === 'DONE' ? '报告正文' : null,
  },
  steps,
})

const confirmation = step('confirm', 'ticket.comment', 'AWAITING_CONFIRM')
const write = (status: string) => ({ ...step('tool', 'ticket.comment', status), id: 'write-1' })

export const outcomeCases: Array<{ label: string; detail: AgentTaskDetail; message: string; report: boolean }> = [
  {
    label: 'failure after a completed write', detail: detail([confirmation, write('DONE')], 'FAILED'),
    message: '工单备注已写入', report: false,
  },
  {
    label: 'second confirmation without its own result',
    detail: detail([confirmation, write('DONE'), step('confirm', 'ticket.comment', 'AWAITING_CONFIRM', 2)]),
    message: '写入结果待核实', report: true,
  },
  {
    label: 'invalid report after write', detail: detail([write('DONE'), step('summary', null, 'FAILED', 3)]),
    message: '报告校验失败', report: false,
  },
  {
    label: 'retrieval timeout without confirmation',
    detail: detail([{ ...step('tool', 'kb.search', 'FAILED'), observationJson: 'timeout private-data' }, step('summary', null, 'DONE', 2)]),
    message: '知识检索失败', report: true,
  },
  {
    label: 'skipped write', detail: detail([confirmation, write('SKIPPED')]),
    message: '工单备注已跳过', report: true,
  },
  {
    label: 'approved write', detail: detail([confirmation, write('DONE')]),
    message: '工单备注已写入', report: true,
  },
  {
    label: 'uncertain write', detail: detail([confirmation], 'NEEDS_REVIEW'),
    message: '写入结果待核实', report: false,
  },
  {
    label: 'missing confirmation', detail: detail([confirmation], 'AWAITING_CONFIRM'),
    message: '正在核对确认信息', report: false,
  },
  {
    label: 'invalid confirmation',
    detail: { ...detail([confirmation], 'AWAITING_CONFIRM'), pendingConfirmation: { confirmationId: ' ', tool: 'ticket.comment', title: '备注' } },
    message: '正在核对确认信息', report: false,
  },
]
