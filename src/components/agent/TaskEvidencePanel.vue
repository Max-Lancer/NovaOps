<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useAuthStore } from '@/store/auth'
import { message } from 'ant-design-vue'
import { getTaskEvidenceApi } from '@/api/agentTask'
import type { AgentTaskEvidenceDto } from '@/api/agentTask'

const props = defineProps<{ taskId: string }>()
const auth = useAuthStore()
const anchor = ref<HTMLElement>()
const records = ref<AgentTaskEvidenceDto[]>([])
const loaded = ref(false)
const loading = ref(false)

watch(() => props.taskId, () => {
  records.value = []
  loaded.value = false
})

// 只向步骤时间线提供关联字段，完整记录由本面板按需展示。
const references = computed(() => loaded.value
  ? records.value.map(({ id, seq, toolName, confirmed }) => ({ id, seq, toolName, confirmed }))
  : undefined)
function showEvidence() {
  anchor.value?.scrollIntoView?.({ block: 'center' })
  anchor.value?.focus({ preventScroll: true })
  if (!loaded.value) void load()
}
defineExpose({ references, showEvidence })

const load = async () => {
  if (!props.taskId || loading.value || !auth.permissions.includes('agent:task')) return
  const requestedTaskId = props.taskId
  loading.value = true
  try {
    const result = await getTaskEvidenceApi(requestedTaskId)
    if (props.taskId === requestedTaskId) {
      records.value = result.filter(item => item.taskId === requestedTaskId)
      loaded.value = true
    }
  } catch (caught) {
    if (props.taskId !== requestedTaskId) return
    records.value = []
    loaded.value = false
    message.error((caught as Error).message || '完整证据加载失败')
  } finally {
    loading.value = false
  }
}

const evidenceCards = computed(() => records.value.map((item) => {
  let data: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(item.observationJson)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed as Record<string, unknown>
  } catch { /* Earlier records may contain plain text. */ }
  const id = typeof data.id === 'string' ? data.id : ''
  const link = id && item.toolName === 'ticket.detail' && auth.permissions.includes('ticket:view') ? '/ops/ticket/detail/' + encodeURIComponent(id)
    : id && item.toolName === 'asset.detail' && auth.permissions.includes('asset:view') ? '/ops/asset/detail/' + encodeURIComponent(id) : ''
  const name = typeof data.title === 'string' ? data.title : typeof data.name === 'string' ? data.name : id
  const chunks = item.toolName === 'kb.search' && Array.isArray(data.chunks)
    ? data.chunks.flatMap((chunk: unknown) => {
      if (!chunk || typeof chunk !== 'object') return []
      const value = chunk as Record<string, unknown>
      return typeof value.documentName === 'string' && typeof value.content === 'string'
        ? [{ title: value.documentName, content: value.content }] : []
    })
    : []
  return { ...item, link, name, chunks }
}))

const tickets = computed(() => [...new Map(evidenceCards.value
  .filter(item => item.link && item.toolName === 'ticket.detail').map(item => [item.link, item])).values()])

const pretty = (value: string) => {
  try { return JSON.stringify(JSON.parse(value), null, 2) }
  catch { return value }
}
</script>

<template>
  <a-card v-if="taskId" :bordered="false" title="完整工具证据">
    <div ref="anchor" class="evidence-actions" tabindex="-1">
      <a-button :loading="loading" @click="load">{{ loaded ? '刷新证据' : '加载完整证据' }}</a-button>
      <RouterLink v-for="ticket in tickets" :key="ticket.link" :to="ticket.link">
        打开关联工单 · {{ ticket.name }}
      </RouterLink>
    </div>
    <a-empty v-if="loaded && !records.length" description="暂无工具证据" />
    <a-collapse v-if="records.length" ghost class="evidence-list">
      <a-collapse-panel v-for="item in evidenceCards" :key="item.id" :header="`${item.toolName} · 第 ${item.seq} 步`">
        <div class="evidence-id">证据 ID：{{ item.id }}</div>
        <RouterLink v-if="item.link" :to="item.link">{{ item.name }}</RouterLink>
        <details v-for="(chunk, index) in item.chunks" :key="index">
          <summary>{{ chunk.title }}</summary>
          <pre>{{ chunk.content }}</pre>
        </details>
        <details v-if="item.link || item.chunks.length">
          <summary>工具返回明细</summary>
          <pre>{{ pretty(item.observationJson) }}</pre>
        </details>
        <pre v-else>{{ pretty(item.observationJson) }}</pre>
      </a-collapse-panel>
    </a-collapse>
  </a-card>
</template>

<style scoped>
.evidence-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; overflow-wrap: anywhere }
.evidence-list { margin-top: 10px }
.evidence-id { font-size: 12px; color: var(--nova-text-secondary); overflow-wrap: anywhere }
pre { max-height: 440px; overflow: auto; padding: 10px; border-radius: 6px; background: var(--nova-surface); white-space: pre-wrap; overflow-wrap: anywhere }
</style>
