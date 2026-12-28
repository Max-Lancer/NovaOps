<script setup lang="ts">
import { computed, onDeactivated, ref, watch } from 'vue'
import type { AgentTaskEvidenceDto } from '@/api/agentTask'
import { formatDuration, observationSummary } from '@/utils/taskStep'
import { CaretRightOutlined, PauseOutlined, LeftOutlined, RightOutlined } from '@ant-design/icons-vue'

export interface TaskStepView {
  id?: string
  seq: number
  tool: string
  title: string
  status: string
  observation: string
  at?: number
  revision?: number | null
}

type EvidenceRef = Pick<AgentTaskEvidenceDto, 'id' | 'seq' | 'toolName' | 'confirmed'>
const props = defineProps<{
  steps: TaskStepView[]
  canReplay: boolean
  evidence?: EvidenceRef[]
}>()

const labels: Record<string, string> = {
  DONE: '已完成', FAILED: '失败', PENDING: '待执行', RUNNING: '执行中',
  SKIPPED: '已跳过', CANCELLED: '已取消', AWAITING_CONFIRM: '等待确认', NEEDS_REVIEW: '待核对',
}
const statusColor = (status: string) =>
  status === 'DONE' ? 'green' : status === 'FAILED' ? 'red' : 'gray'

const rows = computed(() => props.steps.map((step, index) => {
  const previous = props.steps[index - 1]?.at
  const at = step.at
  const gap = previous != null && at != null && at >= previous && Number.isFinite(at - previous)
    ? formatDuration(at - previous) : ''
  return {
    ...step, gap,
    key: step.id || [step.revision, step.seq, step.tool].join(':'),
    name: step.title === 'summary' ? '生成任务报告' : step.title || step.tool || '执行步骤',
  }
}))

// 回放只改变本地选中位置，不复用执行、重跑或确认逻辑。
const failures = computed(() => rows.value.flatMap((row, index) => row.status === 'FAILED' ? [index] : []))
function locateFailure() {
  const index = failures.value.find(i => i > position.value) ?? failures.value[0]
  if (index == null) return
  replaying.value = false
  seek(index)
}
const selected = ref<string>()
const replaying = ref(false)
const playing = ref(false)
const position = computed(() => rows.value.findIndex(row => row.key === selected.value))
const current = computed(() => rows.value[position.value])
const last = computed(() => rows.value.length - 1)
const available = computed(() => props.canReplay && last.value >= 1 &&
  !rows.value.some(row => ['PENDING', 'RUNNING', 'AWAITING_CONFIRM'].includes(row.status)))
const linked = computed(() => props.evidence?.filter(item =>
  current.value?.tool && item.seq === current.value.seq && item.toolName === current.value.tool))

function closeDetail() {
  playing.value = replaying.value = false
  selected.value = undefined
}
function seek(index: number) {
  playing.value = false
  selected.value = rows.value[index]?.key
}
function togglePlay() {
  if (!playing.value && (!replaying.value || position.value < 0 || position.value === last.value)) seek(0)
  replaying.value = true
  playing.value = !playing.value
}
watch(playing, (active, _, onCleanup) => {
  if (!active) return
  const timer = setInterval(() => {
    const next = rows.value[position.value + 1]
    if (next) selected.value = next.key
    if (!next || position.value === last.value) playing.value = false
  }, 1800)
  onCleanup(() => clearInterval(timer))
})
watch([available, position], ([ready, index]) => {
  if ((replaying.value && !ready) || index < 0) closeDetail()
})
onDeactivated(closeDetail)
</script>

<template>
  <section aria-label="执行步骤">
    <div class="controls">
      <span class="count" aria-live="polite">
        {{ replaying ? '只读回放' : '执行记录' }} · {{ current ? (position + 1) + ' / ' + rows.length : rows.length + ' 步' }}
      </span>
      <button v-if="failures.length" type="button" class="locate" @click="locateFailure">
        {{ failures.length > 1 && current?.status === 'FAILED' ? '下一处失败' : '定位失败步骤' }}
      </button>
      <div v-if="available" class="actions">
        <button v-if="replaying" type="button" aria-label="上一步" :disabled="position <= 0" @click="seek(position - 1)">
          <LeftOutlined />
        </button>
        <button class="play" type="button" @click="togglePlay">
          <PauseOutlined v-if="playing" /><CaretRightOutlined v-else />
          {{ playing ? '暂停' : !replaying ? '回放步骤' : position === last ? '重新播放' : '继续播放' }}
        </button>
        <button v-if="replaying" type="button" aria-label="下一步" :disabled="position >= last" @click="seek(position + 1)">
          <RightOutlined />
        </button>
        <button v-if="replaying" type="button" @click="closeDetail">退出回放</button>
      </div>
    </div>
    <div v-if="current" class="detail">
      <div class="heading">
        <strong>第 {{ current.seq }} 步 · {{ current.name }}</strong>
        <button v-if="!replaying" type="button" @click="closeDetail">收起</button>
      </div>
      <div class="meta">
        <code v-if="current.tool && current.tool !== current.name">{{ current.tool }}</code>
        <span>{{ labels[current.status] || current.status }}</span>
        <span v-if="current.gap">距上一步 {{ current.gap }}</span>
        <span v-if="current.revision != null && current.revision > 0">第 {{ current.revision }} 次重规划</span>
      </div>
      <p>{{ current.title === 'summary' && current.status === 'DONE' ? '报告内容见下方任务报告。' : observationSummary(current.observation, current.status) }}</p>
      <template v-if="current.tool && current.status === 'DONE'">
        <div v-for="item in linked" :key="item.id" class="evidence">
          证据 ID · {{ item.id }} <span v-if="item.confirmed">已人工确认</span>
        </div>
        <span v-if="!linked" class="hint">在下方加载完整证据后，可在此核对证据 ID。</span>
        <span v-else-if="!linked.length" class="hint">已加载的证据中没有匹配记录。</span>
      </template>
    </div>
    <a-timeline>
      <a-timeline-item v-for="(step, index) in rows" :key="step.key" :color="statusColor(step.status)">
        <button type="button" class="step" :aria-pressed="selected === step.key" @click="seek(index)">
          <span class="number">{{ String(step.seq).padStart(2, '0') }}</span>
          <strong>{{ step.name }}</strong>
          <span v-if="step.gap" class="gap">距上一步 {{ step.gap }}</span>
          <span :class="['status', statusColor(step.status)]">{{ labels[step.status] || step.status }}</span>
        </button>
      </a-timeline-item>
    </a-timeline>
  </section>
</template>

<style scoped>
.controls, .heading, .actions, button, .meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap }
.controls, .heading { justify-content: space-between }
.controls { margin-bottom: 18px; min-height: 32px }
.count, .number, .gap, .meta, .hint { color: var(--nova-text-secondary); font-size: 13px }
.count, .number, .gap { font-variant-numeric: tabular-nums }
button {
  font: inherit; font-size: 13px; color: var(--nova-text); background: transparent;
  min-height: 32px; padding: 4px 9px; border: 1px solid var(--nova-border);
  border-radius: 6px; cursor: pointer; justify-content: center;
}
button:disabled { opacity: .4; cursor: default }
button:focus-visible { outline: 2px solid var(--nova-primary); outline-offset: 2px }
.play, button:enabled:hover, .step[aria-pressed="true"] {
  color: var(--nova-primary); background: color-mix(in srgb, var(--nova-primary) 8%, transparent);
  border-color: color-mix(in srgb, var(--nova-primary) 32%, transparent);
}
.detail { margin-bottom: 22px; background: var(--nova-bg); border-radius: 8px; padding: 14px; overflow-wrap: anywhere }
.meta, p { margin: 6px 0 }
.evidence { font-size: 13px; font-variant-numeric: tabular-nums }
.step { width: 100%; text-align: left; justify-content: flex-start; border-color: transparent; margin-top: -4px }
.step strong { flex: 1 1 120px; overflow-wrap: anywhere; font-size: 14px }
.status { font-size: 12px; color: var(--nova-text-secondary) }
.green { color: #17805a }
.red { color: #c33434 }
[data-theme='dark'] .green { color: #76d9ae }
[data-theme='dark'] .red { color: #ff9898 }
:deep(.ant-timeline-item-last) { padding-bottom: 0 }
:deep(.ant-timeline-item-last .ant-timeline-item-content) { min-height: 0 }
@media (max-width: 480px) {
  .actions { gap: 4px }
  .gap { order: 1; flex-basis: 100%; padding-left: 24px }
}
</style>
