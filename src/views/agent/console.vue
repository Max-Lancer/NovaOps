<script setup lang="ts">
import { computed, defineAsyncComponent, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { message } from 'ant-design-vue'
import { useRoute, useRouter } from 'vue-router'
import { AGENT_CONSOLE } from '@/router/agentRoutes'
import {
  cancelTaskApi,
  confirmTaskApi,
  createTaskApi,
  createTicketDiagnosisApi,
  getTaskStatsApi,
  listTasksApi,
} from '@/api/agentTask'
import type { AgentTaskDto, AgentTaskStatsDto, AgentTaskDetail } from '@/api/agentTask'
import { useAuthStore } from '@/store/auth'
import { observeTask } from './taskSync'
import TaskRecovery from '@/components/agent/TaskRecovery.vue'
import TaskTimeline from '@/components/agent/TaskTimeline.vue'
import TaskEvidencePanel from '@/components/agent/TaskEvidencePanel.vue'
import type { TaskStepView } from '@/components/agent/TaskTimeline.vue'
import { stepSpanText } from '@/utils/taskStep'
import { canApprove, canReject, executionSteps, needsWriteCheck, pendingDecision, reviewMessage, taskDetailError, taskDetailStatus, taskPhase, taskReport, taskStatusColor, taskStatusLabel } from './taskStatus'
import { getAuthSessionVersion } from '@/utils/request/token'

const auth = useAuthStore()
const canAccess = computed(() => auth.permissions.includes('agent:task'))
const evidencePanel = ref<InstanceType<typeof TaskEvidencePanel> | null>(null)
const Preview = defineAsyncComponent(() => import('@/components/markdown/MdPreviewAsync.vue'))
const emit = defineEmits<{ pendingConfirmationChange: [pending: boolean] }>()
const route = useRoute()
const router = useRouter()

interface PlanStepView { seq: number; tool: string; title: string; why: string }
interface ConfirmInfo { session: number; confirmationId: string; tool: string; title: string; preview: Record<string, unknown> }
interface TaskRun {
  controller: AbortController
  sessionVersion: number
  id?: string
  stopped: boolean
}

const suggestions = [
  '把 VPN 掉线的工单转派给 Jerry，并附上处理备注',
  '查一下目前所有待处理的工单，给我一份摘要',
  '知识库里有哪些文档？检索一下 VPN 相关的处置手册',
]

const goal = ref('')
// 用户刚提交并可能继续编辑的任务。断线后的补查不能把草稿填回原目标。
let startedTaskId = ''
const running = ref(false)
const taskId = ref('')
const planSteps = ref<PlanStepView[]>([])
const executed = ref<TaskStepView[]>([])
const confirmInfo = ref<ConfirmInfo | null>(null)
const confirmVisible = ref(false)
const confirmSubmitting = ref(false)
const active = ref(true)
const result = ref('')
const errorText = ref('')
const needsReview = ref(false)
const snapshot = ref<AgentTaskDetail>()
const consumed = new Set<string>()
const recentTasks = ref<AgentTaskDto[]>([])
// 详情和最近任务可能并发返回，迟到的列表不能覆盖当前任务的核对提示。
const recentStatus = (item: AgentTaskDto) =>
  item.id === taskId.value && needsReview.value ? 'NEEDS_REVIEW'
    : taskPhase(snapshot.value?.task.id === item.id && (snapshot.value.task.eventVersion ?? 0) >= (item.eventVersion ?? 0)
      ? snapshot.value.task : item)
const stats = ref<AgentTaskStatsDto | null>(null)
const viewingHistory = ref(false)
const pollingNotice = ref('')
const cancelling = ref('')
const historyRunning = ref(false)

let currentRun: TaskRun | undefined
let ticketVersion = 0
let historyRequest = 0
let tracking: ReturnType<typeof observeTask> | undefined
const linkedTask = computed(() =>
  route.path === AGENT_CONSOLE && typeof route.query.taskId === 'string' ? route.query.taskId : '',
)
const diagnosisTicketId = computed(() =>
  route.path === AGENT_CONSOLE && typeof route.query.ticketId === 'string' ? route.query.ticketId : '',
)
const stopHistoryPolling = () => {
  tracking?.stop()
  tracking = undefined
}

const selectHistory = (id: string) => {
  void router.push({ path: AGENT_CONSOLE, query: { taskId: id } })
}
const rememberTask = (id?: string) => {
  if (route.path === AGENT_CONSOLE) {
    return router.replace({ path: AGENT_CONSOLE, query: { ...route.query, taskId: id } })
  }
}
let mounted = true

const canSubmit = computed(() =>
  canAccess.value && Boolean(diagnosisTicketId.value || goal.value.trim())
    && !running.value && !confirmSubmitting.value && !needsReview.value && !pollingNotice.value
    && !confirmInfo.value && snapshot.value?.task.status !== 'AWAITING_CONFIRM'
    && !(snapshot.value && needsWriteCheck(snapshot.value)),
)
const canConfirm = computed(() => confirmInfo.value && canReject(confirmInfo.value.tool, auth.permissions))
const canApprovePending = computed(() => confirmInfo.value && canApprove(confirmInfo.value.tool, auth.permissions))
const confirmationOpen = computed(() => active.value && confirmVisible.value && Boolean(canConfirm.value))
watch(() => Boolean(confirmInfo.value), (pending) => emit('pendingConfirmationChange', pending))

const clearConfirmation = () => {
  confirmInfo.value = null
  confirmVisible.value = false
}

const ownsSession = (sessionVersion: number) => mounted && sessionVersion === getAuthSessionVersion()
const isCurrentRun = (run: TaskRun) =>
  currentRun === run && ownsSession(run.sessionVersion) && !run.controller.signal.aborted

// SSE 无终态结束或取消未成功时，以当前用户选中的任务详情跟进，不再发起一次任务。
type TaskReference = Pick<TaskRun, 'id' | 'sessionVersion'>
const followTask = (run: TaskReference, notice: string) => {
  if (!run.id || currentRun || !ownsSession(run.sessionVersion) || taskId.value !== run.id) return
  if (active.value && linkedTask.value !== run.id) return
  viewingHistory.value = true
  pollingNotice.value = notice
  if (active.value) void openHistory(run.id, true)
}

const cancelStoppedRun = async (run: TaskReference) => {
  if (!run.id || !ownsSession(run.sessionVersion) || cancelling.value === run.id) return
  cancelling.value = run.id
  try {
    await cancelTaskApi(run.id, run.sessionVersion)
    if (viewingHistory.value || snapshot.value?.task.id === run.id) followTask(run, '正在核对取消结果。')
  } catch (caught) {
    const error = caught as { message?: string; response?: { data?: { message?: string } } }
    const reason = error?.response?.data?.message || error?.message || '请检查任务状态'
    followTask(run, '未能停止任务。' + reason)
  } finally {
    if (cancelling.value === run.id) cancelling.value = ''
  }
  if (!currentRun && ownsSession(run.sessionVersion)) {
    void refreshRecent()
    void refreshStats()
  }
}


const confirmRate = computed(() => {
  if (!stats.value || !stats.value.writeOperations) return '—'
  return `${Math.round((stats.value.confirmedOperations / stats.value.writeOperations) * 100) }%`
})

//任务总耗时：实时流用 plan→result 事件差；历史回放退化为首尾步骤差
const planAt = ref<number | undefined>()
const resultAt = ref<number | undefined>()
const totalDuration = computed(() =>
  stepSpanText(executed.value.map((step) => step.at), planAt.value, resultAt.value),
)

const upsert = (step: TaskStepView) => {
  const index = executed.value.findIndex((item) => item.seq === step.seq)
  if (index >= 0) {
    executed.value.splice(index, 1, step)
  } else {
    executed.value.push(step)
  }
}

const handleEvent = (event: string, data: Record<string, unknown>) => {
  const at = typeof data.at === 'number' ? data.at : undefined
  if (event === 'plan') {
    planAt.value = at
    const steps = Array.isArray(data.steps) ? data.steps as Array<Record<string, unknown>> : []
    planSteps.value = steps.map((step, index) => ({
      seq: Number(step.seq || index + 1),
      tool: String(step.tool || ''),
      title: String(step.title || step.tool || ''),
      why: String(step.why || ''),
    }))
  }
  if (event === 'step') {
    upsert({
      revision: typeof data.revision === 'number' ? data.revision : undefined,
      seq: Number(data.seq || 0),
      tool: String(data.tool || ''),
      title: String(data.title || data.tool || ''),
      status: String(data.status || ''),
      observation: String(data.observation || ''),
      at,
    })
  }
  if (event === 'confirm_required') {
    if (typeof data.confirmationId !== 'string' || !data.confirmationId.trim() || consumed.has(data.confirmationId)) return
    confirmInfo.value = {
      session: getAuthSessionVersion(),
      confirmationId: String(data.confirmationId || ''),
      tool: String(data.tool || ''),
      title: String(data.title || data.tool || ''),
      preview: (data.preview || {}) as Record<string, unknown>,
    }
    confirmVisible.value = true
  }
  if (event === 'result') {
    clearConfirmation()
    result.value = String(data.summary || '')
    resultAt.value = at
  }
  if (event === 'error') {
    clearConfirmation()
    needsReview.value = data.status === 'NEEDS_REVIEW'
    errorText.value = String(data.message || (needsReview.value ? '' : '任务失败'))
  }
}

const run = async () => {
  const question = goal.value.trim()
  const diagnosisId = diagnosisTicketId.value
  if (!canSubmit.value) return
  const live: TaskRun = {
    controller: new AbortController(),
    sessionVersion: getAuthSessionVersion(),
    stopped: false,
  }
  currentRun = live
  let attached = false
  snapshot.value = undefined
  stopHistoryPolling()
  historyRequest++
  running.value = true
  viewingHistory.value = false
  historyRunning.value = false
  taskId.value = ''
  result.value = ''
  errorText.value = ''
  planSteps.value = []
  executed.value = []
  clearConfirmation()
  planAt.value = undefined
  resultAt.value = undefined
  try {
    await rememberTask()
    if (!isCurrentRun(live)) return
    const { taskId: id } = await (diagnosisId ? createTicketDiagnosisApi(diagnosisId) : createTaskApi(question))
    live.id = id
    if (live.stopped) {
      await cancelStoppedRun(live)
      return
    }
    if (!isCurrentRun(live)) return
    taskId.value = id
    startedTaskId = id
    if (linkedTask.value && linkedTask.value !== id) {
      currentRun = undefined
      running.value = false
      void openHistory(linkedTask.value)
      return
    }
    if (!linkedTask.value) await rememberTask(id)
    if (!isCurrentRun(live)) return
    attached = true
    track(id, live)
  } catch (caught) {
    if (isCurrentRun(live) && (caught as Error).name !== 'AbortError') {
      errorText.value = (caught as Error).message || '任务执行失败'
      message.error(errorText.value)
    }
  } finally {
    if (!attached && isCurrentRun(live)) {
      currentRun = undefined
      running.value = false
      if (live.id) followTask(live, '正在定期查询任务进度。')
      void refreshRecent()
      void refreshStats()
    }
  }
}

const onConfirm = async (approved: boolean) => {
  const pending = confirmInfo.value
  if (!confirmationOpen.value || !pending || !ownsSession(pending.session) || confirmSubmitting.value) return
  if (approved && !canApprovePending.value) return
  const id = taskId.value
  const sessionVersion = getAuthSessionVersion()
  const version = ticketVersion
  const isCurrent = () => version === ticketVersion && ownsSession(sessionVersion)
  confirmSubmitting.value = true
  try {
    await confirmTaskApi(id, pending.confirmationId, approved)
    if (!isCurrent()) return
    consumed.add(pending.confirmationId)
    if (confirmInfo.value === pending) clearConfirmation()
    if (taskId.value === id) await tracking?.refresh()
  } catch (caught) {
    if (isCurrent() && taskId.value === id) {
      message.error((caught as Error).message || '确认失败')
      await tracking?.refresh()
    }
  } finally {
    if (isCurrent()) confirmSubmitting.value = false
  }
}

const onCancelTask = () => {
  const live = currentRun
  if (!live) {
    if ((pollingNotice.value || historyRunning.value) && taskId.value && taskId.value === linkedTask.value) {
      void cancelStoppedRun({ id: taskId.value, sessionVersion: getAuthSessionVersion() })
    }
    return
  }
  stopHistoryPolling()
  live.stopped = true
  currentRun = undefined
  running.value = false
  clearConfirmation()
  live.controller.abort()
  void cancelStoppedRun(live)
}

let recentEpoch = 0
const failureCode = (error: unknown) => {
  const failure = error as { code?: number; response?: { status?: number } }
  return failure.response?.status ?? failure.code
}
const clearCachedTaskLists = () => {
  recentEpoch++
  statsRequest++
  recentTasks.value = []
  stats.value = null
}
const refreshRecent = async () => {
  const epoch = recentEpoch
  const sessionVersion = getAuthSessionVersion()
  try {
    const items = await listTasksApi()
    if (epoch !== recentEpoch || !ownsSession(sessionVersion)) return
    recentTasks.value = items
  } catch (caught) {
    if (epoch !== recentEpoch || !ownsSession(sessionVersion)) return
    // 账号权限整体失效时，撤权前已经发出的列表响应也不能再写回。
    if (failureCode(caught) === 401 || failureCode(caught) === 403) clearCachedTaskLists()
  }
}

let statsRequest = 0
const refreshStats = async () => {
  const request = ++statsRequest
  const sessionVersion = getAuthSessionVersion()
  try {
    const nextStats = await getTaskStatsApi()
    if (request === statsRequest && ownsSession(sessionVersion)) stats.value = nextStats
  } catch { /* 统计失败不打断主流程 */ }
}

const applySnapshot = (detail: AgentTaskDetail) => {
  const id = detail.task.id
  if (snapshot.value?.task.id === id && (detail.task.eventVersion ?? 0) < (snapshot.value.task.eventVersion ?? 0)) return
  const previous = snapshot.value?.task
  // 当前这次执行的快照只同步进度，不能覆盖用户在等待详情时改过的草稿。
  // 从历史任务进入时 currentRun 不属于该任务，仍然载入它自己的目标。
  if (previous?.id !== id && currentRun?.id !== id && id !== startedTaskId) goal.value = detail.task.goal
  if (detail.task.status === 'RUNNING' && (previous?.phase !== detail.task.phase
    || previous?.recoveryCount !== detail.task.recoveryCount || previous?.retryCount !== detail.task.retryCount)) {
    void refreshStats()
  }
  snapshot.value = detail
  taskId.value = id
  result.value = taskReport(detail)
  const status = taskDetailStatus(detail)
  historyRunning.value = status === 'RUNNING'
  needsReview.value = status === 'NEEDS_REVIEW'
  errorText.value = taskDetailError(detail)
  if (detail.task.planJson) {
    try {
      const plan: unknown = JSON.parse(detail.task.planJson)
      if (Array.isArray(plan)) handleEvent('plan', { steps: plan })
    } catch { planSteps.value = [] }
  } else planSteps.value = []
  planAt.value = undefined
  resultAt.value = undefined
  executed.value = executionSteps(detail)
  const pending = pendingDecision(detail)
  if (!pending || consumed.has(pending.confirmationId)) clearConfirmation()
  else if (confirmInfo.value?.confirmationId !== pending.confirmationId) {
    confirmInfo.value = {
      session: getAuthSessionVersion(),
      confirmationId: String(pending.confirmationId || ''),
      tool: String(pending.tool || ''),
      title: String(pending.title || pending.tool || ''),
      preview: (pending.preview || {}) as Record<string, unknown>,
    }
    confirmVisible.value = true
  }
}

const track = (id: string, live?: TaskRun) => {
  const request = ++historyRequest
  const sessionVersion = getAuthSessionVersion()
  const current = () => request === historyRequest && ownsSession(sessionVersion)
  const release = () => {
    if (live && currentRun === live) {
      running.value = false
      currentRun = undefined
    }
  }
  tracking = observeTask(id, {
    legacy: live ? (event, data) => {
      if (isCurrentRun(live)) handleEvent(event, data)
    } : undefined,
    snapshot: detail => {
      if (!current()) return
      applySnapshot(detail)
    },
    offline: () => {
      if (!current()) return
      release()
      viewingHistory.value = true
      if (!pollingNotice.value) pollingNotice.value = '实时连接已断开，正在定期查询任务进度。'
    },
    failed: (error, permanent) => {
      if (!current()) return
      if (permanent) {
        const code = failureCode(error)
        historyRequest++
        stopHistoryPolling()
        clearConfirmation()
        snapshot.value = undefined
        result.value = ''
        goal.value = ''
        planSteps.value = []
        executed.value = []
        planAt.value = undefined
        resultAt.value = undefined
        needsReview.value = false
        historyRunning.value = false
        pollingNotice.value = ''
        viewingHistory.value = false
        startedTaskId = ''
        taskId.value = ''
        if (code === 401 || code === 403) clearCachedTaskLists()
        else if (code === 404) recentTasks.value = recentTasks.value.filter(item => item.id !== id)
        errorText.value = '任务不存在或已无权访问。'
        return
      }
      if (pollingNotice.value || confirmInfo.value) return
      pollingNotice.value = (error as Error).message || '任务详情加载失败，正在重试。'
    },
    done: () => {
      if (!current()) return
      release()
      const followed = live || pollingNotice.value || snapshot.value?.task.eventVersion != null
      pollingNotice.value = ''
      historyRunning.value = false
      if (followed) {
        void refreshRecent()
        void refreshStats()
      }
    },
  })
}

const openHistory = (id: string, refresh = false) => {
  if (running.value) return
  if (id !== startedTaskId) startedTaskId = ''
  if (refresh && tracking && id === taskId.value) {
    void tracking.refresh()
    return
  }
  stopHistoryPolling()
  if (taskId.value !== id) {
    pollingNotice.value = ''
    historyRunning.value = false
    needsReview.value = false
    snapshot.value = undefined
    clearConfirmation()
    taskId.value = id
    goal.value = ''
    result.value = ''
    errorText.value = ''
    executed.value = []
    planSteps.value = []
  }
  viewingHistory.value = true
  track(id)
}

let displayedTicket = diagnosisTicketId.value
watch([diagnosisTicketId, linkedTask, () => route.path], ([ticket, id, path], previous) => {
  if (path !== AGENT_CONSOLE) return
  if (ticket !== displayedTicket) {
    displayedTicket = ticket
    snapshot.value = undefined
    ticketVersion++
    historyRequest++
    stopHistoryPolling()
    currentRun?.controller.abort()
    currentRun = undefined
    running.value = false
    confirmSubmitting.value = false
    clearConfirmation()
    viewingHistory.value = false
    pollingNotice.value = ''
    needsReview.value = false
    taskId.value = ''
    goal.value = ''
    result.value = ''
    errorText.value = ''
    planSteps.value = []
    executed.value = []
    planAt.value = undefined
    resultAt.value = undefined
    if (ticket && id && id === previous?.[1]) {
      void rememberTask()
      return
    }
  }
  if (!id && previous?.[1] && taskId.value === previous[1] && !running.value) {
    historyRequest++
    stopHistoryPolling()
    clearConfirmation()
    historyRunning.value = false
    pollingNotice.value = ''
  }
  if (!id) return
  // 返回后再前进时，任务 ID 没变，但订阅已经停掉，需要按当前详情恢复确认框。
  if (id === taskId.value) {
    if (!tracking && !running.value) void openHistory(id)
    return
  }
  if (running.value) {
    if (!currentRun?.id) return
    currentRun.controller.abort()
    currentRun = undefined
    running.value = false
  }
  void openHistory(id)
}, { immediate: true })

const startNew = () => {
  const clearGoal = snapshot.value && needsWriteCheck(snapshot.value)
  if (running.value || confirmSubmitting.value) return
  historyRequest++
  snapshot.value = undefined
  stopHistoryPolling()
  void rememberTask()
  clearConfirmation()
  viewingHistory.value = false
  if (needsReview.value || pollingNotice.value || clearGoal) goal.value = ''
  startedTaskId = ''
  pollingNotice.value = ''
  needsReview.value = false
  taskId.value = ''
  result.value = ''
  errorText.value = ''
  planSteps.value = []
  executed.value = []
}

onMounted(() => {
  refreshRecent()
  refreshStats()
})
onActivated(() => {
  if (!active.value) {
    void refreshRecent()
    active.value = true
    if (viewingHistory.value && linkedTask.value === taskId.value) {
      if (tracking?.settled) void tracking.recheck()
      else void openHistory(taskId.value, true)
    }
  }
})
onDeactivated(() => {
  active.value = false
  // 终态已释放 SSE 和轮询。保留其版本与只读重查入口，供缓存页面返回后使用。
  if (!running.value && !tracking?.settled) stopHistoryPolling()
})
onBeforeUnmount(() => {
  mounted = false
  stopHistoryPolling()
  currentRun?.controller.abort()
  currentRun = undefined
})
</script>

<template>
  <section class="agent-console">
    <div class="console-grid">
      <div class="console-main">
        <a-card class="console-card" :bordered="false">
          <template #title>任务目标</template>
          <div v-if="diagnosisTicketId">
            <a-tag color="blue">工单辅助诊断</a-tag>
            <RouterLink :to="'/ops/ticket/detail/' + encodeURIComponent(diagnosisTicketId)">
              {{ diagnosisTicketId }}
            </RouterLink>
            <p>读取当前工单、关联资产和相关资料。处置备注由你确认后写入。</p>
          </div>
          <a-textarea
            v-else
            v-model:value="goal"
            :rows="3"
            :maxlength="2000"
            placeholder="描述一个运维目标，例如：把 VPN 掉线的工单转派给 Jerry，并附上处理备注"
          />
          <div class="suggestions">
            <button
              v-for="item in suggestions"
              :key="item"
              type="button"
              :disabled="running"
              @click="goal = item"
            >
              {{ item }}
            </button>
          </div>
          <div class="actions">
            <a-button type="primary" :loading="running" :disabled="!canSubmit" @click="run">
              {{ running ? '执行中…' : diagnosisTicketId ? '开始诊断' : '启动任务' }}
            </a-button>
            <a-button v-if="running || pollingNotice || (viewingHistory && historyRunning)" :loading="Boolean(taskId && cancelling === taskId)" danger @click="onCancelTask">停止</a-button>
            <a-button v-if="canConfirm" @click="confirmVisible = true">查看待确认</a-button>
            <a-button v-if="viewingHistory || needsReview || (snapshot && needsWriteCheck(snapshot))" @click="startNew">新建任务</a-button>
          </div>
        </a-card>

        <a-alert v-if="pollingNotice" type="warning" show-icon :message="pollingNotice" class="console-block" />
        <a-alert
          v-if="needsReview"
          type="warning"
          show-icon
          :message="reviewMessage"
          :description="errorText || undefined"
          class="console-block"
        />
        <a-alert v-else-if="errorText" type="error" show-icon :message="errorText" class="console-block" />

        <a-alert v-if="confirmInfo && !canConfirm" type="warning" message="当前账号无权执行此操作。" />
        <a-alert v-else-if="confirmInfo && !canApprovePending" type="warning" message="当前账号无权批准此操作，仍可拒绝。" />
        <TaskRecovery
          v-if="snapshot && canAccess"
          :detail="snapshot"
          :recheck="() => tracking?.recheck()"
          @evidence="evidencePanel?.showEvidence()"
        />
        <a-card v-if="stats" class="console-card" :bordered="false" title="任务统计">
          <div class="stat-cards">
            <div class="stat-card">
              <div class="stat-value">{{ stats.total }}</div>
              <div class="stat-label">总任务数</div>
            </div>
            <div class="stat-card">
              <div class="stat-value">{{ Math.round(stats.successRate * 100) }}%</div>
              <div class="stat-label">成功率</div>
            </div>
            <div class="stat-card">
              <div class="stat-value">{{ confirmRate }}</div>
              <div class="stat-label">写操作确认率</div>
            </div>
            <div v-if="stats.recoveryCount != null" class="stat-card">
              <div class="stat-value">{{ stats.recoveryCount }}</div>
              <div class="stat-label">累计恢复</div>
            </div>
            <div v-if="stats.retryCount != null" class="stat-card">
              <div class="stat-value">{{ stats.retryCount }}</div>
              <div class="stat-label">累计重试</div>
            </div>
            <div v-if="stats.waitingRetry != null" class="stat-card">
              <div class="stat-value">{{ stats.waitingRetry }}</div>
              <div class="stat-label">等待重试</div>
            </div>
          </div>
        </a-card>

        <a-card v-if="planSteps.length" class="console-card" :bordered="false" title="执行计划">
          <a-steps direction="vertical" size="small" :current="-1">
            <a-step v-for="step in planSteps" :key="step.seq" :title="step.title" :description="step.why" />
          </a-steps>
        </a-card>

        <a-card v-if="executed.length" class="console-card" :bordered="false" title="执行过程">
          <TaskTimeline
            :key="taskId"
            :steps="executed"
            :can-replay="!running && !historyRunning && !pollingNotice && !confirmInfo"
            :evidence="evidencePanel?.references"
          />
        </a-card>

        <a-card v-if="result" class="task-report console-card" :bordered="false" title="任务报告">
          <div v-if="totalDuration" class="report-meta">{{ planAt != null && resultAt != null ? '总耗时' : '步骤跨度' }} {{ totalDuration }}</div>
          <Preview editor-id="agent-task-result" :model-value="result" />
        </a-card>
        <TaskEvidencePanel v-if="taskId && canAccess" :key="taskId" ref="evidencePanel" :task-id="taskId" />
      </div>

      <div class="console-side">
        <a-card class="console-card" :bordered="false" title="最近任务">
          <a-empty v-if="!recentTasks.length" description="还没有任务" />
          <a-list v-else :data-source="recentTasks" size="small">
            <template #renderItem="{ item }">
              <a-list-item class="recent-item" @click="!confirmSubmitting && selectHistory(item.id)">
                <div class="recent-goal">{{ item.goal }}</div>
                <a-tag :color="taskStatusColor(recentStatus(item))">{{ taskStatusLabel(recentStatus(item)) }}</a-tag>
              </a-list-item>
            </template>
          </a-list>
        </a-card>
      </div>
    </div>

    <a-modal
      :open="confirmationOpen"
      title="需要人工确认"
      :focus-trigger-after-close="active"
      @cancel="confirmVisible = false"
    >
      <template #footer>
        <a-button :disabled="confirmSubmitting" @click="confirmVisible = false">稍后处理</a-button>
        <a-button danger :disabled="confirmSubmitting" @click="onConfirm(false)">拒绝</a-button>
        <a-button type="primary" :disabled="!canApprovePending" :loading="confirmSubmitting" @click="onConfirm(true)">确认执行</a-button>
      </template>
      <p v-if="confirmInfo">智能体请求执行：<strong>{{ confirmInfo.title }}</strong>（{{ confirmInfo.tool }}）</p>
      <pre v-if="confirmInfo" class="preview-json">{{ JSON.stringify(confirmInfo.preview, null, 2) }}</pre>
      <p class="confirm-note">确认后才会真正执行；拒绝后智能体会调整后续动作。</p>
    </a-modal>
  </section>
</template>
<style scoped>
.agent-console{display:grid;gap:14px;height:100%;min-height:0;overflow:auto;padding:16px clamp(14px,3vw,40px);background:var(--nova-surface)}
.console-grid{display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:14px;align-items:start}
@media(max-width:1100px){.console-grid{grid-template-columns:minmax(0,1fr)}}
.console-card{border:1px solid var(--nova-border);border-radius:var(--nova-radius-lg);box-shadow:var(--nova-shadow-sm)}
.console-block{border-radius:10px}
.console-main,.console-side{display:grid;gap:14px;min-width:0}
.suggestions{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
.suggestions button{padding:6px 12px;border:1px solid var(--nova-border);border-radius:999px;background:var(--nova-surface-elevated);color:var(--nova-text);font-size:12px;cursor:pointer;transition:border-color .2s}
.suggestions button:hover:not(:disabled){border-color:var(--nova-primary)}
.suggestions button:disabled{opacity:.5;cursor:not-allowed}
.actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:12px}
.stat-cards{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
.stat-card{padding:10px 14px;border:1px solid var(--nova-border);border-radius:10px;background:var(--nova-surface)}
.stat-value{font-size:20px;font-weight:600;color:var(--nova-text)}
.stat-label{margin-top:2px;font-size:12px;color:var(--nova-text-secondary)}
.report-meta{margin-bottom:8px;font-size:12px;color:var(--nova-text-secondary)}
.preview-json{max-height:260px;overflow:auto;border-radius:8px;background:var(--nova-surface);padding:10px;font:12px/1.6 ui-monospace,SFMono-Regular,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
.confirm-note{margin:10px 0 0;color:var(--nova-text-secondary);font-size:12px}
.recent-item{cursor:pointer;gap:8px}
.recent-item:hover{background:var(--nova-surface-elevated)}
.recent-goal{display:-webkit-box;overflow:hidden;-webkit-line-clamp:2;-webkit-box-orient:vertical;font-size:13px;word-break:break-all}
</style>
