<script setup lang="ts">
import { computed, ref } from 'vue'
import type { AgentTaskDetail } from '@/api/agentTask'
import { taskDetailStatus, taskOutcome, taskPhase, taskStatusColor, taskStatusLabel } from '@/views/agent/taskStatus'

const props = defineProps<{ detail: AgentTaskDetail; recheck: () => Promise<void | false> | undefined }>()
const emit = defineEmits<{ evidence: [] }>()
const loading = ref(false)
const recheckFailed = ref(false)
async function reload() {
  if (loading.value) return
  loading.value = true
  recheckFailed.value = false
  try {
    recheckFailed.value = await props.recheck() === false
  } finally {
    loading.value = false
  }
}
const task = computed(() => props.detail.task)
const phase = computed(() => props.detail.pendingConfirmationError ? taskDetailStatus(props.detail) : taskPhase(task.value))
const outcome = computed(() => taskOutcome(props.detail))
const labels: Record<string, string> = {
  QUEUED: '等待执行', RUNNING: '执行中', RECOVERING: '恢复中', RETRY: '安排重试',
  APPROVED: '已批准', REJECTED: '已拒绝', EXPIRED: '确认过期', EXHAUSTED: '重试耗尽',
  AWAITING_CONFIRM: '等待确认', DONE: '已完成', FAILED: '失败', NEEDS_REVIEW: '待人工核对',
  CANCELLED: '已取消', PLAN: '计划已更新', STEP: '工具步骤',
}
const reasons: Record<string, string> = {
  CAPACITY: '执行队列已满', RETRIEVAL: '检索服务暂不可用', DATABASE: '数据库暂不可用', MODEL: '模型服务繁忙',
}
const time = (value: string) => value.replace('T', ' ').trim().slice(0, 19)
const events = computed(() => {
  const steps = new Map(props.detail.steps.map(step => [step.id, step]))
  return (props.detail.timeline || []).map(event => {
    const step = event.stepId ? steps.get(event.stepId) : undefined
    const title = labels[event.type] || event.type
    return { ...event, title: step?.toolName ? title + ' · ' + step.toolName : title }
  })
})
</script>

<template>
  <section class="recovery" aria-label="任务恢复记录">
    <header aria-live="polite">
      <a-tag v-if="outcome.partial" color="warning">已结束，存在异常</a-tag>
      <a-tag v-else :color="taskStatusColor(phase)">{{ labels[phase] || taskStatusLabel(phase) }}</a-tag>
      <span>恢复 <b>{{ task.recoveryCount ?? 0 }}</b> 次</span>
      <span>重试 <b>{{ task.retryCount ?? 0 }}</b> 次</span>
    </header>
    <p v-if="phase === 'WAITING_RETRY'">
      {{ reasons[task.retryReason || ''] || '遇到临时故障' }}
      <span v-if="task.retryAt">，最早于 {{ time(task.retryAt) }} 重试</span>
    </p>
    <p v-for="(message, index) in outcome.messages" :key="index">{{ message }}</p>
    <p v-if="recheckFailed" role="status">重新查询失败，已保留上次结果，请稍后再试。</p>
    <div class="actions">
      <a-button size="small" :loading="loading" @click="reload">重新查询详情</a-button>
      <a-button size="small" @click="emit('evidence')">查看原始证据</a-button>
    </div>
    <details v-if="events.length">
      <summary>任务时间线 · {{ events.length }} 条记录</summary>
      <ol>
        <li v-for="event in events" :key="event.version">
          <time>{{ time(event.createdAt) }}</time>
          <span>{{ event.title }}<template v-if="event.reason"> · {{ reasons[event.reason] || event.reason }}</template></span>
        </li>
      </ol>
    </details>
  </section>
</template>

<style scoped>
.recovery{background:var(--nova-surface-elevated);color:var(--nova-text);border:1px solid var(--nova-border);border-radius:12px;padding:14px 18px;font-size:13px}
.actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
header,li{display:flex;align-items:center;flex-wrap:wrap;gap:6px 16px}
header span,time,summary{color:var(--nova-text-secondary)}
b{font-size:15px;color:var(--nova-text);font-variant-numeric:tabular-nums}
summary{cursor:pointer;padding:10px 0 0}
ol{max-height:240px;overflow:auto;margin:10px 0 0;padding:0;list-style:none}
li{padding:6px 0;border-top:1px solid var(--nova-border);overflow-wrap:anywhere}
time{font-size:12px;font-variant-numeric:tabular-nums}
p{margin:8px 0 0}
</style>
