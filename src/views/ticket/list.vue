<script setup lang="ts">
import { computed, h, onMounted, reactive, ref, watch } from 'vue'
import type { Dayjs } from 'dayjs'
import dayjs from 'dayjs'
import { message, Modal, RangePicker as ARangePicker } from 'ant-design-vue'
import type { CheckboxOptionType, TableProps } from 'ant-design-vue'
import { DownOutlined, SettingOutlined } from '@ant-design/icons-vue'
import { useRoute, useRouter } from 'vue-router'
import ProTable from '@/components/pro-table/index.vue'
import { getUserOptionsApi } from '@/api/auth'
import {
  createTicketApi,
  getTicketDetailApi,
  getTicketListApi,
  ticketActionApi,
  updateTicketApi,
} from '@/api/ticket'
import type {
  CreateTicketDto,
  TicketListItemDto,
  TicketListQueryDto,
  TicketPriority,
  TicketStatus,
  UpdateTicketDto,
} from '@/types/ticket'
import type { UserOptionDto } from '@/types/auth'

defineOptions({
  name: 'TicketList',
})

const router = useRouter()
const route = useRoute()
const COLUMN_STORAGE_KEY = 'novaops_ticket_columns'
const DEFAULT_VISIBLE_COLUMNS = ['id', 'title', 'status', 'priority', 'assigneeName', 'creatorName', 'updatedAt', 'dueDate']

const loading = ref(false)
const tableData = ref<TicketListItemDto[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(10)

const searchForm = reactive<{
  status?: TicketStatus
  priority?: TicketPriority
  keyword: string
  dateRange: [Dayjs, Dayjs] | undefined
  deadline?: TicketListQueryDto['deadline']
  deadlineAsOf?: string
}>({
  status: undefined,
  priority: undefined,
  keyword: '',
  dateRange: undefined,
})

const createModalVisible = ref(false)
const editModalVisible = ref(false)
const assignModalVisible = ref(false)
const modalLoading = ref(false)
const currentRecord = ref<TicketListItemDto | null>(null)
const assigneeUsers = ref<UserOptionDto[]>([])

const createForm = reactive<CreateTicketDto>({
  title: '',
  description: '',
  priority: 'medium',
  assigneeId: '',
  dueDate: '',
  assetIds: [],
})

const editForm = reactive<UpdateTicketDto>({
  title: '',
  description: '',
  priority: 'medium',
  dueDate: '',
  assetIds: [],
})

const assignForm = reactive({
  assigneeId: '',
  remark: '',
})

const statusTextMap: Record<TicketStatus, string> = {
  pending: '待处理',
  claiming: '接单待审',
  processing: '处理中',
  review: '待复核',
  done: '已完成',
}

const priorityTextMap: Record<TicketPriority, string> = {
  low: '低',
  medium: '中',
  high: '高',
  urgent: '紧急',
}

const statusToneMap: Record<TicketStatus, string> = {
  pending: 'tone-warning',
  claiming: 'tone-violet',
  processing: 'tone-primary',
  review: 'tone-violet',
  done: 'tone-success',
}

const priorityToneMap: Record<TicketPriority, string> = {
  low: 'tone-success',
  medium: 'tone-primary',
  high: 'tone-warning',
  urgent: 'tone-danger',
}

const assigneeOptions = computed(() =>
  assigneeUsers.value.map((user) => ({
    label: user.displayName,
    value: user.id,
  }))
)

const restoreVisibleColumns = () => {
  const cache = localStorage.getItem(COLUMN_STORAGE_KEY)
  if (!cache) {
    return DEFAULT_VISIBLE_COLUMNS
  }
  try {
    const parsed = JSON.parse(cache) as string[]
    if (!Array.isArray(parsed)) {
      return DEFAULT_VISIBLE_COLUMNS
    }
    return parsed.map((key) => {
      if (key === 'assignee') return 'assigneeName'
      if (key === 'creator') return 'creatorName'
      return key
    })
  } catch {
    return DEFAULT_VISIBLE_COLUMNS
  }
}

const visibleColumnKeys = ref<string[]>(restoreVisibleColumns())

watch(
  visibleColumnKeys,
  (value) => {
    localStorage.setItem(COLUMN_STORAGE_KEY, JSON.stringify(value))
  },
  { deep: true }
)

const allColumns = [
  { title: '截止时间', dataIndex: 'dueDate', key: 'dueDate', width: 174 },
  { title: '工单号', dataIndex: 'id', key: 'id', width: 140 },
  { title: '标题', dataIndex: 'title', key: 'title', ellipsis: true, width: 240 },
  { title: '状态', dataIndex: 'status', key: 'status', width: 100 },
  { title: '优先级', dataIndex: 'priority', key: 'priority', width: 90 },
  { title: '负责人', dataIndex: 'assigneeName', key: 'assigneeName', width: 110 },
  { title: '创建人', dataIndex: 'creatorName', key: 'creatorName', width: 110 },
  { title: '更新时间', dataIndex: 'updatedAt', key: 'updatedAt', width: 160 },
  { title: '关联资产', dataIndex: 'assetIds', key: 'assetIds', width: 160 },
  { title: '操作', key: 'actions', fixed: 'right' as const, width: 160 },
] as NonNullable<TableProps['columns']>

const columnOptions = computed<CheckboxOptionType[]>(() =>
  allColumns
    .filter((column) => column.key !== 'actions')
    .map((column) => ({
      label: String(column.title),
      value: String(column.key),
    }))
)

const tableColumns = computed<TableProps['columns']>(() =>
  allColumns.filter((column) => {
    const key = String(column.key || '')
    return key === 'actions' || (key === 'dueDate' && Boolean(searchForm.deadline)) || visibleColumnKeys.value.includes(key)
  })
)

const buildQuery = (): TicketListQueryDto => {
  const params: TicketListQueryDto = {
    page: page.value,
    pageSize: pageSize.value,
    status: searchForm.status,
    priority: searchForm.priority,
    keyword: searchForm.keyword.trim() || undefined,
    deadline: searchForm.deadline,
    deadlineAsOf: searchForm.deadline ? searchForm.deadlineAsOf : undefined,
  }
  if (searchForm.dateRange) {
    params.startDate = searchForm.dateRange[0].startOf('day').toISOString()
    params.endDate = searchForm.dateRange[1].endOf('day').toISOString()
  }
  return params
}

let listRequest = 0
const fetchTickets = async () => {
  const request = ++listRequest
  loading.value = true
  try {
    const data = await getTicketListApi(buildQuery())
    if (request !== listRequest) return
    tableData.value = data.list
    total.value = data.total
  } catch {
    if (request === listRequest) {
      tableData.value = []
      total.value = 0
    }
  } finally {
    if (request === listRequest) loading.value = false
  }
}

const queryText = (key: string) => {
  const value = route.query[key]
  return typeof value === 'string' ? value : undefined
}
const positive = (value: string | undefined, fallback: number) => {
  const number = Number(value)
  return Number.isSafeInteger(number) && number > 0 ? number : fallback
}
const syncFromRoute = () => {
  const status = queryText('status')
  const priority = queryText('priority')
  const deadline = queryText('deadline')
  const start = queryText('startDate')
  const end = queryText('endDate')
  searchForm.status = status && Object.prototype.hasOwnProperty.call(statusTextMap, status) ? status as TicketStatus : undefined
  searchForm.priority = priority && Object.prototype.hasOwnProperty.call(priorityTextMap, priority) ? priority as TicketPriority : undefined
  searchForm.keyword = queryText('keyword') ?? ''
  searchForm.deadline = deadline === 'due-soon' || deadline === 'overdue' ? deadline : undefined
  searchForm.deadlineAsOf = searchForm.deadline ? queryText('deadlineAsOf') : undefined
  searchForm.dateRange = start && end && dayjs(start).isValid() && dayjs(end).isValid() ? [dayjs(start), dayjs(end)] : undefined
  page.value = positive(queryText('page'), 1)
  pageSize.value = Math.min(positive(queryText('pageSize'), 10), 100)
}
const syncToRoute = async () => {
  const filters = buildQuery()
  const query = {
    ...filters,
    page: filters.page === 1 ? undefined : String(filters.page),
    pageSize: filters.pageSize === 10 ? undefined : String(filters.pageSize),
  }
  if (router.resolve({ query }).fullPath === route.fullPath) {
    await fetchTickets()
  } else {
    await router.push({ query })
  }
}

watch(() => route.fullPath, () => {
  if (!route.path.endsWith('/ticket/list')) {
    listRequest++
    loading.value = false
    return
  }
  syncFromRoute()
  void fetchTickets()
}, { immediate: true })

const searchTickets = async () => {
  page.value = 1
  await syncToRoute()
}

const resetFilters = async () => {
  searchForm.status = undefined
  searchForm.priority = undefined
  searchForm.keyword = ''
  searchForm.dateRange = undefined
  searchForm.deadline = undefined
  searchForm.deadlineAsOf = undefined
  page.value = 1
  await syncToRoute()
}

const goDetail = (id: string) => {
  void router.push(`/ops/ticket/detail/${id}`)
}

const handlePageChange = async (value: number) => {
  page.value = value
  await syncToRoute()
}

const handlePageSizeChange = async (value: number) => {
  pageSize.value = value
  page.value = 1
  await syncToRoute()
}

const exportCsv = () => {
  const headers = ['id', 'title', 'status', 'priority', 'assignee', 'creator', 'updatedAt']
  const rows = tableData.value.map((row) => [
    row.id,
    row.title,
    statusTextMap[row.status],
    priorityTextMap[row.priority],
    row.assigneeName || '',
    row.creatorName,
    dayjs(row.updatedAt).format('YYYY-MM-DD HH:mm:ss'),
  ])
  const csv = [
    headers.join(','),
    ...rows.map((row) => row.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')),
  ].join('\n')
  const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `tickets-${dayjs().format('YYYYMMDD-HHmmss')}.csv`
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
  message.success('CSV 导出完成')
}

const openCreateModal = () => {
  createForm.title = ''
  createForm.description = ''
  createForm.priority = 'medium'
  createForm.assigneeId = ''
  createForm.dueDate = ''
  createForm.assetIds = []
  createModalVisible.value = true
}

const submitCreate = async () => {
  modalLoading.value = true
  try {
    await createTicketApi({
      ...createForm,
      assetIds: createForm.assetIds || [],
    })
    message.success('工单创建成功')
    createModalVisible.value = false
    await fetchTickets()
  } finally {
    modalLoading.value = false
  }
}

const openEditModal = async (record: TicketListItemDto) => {
  currentRecord.value = record
  modalLoading.value = true
  try {
    const detail = await getTicketDetailApi(record.id)
    editForm.title = detail.title
    editForm.description = detail.description
    editForm.priority = detail.priority
    editForm.assetIds = [...detail.assetIds]
    editForm.dueDate = detail.dueDate || ''
  } finally {
    modalLoading.value = false
  }
  editModalVisible.value = true
}

const submitEdit = async () => {
  if (!currentRecord.value) {
    return
  }
  modalLoading.value = true
  try {
    await updateTicketApi(currentRecord.value.id, {
      ...editForm,
      assetIds: editForm.assetIds || [],
    })
    message.success('工单更新成功')
    editModalVisible.value = false
    await fetchTickets()
  } finally {
    modalLoading.value = false
  }
}

const openAssignModal = (record: TicketListItemDto) => {
  if (record.status !== 'pending') {
    message.warning('仅待处理的工单可指派')
    return
  }
  currentRecord.value = record
  assignForm.assigneeId = record.assigneeId || ''
  assignForm.remark = ''
  assignModalVisible.value = true
}

const canAssignTicket = (record: TicketListItemDto) => record.status === 'pending'

const canCloseTicket = (record: TicketListItemDto) =>
  record.status === 'processing' || record.status === 'review'

const submitAssign = async () => {
  if (!currentRecord.value || !assignForm.assigneeId) {
    message.warning('请选择指派对象')
    return
  }
  if (!canAssignTicket(currentRecord.value)) {
    message.warning('仅待处理的工单可指派')
    return
  }
  modalLoading.value = true
  try {
    await ticketActionApi(currentRecord.value.id, {
      action: 'assign',
      assigneeId: assignForm.assigneeId,
      remark: assignForm.remark || '列表页指派',
    })
    message.success('指派成功')
    assignModalVisible.value = false
    await fetchTickets()
  } finally {
    modalLoading.value = false
  }
}

const closeTicket = async (record: TicketListItemDto) => {
  if (!canCloseTicket(record)) {
    message.warning('仅处理中或待复核的工单可关闭')
    return
  }
  Modal.confirm({
    title: `确认关闭工单 ${record.id}？`,
    content: '关闭后工单状态将变为已完成。',
    onOk: async () => {
      await ticketActionApi(record.id, {
        action: 'close',
        remark: '列表页关闭',
      })
      message.success('工单已关闭')
      await fetchTickets()
    },
  })
}

const handleCreateAssetInput = (event: Event) => {
  const target = event.target as HTMLInputElement
  const rawValue = target.value || ''
  createForm.assetIds = rawValue
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
}

onMounted(() => {
  void getUserOptionsApi().then((users) => {
    assigneeUsers.value = users
  }).catch(() => {})
})
</script>

<template>
  <section class="ticket-list-page">
    <ProTable
      header-title="工单列表"
      :columns="tableColumns"
      :data-source="tableData"
      :loading="loading"
      :page="page"
      :page-size="pageSize"
      :total="total"
      @update:page="handlePageChange"
      @update:page-size="handlePageSizeChange"
    >
      <template #filters>
        <div class="filter-grid">
          <div class="filter-field">
            <span class="filter-label">状态</span>
            <a-select
              v-model:value="searchForm.status"
              allow-clear
              placeholder="请选择状态"
              :options="[
                { label: '待处理', value: 'pending' },
                { label: '接单待审', value: 'claiming' },
                { label: '处理中', value: 'processing' },
                { label: '待复核', value: 'review' },
                { label: '已完成', value: 'done' },
              ]"
            />
          </div>
          <div class="filter-field">
            <span class="filter-label">优先级</span>
            <a-select
              v-model:value="searchForm.priority"
              allow-clear
              placeholder="请选择优先级"
              :options="[
                { label: '低', value: 'low' },
                { label: '中', value: 'medium' },
                { label: '高', value: 'high' },
                { label: '紧急', value: 'urgent' },
              ]"
            />
          </div>
          <div class="filter-field">
            <span class="filter-label">到期状态</span>
            <a-select
              v-model:value="searchForm.deadline"
              allow-clear
              placeholder="全部工单"
              :options="[{ label: '24 小时内到期', value: 'due-soon' }, { label: '已逾期', value: 'overdue' }]"
              @change="searchForm.deadlineAsOf = undefined"
            />
          </div>
          <div class="filter-field">
            <span class="filter-label">关键字</span>
            <a-input
              v-model:value="searchForm.keyword"
              placeholder="搜索标题 / 描述关键字"
              allow-clear
              @press-enter="searchTickets"
            />
          </div>
          <div class="filter-field">
            <span class="filter-label">日期范围</span>
            <a-range-picker v-model:value="searchForm.dateRange" />
          </div>
          <div class="filter-actions">
            <a-button type="primary" @click="searchTickets">查询</a-button>
            <a-button @click="resetFilters">重置</a-button>
          </div>
        </div>
      </template>

      <template #actions>
        <Permission code="ticket:create">
          <a-button type="primary" @click="openCreateModal">新建工单</a-button>
        </Permission>
        <a-button @click="exportCsv">导出 CSV</a-button>
        <a-popover trigger="click" placement="bottomRight">
          <template #content>
            <a-checkbox-group v-model:value="visibleColumnKeys" :options="columnOptions" />
          </template>
          <a-button :icon="h(SettingOutlined)">列配置</a-button>
        </a-popover>
      </template>

      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'dueDate'">
          {{ record.dueDate ? dayjs(record.dueDate).format('YYYY-MM-DD HH:mm') : '—' }}
        </template>
        <template v-else-if="column.key === 'title'">
          <a class="ticket-link" @click="goDetail((record as TicketListItemDto).id)">
            {{ (record as TicketListItemDto).title }}
          </a>
        </template>
        <template v-else-if="column.key === 'status'">
          <a-tag :bordered="false" :class="statusToneMap[(record as TicketListItemDto).status]">
            {{ statusTextMap[(record as TicketListItemDto).status] }}
          </a-tag>
        </template>
        <template v-else-if="column.key === 'priority'">
          <a-tag :bordered="false" :class="priorityToneMap[(record as TicketListItemDto).priority]">
            {{ priorityTextMap[(record as TicketListItemDto).priority] }}
          </a-tag>
        </template>
        <template v-else-if="column.key === 'updatedAt'">
          {{ dayjs((record as TicketListItemDto).updatedAt).format('YYYY-MM-DD HH:mm') }}
        </template>
        <template v-else-if="column.key === 'assetIds'">
          <span>
            {{
              (record as TicketListItemDto).assetIds?.length
                ? (record as TicketListItemDto).assetIds.join(', ')
                : '-'
            }}
          </span>
        </template>
        <template v-else-if="column.key === 'actions'">
          <a-space :size="4">
            <a-button type="link" size="small" @click="goDetail((record as TicketListItemDto).id)">
              详情
            </a-button>
            <Permission code="ticket:edit">
              <a-button type="link" size="small" @click="openEditModal(record as TicketListItemDto)">
                编辑
              </a-button>
            </Permission>
            <a-dropdown
              v-if="canAssignTicket(record as TicketListItemDto) || canCloseTicket(record as TicketListItemDto)"
            >
              <a-button type="link" size="small">
                更多 <DownOutlined style="font-size: 10px;" />
              </a-button>
              <template #overlay>
                <a-menu>
                  <Permission code="ticket:assign">
                    <a-menu-item
                      v-if="canAssignTicket(record as TicketListItemDto)"
                      @click="openAssignModal(record as TicketListItemDto)"
                    >
                      指派
                    </a-menu-item>
                  </Permission>
                  <Permission code="ticket:close">
                    <a-menu-item
                      v-if="canCloseTicket(record as TicketListItemDto)"
                      danger
                      @click="closeTicket(record as TicketListItemDto)"
                    >
                      关闭
                    </a-menu-item>
                  </Permission>
                </a-menu>
              </template>
            </a-dropdown>
          </a-space>
        </template>
      </template>
    </ProTable>

    <a-modal
      v-model:open="createModalVisible"
      title="新建工单"
      :confirm-loading="modalLoading"
      @ok="submitCreate"
    >
      <a-form layout="vertical">
        <a-form-item label="标题" required>
          <a-input v-model:value="createForm.title" />
        </a-form-item>
        <a-form-item label="描述" required>
          <a-textarea v-model:value="createForm.description" :rows="4" />
        </a-form-item>
        <a-form-item label="优先级">
          <a-select
            v-model:value="createForm.priority"
            :options="[
              { label: '低', value: 'low' },
              { label: '中', value: 'medium' },
              { label: '高', value: 'high' },
              { label: '紧急', value: 'urgent' },
            ]"
          />
        </a-form-item>
        <a-form-item label="负责人">
          <a-select v-model:value="createForm.assigneeId" allow-clear :options="assigneeOptions" />
        </a-form-item>
        <a-form-item label="关联资产 (逗号分隔)">
          <a-input :value="(createForm.assetIds || []).join(',')" @change="handleCreateAssetInput" />
        </a-form-item>
      </a-form>
    </a-modal>

    <a-modal
      v-model:open="editModalVisible"
      title="编辑工单"
      :confirm-loading="modalLoading"
      @ok="submitEdit"
    >
      <a-form layout="vertical">
        <a-form-item label="标题">
          <a-input v-model:value="editForm.title" />
        </a-form-item>
        <a-form-item label="描述">
          <a-textarea v-model:value="editForm.description" :rows="4" />
        </a-form-item>
        <a-form-item label="优先级">
          <a-select
            v-model:value="editForm.priority"
            :options="[
              { label: '低', value: 'low' },
              { label: '中', value: 'medium' },
              { label: '高', value: 'high' },
              { label: '紧急', value: 'urgent' },
            ]"
          />
        </a-form-item>
      </a-form>
    </a-modal>

    <a-modal
      v-model:open="assignModalVisible"
      title="指派工单"
      :confirm-loading="modalLoading"
      @ok="submitAssign"
    >
      <a-form layout="vertical">
        <a-form-item label="指派给" required>
          <a-select v-model:value="assignForm.assigneeId" :options="assigneeOptions" />
        </a-form-item>
        <a-form-item label="备注">
          <a-textarea v-model:value="assignForm.remark" :rows="3" />
        </a-form-item>
      </a-form>
    </a-modal>
  </section>
</template>

<style scoped>
.ticket-list-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.filter-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 12px 16px;
  align-items: end;
}

.filter-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.filter-label {
  color: var(--nova-text-secondary);
  font-size: var(--nova-font-xs);
  font-weight: 500;
}

.filter-field :deep(.ant-select),
.filter-field :deep(.ant-picker),
.filter-field :deep(.ant-input) {
  width: 100%;
}

.filter-actions {
  display: flex;
  grid-column: 1 / -1;
  justify-content: flex-end;
  gap: 8px;
}

.ticket-link {
  color: var(--nova-primary);
}

/* 状态与优先级标签：语义色统一走 --nova-*，不再依赖 antd 预设色 */
.tone-primary {
  color: var(--nova-primary);
  background: color-mix(in srgb, var(--nova-primary) 12%, transparent);
}

.tone-success {
  color: #166534;
  background: color-mix(in srgb, var(--nova-success) 14%, transparent);
}

.tone-warning {
  color: #92400e;
  background: color-mix(in srgb, var(--nova-warning) 16%, transparent);
}

:global(:root[data-theme='dark']) .tone-success {
  color: #86efac;
}

:global(:root[data-theme='dark']) .tone-warning {
  color: #fcd34d;
}

.tone-danger {
  color: var(--nova-danger);
  background: color-mix(in srgb, var(--nova-danger) 12%, transparent);
}

.tone-violet {
  color: var(--nova-violet);
  background: color-mix(in srgb, var(--nova-violet) 14%, transparent);
}
</style>
