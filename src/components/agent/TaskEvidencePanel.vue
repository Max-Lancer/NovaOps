<script setup lang="ts">
import { ref, watch } from 'vue'
import { message } from 'ant-design-vue'
import { getTaskEvidenceApi } from '@/api/agentTask'
import type { AgentTaskEvidenceDto } from '@/api/agentTask'

const props = defineProps<{ taskId: string }>()
const records = ref<AgentTaskEvidenceDto[]>([])
const loaded = ref(false)
const loading = ref(false)

watch(() => props.taskId, () => {
  records.value = []
  loaded.value = false
})

const load = async () => {
  if (!props.taskId || loading.value) return
  const requestedTaskId = props.taskId
  loading.value = true
  try {
    const result = await getTaskEvidenceApi(requestedTaskId)
    if (props.taskId === requestedTaskId) {
      records.value = result
      loaded.value = true
    }
  } catch (caught) {
    message.error((caught as Error).message || '完整证据加载失败')
  } finally {
    loading.value = false
  }
}

const pretty = (value: string) => {
  try { return JSON.stringify(JSON.parse(value), null, 2) }
  catch { return value }
}
</script>

<template>
  <a-card v-if="taskId" :bordered="false" title="完整工具证据">
    <a-button :loading="loading" @click="load">{{ loaded ? '刷新证据' : '加载完整证据' }}</a-button>
    <a-empty v-if="loaded && !records.length" description="暂无工具证据" />
    <a-collapse v-if="records.length" ghost class="evidence-list">
      <a-collapse-panel v-for="item in records" :key="item.id" :header="`${item.toolName} · 第 ${item.seq} 步`">
        <div class="evidence-id">证据 ID：{{ item.id }}</div>
        <pre>{{ pretty(item.observationJson) }}</pre>
      </a-collapse-panel>
    </a-collapse>
  </a-card>
</template>

<style scoped>
.evidence-list { margin-top: 10px }
.evidence-id { font-size: 12px; color: var(--nova-text-secondary); overflow-wrap: anywhere }
pre { max-height: 440px; overflow: auto; padding: 10px; border-radius: 6px; background: var(--nova-surface); white-space: pre-wrap; overflow-wrap: anywhere }
</style>
