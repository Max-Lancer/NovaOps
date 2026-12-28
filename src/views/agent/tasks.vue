<script setup lang="ts">
import { computed, defineAsyncComponent, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref } from 'vue'
import { message } from 'ant-design-vue'
import {
  createTaskApi,
  getTaskApi,
  getTaskAuditsApi,
  listTasksApi,
} from '@/api/agentTask'
import type { AgentTaskAuditDto, AgentTaskDto, AgentTaskDetail } from '@/api/agentTask'
import type { TaskStepView } from '@/components/agent/TaskTimeline.vue'
import { getAuthSessionVersion } from '@/utils/request/token'
import { useAuthStore } from '@/store/auth'
import { observeTask } from './taskSync'
import TaskRecovery from '@/components/agent/TaskRecovery.vue'
import TaskTimeline from '@/components/agent/TaskTimeline.vue'
import TaskEvidencePanel from '@/components/agent/TaskEvidencePanel.vue'
import { stepSpanText } from '@/utils/taskStep'
import { canDecide, executionSteps, needsWriteCheck, pendingDecision, reviewMessage, taskDetailError, taskDetailStatus, taskPhase, taskReport, taskStatusColor, taskStatusLabel } from './taskStatus'

const auth = useAuthStore()
const canAccess = computed(() => auth.permissions.includes('agent:task'))
const evidencePanel = ref<InstanceType<typeof TaskEvidencePanel> | null>(null)
const Preview = defineAsyncComponent(() => import('@/components/markdown/MdPreviewAsync.vue'))

const STATUS_FILTERS = ['ALL', 'RUNNING', 'QUEUED', 'WAITING_RETRY', 'RECOVERING', 'AWAITING_CONFIRM', 'NEEDS_REVIEW', 'DONE', 'FAILED', 'CANCELLED'] as const

const tasks = ref<AgentTaskDto[]>([])
const statusFilter = ref<string>('ALL')
const selectedId = ref('')
const detailTask = ref<AgentTaskDto | null>(null)
const executed = ref<TaskStepView[]>([])
const audits = ref<AgentTaskAuditDto[]>([])
const result = ref('')
const errorText = ref('')
const rerunning = ref(false)
const planAt = ref<number | undefined>()
const resultAt = ref<number | undefined>()

const snapshot = ref<AgentTaskDetail>()
const pending = computed(() => snapshot.value && pendingDecision(snapshot.value))
let tracking: ReturnType<typeof observeTask> | undefined
let selection = 0
let listRequest = 0
let listTimer: ReturnType<typeof setTimeout> | undefined
let paused = false

//任务总耗时：实时流用 plan→result 事件差；历史回放退化为首尾步骤差
const totalDuration = computed(() =>
  stepSpanText(executed.value.map((step) => step.at), planAt.value, resultAt.value),
)

const filteredTasks = computed(() =>
  statusFilter.value === 'ALL'
    ? tasks.value
    : tasks.value.filter((task) => task.status === statusFilter.value || taskPhase(task) === statusFilter.value),
)

const formatTime = (value: string | null) =>
  value ? value.replace('T', ' ').slice(0, 19) : '—'

const ACTIVE_LIST_STATUSES = ['CREATED', 'RUNNING', 'AWAITING_CONFIRM']
const listHasActiveTask = () => tasks.value.some(item => ACTIVE_LIST_STATUSES.includes(item.status))
// 已有计时器时不重置，避免每次详情返回都把 10 秒轮询往后推。
const scheduleListRefresh = () => {
  if (paused) return
  if (!listHasActiveTask()) {
    clearTimeout(listTimer)
    listTimer = undefined
    return
  }
  if (!listTimer) listTimer = setTimeout(loadTasks, 10000)
}
const mergeListItem = (item: AgentTaskDto) => {
  const selected = detailTask.value?.id === item.id && selectedId.value === item.id
  const current = selected ? detailTask.value : tasks.value.find(existing => existing.id === item.id)
  if (!current) return item
  const currentVersion = current.eventVersion ?? 0
  const nextVersion = item.eventVersion ?? 0
  if (nextVersion > currentVersion) return item
  if (nextVersion < currentVersion) return current
  // 同版本时，未选中行仍要接过数据库时间算出的新阶段；选中详情不回退。
  return selected ? current : item
}
const loadTasks = async () => {
  clearTimeout(listTimer)
  listTimer = undefined
  const request = ++listRequest
  try {
    const items = await listTasksApi()
    if (request !== listRequest) return
    const listed = new Set(items.map(item => item.id))
    tasks.value = items.map(mergeListItem)
    if (detailTask.value && !listed.has(detailTask.value.id)) tasks.value.unshift(detailTask.value)
  } catch { /* 列表失败不打断主流程 */ }
  if (request === listRequest) scheduleListRefresh()
}

const track = (id: string, live = false) => {
  const request = ++selection
  tracking?.stop()
  selectedId.value = id
  let auditVersion = -1
  tracking = observeTask(id, {
    legacy: live ? onStreamEvent : undefined,
    snapshot: detail => {
      if (request !== selection) return
      if (snapshot.value?.task.id === id && (snapshot.value.task.eventVersion ?? 0) > (detail.task.eventVersion ?? 0)) return
      snapshot.value = detail
      const status = taskDetailStatus(detail)
      const task = { ...detail.task, status }
      detailTask.value = task
      const index = tasks.value.findIndex(item => item.id === id)
      if (index >= 0) tasks.value.splice(index, 1, task)
      else tasks.value.unshift(task)
      result.value = taskReport(detail)
      errorText.value = taskDetailError(detail)
      executed.value = executionSteps(detail)
      const version = task.eventVersion ?? detail.steps.length
      if (version !== auditVersion) {
        auditVersion = version
        void getTaskAuditsApi(id).then(rows => {
          if (request === selection && auditVersion === version) audits.value = rows
        }).catch(() => { if (request === selection && auditVersion === version) auditVersion = -1 })
      }
      if (status === 'AWAITING_CONFIRM') rerunning.value = false
      scheduleListRefresh()
    },
    offline: () => { rerunning.value = false },
    failed: (_error, permanent) => {
      if (permanent) {
        selection++
        listRequest++
        tracking = undefined
        snapshot.value = undefined
        result.value = ''
        executed.value = []
        audits.value = []
        detailTask.value = null
        selectedId.value = ''
        tasks.value = tasks.value.filter(task => task.id !== id)
        scheduleListRefresh()
        message.warning('任务不存在或已无权访问。')
      } else if (!snapshot.value?.pendingConfirmationError) {
        errorText.value = '任务详情加载失败，正在重试。'
      }
    },
    done: () => {
      rerunning.value = false
      if (live) void loadTasks()
    },
  })
}

const selectTask = (id: string) => {
  if (selectedId.value === id && tracking) return
  rerunning.value = false
  snapshot.value = undefined
  detailTask.value = tasks.value.find(item => item.id === id) || null
  planAt.value = resultAt.value = undefined
  result.value = errorText.value = ''
  executed.value = []
  audits.value = []
  track(id)
}

const onStreamEvent = (event: string, data: Record<string, unknown>) => {
  const at = typeof data.at === 'number' ? data.at : undefined
  if (event === 'plan') {
    planAt.value = at
    const steps = Array.isArray(data.steps) ? data.steps as Array<Record<string, unknown>> : []
    executed.value = steps.map((step, index) => ({
      seq: Number(step.seq || index + 1),
      tool: String(step.tool || ''),
      title: String(step.title || step.tool || ''),
      status: 'PENDING',
      observation: '',
    }))
  }
  if (event === 'step') {
    const step: TaskStepView = {
      revision: typeof data.revision === 'number' ? data.revision : undefined,
      seq: Number(data.seq || 0),
      tool: String(data.tool || ''),
      title: String(data.title || data.tool || ''),
      status: String(data.status || ''),
      observation: String(data.observation || ''),
      at,
    }
    const index = executed.value.findIndex((item) => item.seq === step.seq)
    if (index >= 0) {
      executed.value.splice(index, 1, step)
    } else {
      executed.value.push(step)
    }
  }
  if (event === 'result') {
    result.value = String(data.summary || '')
    resultAt.value = at
  }
  if (event === 'error') {
    if (data.status === 'NEEDS_REVIEW' && detailTask.value) {
      detailTask.value.status = 'NEEDS_REVIEW'
      errorText.value = String(data.message || '')
    } else {
      errorText.value = String(data.message || '任务失败')
    }
  }
  if (event === 'confirm_required') {
    // 重跑如果撞上写操作确认：工作台才有确认上下文，这里提示后停止流
    message.warning('重跑的任务包含写操作，请在工作台确认后继续')
    rerunning.value = false
  }
}

const canRerun = (task: AgentTaskDto) => canAccess.value && task.status === 'FAILED'
  && !(snapshot.value?.task.id === task.id && needsWriteCheck(snapshot.value))

const rerun = async (task: AgentTaskDto) => {
  if (rerunning.value || !canRerun(task)) return
  const session = getAuthSessionVersion()
  rerunning.value = true
  const previousId = selectedId.value
  tracking?.stop()
  tracking = undefined
  const request = ++selection
  const stillSelected = () => {
    if (request !== selection) return false
    if (session === getAuthSessionVersion() && canAccess.value) return true
    rerunning.value = false
    return false
  }
  try {
    const detail = await getTaskApi(task.id)
    if (!stillSelected()) return
    if (detail.task.id !== task.id || (detail.task.eventVersion ?? 0) < (task.eventVersion ?? 0)
      || taskDetailStatus(detail) !== 'FAILED' || needsWriteCheck(detail)) {
      rerunning.value = false
      message.warning('请先核对最新任务详情和工单记录。')
      selectTask(task.id)
      return
    }
    const { taskId: id } = await createTaskApi(detail.task.goal)
    if (!stillSelected()) return
    snapshot.value = undefined
    planAt.value = resultAt.value = undefined
    result.value = ''
    errorText.value = ''
    executed.value = []
    audits.value = []
    detailTask.value = { id, goal: task.goal, status: 'RUNNING', createdAt: '', updatedAt: '' }
    track(id, true)
  } catch (caught) {
    if (!stillSelected()) return
    rerunning.value = false
    if (selectedId.value === previousId && previousId) track(previousId)
    if ((caught as Error).name !== 'AbortError') {
      errorText.value = (caught as Error).message || '任务执行失败'
      message.error(errorText.value)
    }
  }
}

onMounted(loadTasks)
const pause = () => {
  paused = true
  selection++
  listRequest++
  clearTimeout(listTimer)
  tracking?.stop()
  tracking = undefined
  rerunning.value = false
}
onActivated(() => {
  if (!paused) return
  paused = false
  void loadTasks()
  if (selectedId.value) track(selectedId.value)
})
onDeactivated(pause)
onBeforeUnmount(pause)
</script>

<template>
  <section class="agent-tasks">
    <div class="tasks-grid">
      <div class="tasks-side">
        <a-card class="tasks-card" :bordered="false" title="任务列表">
          <div class="filter-chips">
            <button
              v-for="item in STATUS_FILTERS"
              :key="item"
              type="button"
              :class="{ active: statusFilter === item }"
              @click="statusFilter = item"
            >
              {{ item === 'ALL' ? '全部' : taskStatusLabel(item) }}
            </button>
          </div>
          <a-empty v-if="!filteredTasks.length" description="没有符合条件的任务" />
          <a-list v-else :data-source="filteredTasks" size="small">
            <template #renderItem="{ item }">
              <a-list-item
                class="task-item"
                :class="{ selected: item.id === selectedId }"
                @click="selectTask(item.id)"
              >
                <div class="task-goal">{{ item.goal }}</div>
                <div class="task-meta">
                  <a-tag :color="taskStatusColor(taskPhase(item))">{{ taskStatusLabel(taskPhase(item)) }}</a-tag>
                  <span class="task-time">{{ formatTime(item.createdAt) }}</span>
                </div>
                <div v-if="canRerun(item)" class="task-rerun">
                  <a-button size="small" :loading="rerunning" @click.stop="rerun(item)">重跑任务</a-button>
                </div>
              </a-list-item>
            </template>
          </a-list>
        </a-card>
      </div>

      <div class="tasks-main">
        <a-empty v-if="!detailTask" description="从左侧选择一个任务查看详情" />
        <template v-else>
          <TaskRecovery
            v-if="snapshot && canAccess"
            :detail="snapshot"
            :recheck="() => tracking?.recheck()"
            @evidence="evidencePanel?.showEvidence()"
          />
          <a
            v-if="pending && canDecide(pending.tool, auth.permissions)"
            class="confirm-link"
            :href="'/agent/console?taskId=' + encodeURIComponent(detailTask.id)"
          >前往工作台确认</a>
          <a-alert
            v-if="detailTask.status === 'NEEDS_REVIEW'"
            type="warning"
            show-icon
            :message="reviewMessage"
            :description="errorText || undefined"
            class="tasks-block"
          />
          <a-alert v-else-if="errorText" type="error" show-icon :message="errorText" class="tasks-block" />
          <a-card v-if="executed.length" class="tasks-card" :bordered="false" title="执行过程">
            <TaskTimeline
              :key="selectedId"
              :steps="executed"
              :can-replay="!rerunning && ['DONE', 'CANCELLED', 'FAILED', 'NEEDS_REVIEW'].includes(detailTask.status)"
              :evidence="evidencePanel?.references"
            />
          </a-card>
          <a-card v-if="result" class="task-report tasks-card" :bordered="false" title="任务报告">
            <div v-if="totalDuration" class="report-meta">{{ planAt != null && resultAt != null ? '总耗时' : '步骤跨度' }} {{ totalDuration }}</div>
            <Preview editor-id="agent-tasks-result" :model-value="result" />
          </a-card>
          <TaskEvidencePanel v-if="canAccess" ref="evidencePanel" :key="selectedId" :task-id="selectedId" />
          <a-card v-if="audits.length" class="tasks-card" :bordered="false" title="审计明细">
            <a-collapse ghost>
              <a-collapse-panel v-for="audit in audits" :key="audit.id" :header="audit.toolName || '未知工具'">
                <div class="audit-tags">
                  <a-tag v-if="audit.writeOperation" color="orange">写操作</a-tag>
                  <a-tag v-if="audit.confirmed === true" color="green">已确认</a-tag>
                  <a-tag v-if="audit.allowed === false" color="red">已拦截</a-tag>
                  <a-tag v-else-if="audit.allowed" color="blue">放行</a-tag>
                  <span class="audit-time">{{ formatTime(audit.createdAt) }}</span>
                </div>
                <pre v-if="audit.argsDigest" class="audit-json">args: {{ audit.argsDigest }}</pre>
                <pre v-if="audit.resultDigest" class="audit-json">result: {{ audit.resultDigest }}</pre>
              </a-collapse-panel>
            </a-collapse>
          </a-card>
        </template>
      </div>
    </div>
  </section>
</template>

<style scoped>
.agent-tasks{height:100%;min-height:0;overflow:auto;padding:16px clamp(14px,3vw,40px);background:var(--nova-surface)}
.tasks-grid{display:grid;grid-template-columns:340px minmax(0,1fr);gap:14px;align-items:start}
@media(max-width:1100px){.tasks-grid{grid-template-columns:minmax(0,1fr)}}
.tasks-card{border:1px solid var(--nova-border);border-radius:var(--nova-radius-lg);box-shadow:var(--nova-shadow-sm)}
.tasks-block{border-radius:10px}
.tasks-side,.tasks-main{display:grid;gap:14px;min-width:0}
.report-meta{margin-bottom:8px;font-size:12px;color:var(--nova-text-secondary)}
.filter-chips{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px}
.filter-chips button{padding:4px 10px;border:1px solid var(--nova-border);border-radius:999px;background:var(--nova-surface-elevated);color:var(--nova-text);font-size:12px;cursor:pointer}
.filter-chips button.active{border-color:var(--nova-primary);color:var(--nova-primary)}
.task-item{cursor:pointer;gap:8px;flex-direction:column;align-items:stretch}
.task-item:hover,.task-item.selected{background:var(--nova-surface-elevated)}
.task-goal{font-size:13px;word-break:break-all;display:-webkit-box;overflow:hidden;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.task-meta{display:flex;align-items:center;gap:8px}
.task-time{font-size:12px;color:var(--nova-text-secondary)}
.audit-tags{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.audit-time{font-size:12px;color:var(--nova-text-secondary)}
.audit-json{margin:6px 0 0;padding:8px;border-radius:8px;background:var(--nova-surface);color:var(--nova-text-secondary);font:12px/1.6 ui-monospace,SFMono-Regular,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
</style>
