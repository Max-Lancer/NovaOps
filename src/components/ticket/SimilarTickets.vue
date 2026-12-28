<script setup lang="ts">
import { onBeforeUnmount, onDeactivated, ref } from 'vue'
import { getSimilarTicketsApi } from '@/api/ticket'
import type { SimilarTicket } from '@/types/ticket'

const props = defineProps<{ ticketId: string }>()
const results = ref<SimilarTicket[]>()
const loading = ref(false)
const error = ref('')
let request: AbortController | undefined

function clear() {
  request?.abort()
  request = undefined
  results.value = undefined
  error.value = ''
  loading.value = false
}

async function search() {
  if (loading.value) return
  clear()
  loading.value = true
  const current = new AbortController()
  request = current
  try {
    const data = await getSimilarTicketsApi(props.ticketId, current.signal)
    if (!current.signal.aborted) results.value = data
  } catch (reason) {
    if (current.signal.aborted) return
    error.value = (reason as { code?: number })?.code === 403
      ? '当前账号无权查看相似工单。' : '暂时无法查询，请稍后重试。'
  } finally {
    if (request === current) loading.value = false
  }
}
onBeforeUnmount(clear)
onDeactivated(clear)
</script>

<template>
  <section class="similar" aria-label="相似工单">
    <a-space wrap>
      <a-button size="small" :loading="loading" @click="search">
        {{ results ? '重新查找' : '查找相似工单' }}
      </a-button>
      <a-typography-text type="secondary">按标题关键词匹配已审核且可检索的复盘</a-typography-text>
      <a-button v-if="results" type="link" size="small" @click="clear">收起</a-button>
    </a-space>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-else-if="results && !results.length" role="status">暂无匹配的复盘。</p>
    <details v-for="item in results" :key="item.ticketId">
      <summary>{{ item.ticketId }} · {{ item.summary }}</summary>
      <a-typography-text type="secondary">匹配词 {{ item.matchedKeywords.join('、') }}</a-typography-text>
      <p>{{ item.resolution }}</p>
    </details>
  </section>
</template>

<style scoped>
.similar { margin-top: 16px; overflow-wrap: anywhere; }
.similar details, .similar p { margin: 10px 0 0; }
.similar p { white-space: pre-wrap; }
.similar summary { cursor: pointer; font-weight: 500; }
</style>
