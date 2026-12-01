<script setup lang="ts">
import { computed, onActivated, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { getReportedTicketApi, getReportedTicketsApi } from '@/api/ticket'
import type { ReportedTicketDto, TicketStatus } from '@/types/ticket'

defineOptions({ name: 'ReportedTickets' })

const route = useRoute()
const router = useRouter()
const items = ref<ReportedTicketDto[]>([])
const report = ref<ReportedTicketDto>()
const total = ref(0)
const loading = ref(false)
const error = ref('')
let request = 0

const statuses: Record<TicketStatus, string> = {
  pending: '待处理', claiming: '接单待审', processing: '处理中', review: '待复核', done: '已完成',
}
const reportId = computed(() => typeof route.query.id === 'string' ? route.query.id : '')
const page = computed(() => {
  const number = Number(route.query.page)
  return Number.isSafeInteger(number) && number > 0 ? number : 1
})
const formatTime = (iso: string) => new Date(iso).toLocaleString('zh-CN', { hour12: false })

const load = async () => {
  if (route.name !== 'ReportedTickets') return
  const current = ++request
  const id = reportId.value
  loading.value = true
  error.value = ''
  report.value = undefined
  try {
    if (id) {
      const detail = await getReportedTicketApi(id)
      if (current === request && route.name === 'ReportedTickets') report.value = detail
    } else {
      const result = await getReportedTicketsApi(page.value)
      if (current === request && route.name === 'ReportedTickets') {
        items.value = result.list
        total.value = result.total
      }
    }
  } catch (reason) {
    if (current === request) error.value = (reason as Error).message || '报修记录加载失败'
  } finally {
    if (current === request) loading.value = false
  }
}

const openReport = (id?: string) => router.push({ query: { ...route.query, id } })
const changePage = (value: number) => router.push({ query: { page: value === 1 ? undefined : String(value) } })
watch(() => route.fullPath, () => { void load() }, { immediate: true })
onActivated(() => { if (!loading.value) void load() })
</script>

<template>
  <a-card :title="reportId ? '报修进度' : '我发起的报修'" :bordered="false" :loading="loading">
    <template #extra>
      <a-button v-if="reportId" type="link" @click="openReport()">返回列表</a-button>
    </template>
    <a-alert v-if="error" :message="error" type="error" show-icon>
      <template #action><a-button size="small" @click="load">重试</a-button></template>
    </a-alert>
    <template v-else-if="report">
      <h2>{{ report.title }}</h2>
      <a-tag>{{ statuses[report.status] }}</a-tag>
      <p class="report-description">{{ report.description }}</p>
      <a-timeline v-if="report.progress.length">
        <a-timeline-item v-for="(event, index) in report.progress" :key="index">
          {{ statuses[event.status] }} · {{ formatTime(event.at) }}
        </a-timeline-item>
      </a-timeline>
    </template>
    <template v-else-if="!reportId">
      <a-empty v-if="!items.length" description="你还没有提交报修" />
      <a-list v-else :data-source="items">
        <template #renderItem="{ item }">
          <a-list-item>
            <a-list-item-meta :title="item.title" :description="formatTime(item.updatedAt)" />
            <a-tag>{{ statuses[item.status as TicketStatus] }}</a-tag>
            <template #actions>
              <a-button type="link" @click="openReport(item.id)">查看进度</a-button>
            </template>
          </a-list-item>
        </template>
      </a-list>
      <a-pagination
        v-if="total > 10"
        class="pagination"
        :current="page"
        :page-size="10"
        :total="total"
        :show-size-changer="false"
        @change="changePage"
      />
    </template>
  </a-card>
</template>

<style scoped>
.report-description { margin-block: 16px; white-space: pre-wrap; }
.pagination { margin-top: 16px; }
</style>
