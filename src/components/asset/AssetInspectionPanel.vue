<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import dayjs from 'dayjs'
import { Radio } from 'ant-design-vue'
import {
  completeAssetInspection, createAssetInspection, getAssetInspection, listAssetInspections, raiseInspectionTicket,
  type InspectionDetail, type InspectionResult, type InspectionSummary, type InspectionTicketLink,
} from '@/api/assetInspection'
import type { AssetDetailDto } from '@/types/asset'
import type { TicketStatus } from '@/types/ticket'
import { useAuthStore } from '@/store/auth'
import { getAuthSessionVersion } from '@/utils/request/token'

const RadioGroup = Radio.Group
const RadioButton = Radio.Button

const props = defineProps<{ asset: AssetDetailDto }>()
const emit = defineEmits<{ ticketCreated: [] }>()
const auth = useAuthStore()
const router = useRouter()

const rows = ref<InspectionSummary[]>([])
const page = ref(1)
const total = ref(0)
const loading = ref(false)
const listError = ref('')
const createOpen = ref(false)
const creating = ref(false)
const selected = ref<InspectionDetail>()
const selectedId = ref<string>()
const detailLoading = ref(false)
const busy = ref(false)
const modalError = ref('')
const createForm = reactive({ title: '', checks: '' })
const results = ref<Record<number, { result?: InspectionResult; note: string }>>({})
const controller = new AbortController()
const account = getAuthSessionVersion()
let listRequest = 0
let detailRequest = 0

const canInspect = computed(() => props.asset.status !== 'scrapped' && auth.permissions.includes('asset:inspect'))
const editing = computed(() => canInspect.value && selected.value?.inspection.status === 'pending')
const canRaise = computed(() => canInspect.value && auth.permissions.includes('ticket:create') &&
  selected.value?.inspection.status === 'abnormal' && !selected.value.inspection.hasTicket)

const statusText = { pending: '待巡检', normal: '正常', abnormal: '异常' }
const statusColor = { pending: 'default', normal: 'green', abnormal: 'orange' }
const ticketStatuses: Record<TicketStatus, string> = {
  pending: '待处理', claiming: '接单待审', processing: '处理中', review: '待复核', done: '已完成',
}
const defaults: Record<AssetDetailDto['type'], string[]> = {
  network: ['设备运行状态', '端口连通性', '告警记录'],
  server: ['运行状态', '存储容量', '告警记录'],
  laptop: ['开机与登录', '外观及连接', '安全更新'],
  license: ['授权可用性', '到期日期', '授权数量'],
}

const isCurrent = () => !controller.signal.aborted && getAuthSessionVersion() === account
const failure = (reason: unknown) => reason instanceof Error ? reason.message : '操作失败，请重试'
const format = (time?: string | null) => time ? dayjs(time).format('YYYY-MM-DD HH:mm') : '—'

async function load(nextPage = page.value) {
  if (!isCurrent()) return
  const request = ++listRequest
  loading.value = true
  listError.value = ''
  try {
    const data = await listAssetInspections(props.asset.id, nextPage, controller.signal)
    if (!isCurrent() || request !== listRequest) return
    rows.value = data.list
    total.value = data.total
    page.value = data.page
  } catch (reason) {
    if (isCurrent() && request === listRequest) listError.value = failure(reason)
  } finally {
    if (isCurrent() && request === listRequest) loading.value = false
  }
}

function show(detail: InspectionDetail) {
  selected.value = detail
  selectedId.value = detail.inspection.id
  results.value = Object.fromEntries(detail.items.map((item) => [
    item.itemNo, { result: item.result ?? undefined, note: item.note ?? '' },
  ]))
}

async function open(id: string) {
  const request = ++detailRequest
  selectedId.value = id
  selected.value = undefined
  detailLoading.value = true
  modalError.value = ''
  try {
    const detail = await getAssetInspection(props.asset.id, id, controller.signal)
    if (isCurrent() && request === detailRequest) show(detail)
  } catch (reason) {
    if (isCurrent() && request === detailRequest) modalError.value = failure(reason)
  } finally {
    if (isCurrent() && request === detailRequest) detailLoading.value = false
  }
}

function closeDetail() {
  if (busy.value) return
  ++detailRequest
  selectedId.value = undefined
  selected.value = undefined
  modalError.value = ''
}

function openCreate() {
  createForm.title = '例行巡检'
  createForm.checks = (defaults[props.asset.type] ?? defaults.network).join('\n')
  modalError.value = ''
  createOpen.value = true
}

async function create() {
  if (creating.value || !canInspect.value || !isCurrent()) return
  const title = createForm.title.trim()
  const checkNames = createForm.checks.split(/\r?\n/).map((value) => value.trim()).filter(Boolean)
  if (!title || title.length > 100 || !checkNames.length || checkNames.length > 12 ||
      checkNames.some((name) => name.length > 100) || new Set(checkNames).size !== checkNames.length) {
    modalError.value = '请输入巡检名称和 1–12 个不重复的检查项，每项最多 100 字。'
    return
  }
  creating.value = true
  modalError.value = ''
  try {
    const detail = await createAssetInspection(props.asset.id, { title, checkNames }, controller.signal)
    if (!isCurrent()) return
    createOpen.value = false
    show(detail)
    void load(1)
  } catch (reason) {
    if (isCurrent()) modalError.value = failure(reason)
  } finally {
    if (isCurrent()) creating.value = false
  }
}

async function change(action: () => Promise<InspectionDetail>) {
  if (busy.value || !isCurrent()) return false
  busy.value = true
  modalError.value = ''
  try {
    const detail = await action()
    if (!isCurrent()) return false
    show(detail)
    void load()
    return true
  } catch (reason) {
    if (isCurrent()) modalError.value = failure(reason)
    return false
  } finally {
    if (isCurrent()) busy.value = false
  }
}

function complete() {
  if (!editing.value || !selectedId.value) return
  const id = selectedId.value
  const items = Object.entries(results.value)
  if (items.some(([, item]) => !item.result || (item.result === 'abnormal' && !item.note.trim()))) {
    modalError.value = '请填写全部检查结果，并补充异常项说明。'
    return
  }
  const payload = items.map(([itemNo, item]) => ({
    itemNo: Number(itemNo), result: item.result!, note: item.note.trim(),
  }))
  void change(() => completeAssetInspection(props.asset.id, id, { results: payload }, controller.signal))
}

async function convert() {
  if (!canRaise.value || !selectedId.value) return
  const id = selectedId.value
  if (await change(() => raiseInspectionTicket(props.asset.id, id, controller.signal))) emit('ticketCreated')
}

function openTicket(ticket: InspectionTicketLink) {
  if (ticket.mode === 'reported') void router.push({ name: 'ReportedTickets', query: { id: ticket.id } })
  else void router.push({ name: 'TicketDetail', params: { id: ticket.id } })
}

onMounted(() => { void load() })
onBeforeUnmount(() => { controller.abort() })
</script>

<template>
  <a-card title="巡检记录" :bordered="false">
    <template #extra>
      <a-space>
        <a-button size="small" :loading="loading" @click="load()">刷新</a-button>
        <a-button v-if="canInspect" type="primary" size="small" @click="openCreate">新建巡检</a-button>
      </a-space>
    </template>
    <a-alert v-if="listError" :message="listError" type="error" show-icon />
    <a-spin :spinning="loading">
      <a-empty v-if="!rows.length && !loading" description="这项资产暂无巡检记录" />
      <ul v-else class="inspection-list">
        <li v-for="row in rows" :key="row.id" class="inspection-row">
          <div>
            <strong>{{ row.title }}</strong>
            <div class="row-meta">{{ row.operatorName || row.creatorName }} · {{ format(row.completedAt || row.createdAt) }}</div>
          </div>
          <a-space wrap>
            <a-tag :color="statusColor[row.status]">{{ statusText[row.status] }}</a-tag>
            <a-tag v-if="row.hasTicket" color="blue">
              {{ row.ticket ? ticketStatuses[row.ticket.status] : '已转工单' }}
            </a-tag>
            <a-button type="link" size="small" @click="open(row.id)">
              {{ row.status === 'pending' && canInspect ? '填写结果' : '查看记录' }}
            </a-button>
          </a-space>
        </li>
      </ul>
      <a-pagination
        v-if="total > 10" class="inspection-pages" :current="page" :total="total"
        :page-size="10" :show-size-changer="false" @change="load"
      />
    </a-spin>
  </a-card>

  <a-modal
    v-model:open="createOpen" title="新建资产巡检" ok-text="创建巡检" cancel-text="取消" :z-index="1100"
    :confirm-loading="creating" :cancel-button-props="{ disabled: creating }"
    :mask-closable="!creating" :closable="!creating" :keyboard="!creating" @ok="create"
  >
    <a-alert v-if="modalError" class="inspection-alert" :message="modalError" type="warning" show-icon />
    <a-form layout="vertical">
      <a-form-item label="巡检名称">
        <a-input v-model:value="createForm.title" aria-label="巡检名称" :maxlength="100" />
      </a-form-item>
      <a-form-item label="检查项">
        <a-textarea v-model:value="createForm.checks" aria-label="检查项" :rows="5" placeholder="每行填写一个检查项" />
      </a-form-item>
    </a-form>
  </a-modal>

  <a-modal
    :open="Boolean(selectedId)" :title="selected?.inspection.title || '巡检记录'" :width="620" :footer="null" :z-index="1100"
    :mask-closable="!busy" :closable="!busy" :keyboard="!busy" @cancel="closeDetail"
  >
    <a-alert v-if="modalError && !createOpen" class="inspection-alert" :message="modalError" type="warning" show-icon />
    <a-spin :spinning="detailLoading">
      <template v-if="selected">
        <a-space class="inspection-caption" wrap>
          <a-tag :color="statusColor[selected.inspection.status]">{{ statusText[selected.inspection.status] }}</a-tag>
          <span v-if="selected.inspection.operatorName">{{ selected.inspection.operatorName }} · {{ format(selected.inspection.completedAt) }}</span>
        </a-space>
        <section v-for="item in selected.items" :key="item.itemNo" class="inspection-check" :aria-label="item.name">
          <div class="check-header">
            <strong>{{ item.name }}</strong>
            <RadioGroup v-if="editing && results[item.itemNo]" v-model:value="results[item.itemNo]!.result" size="small">
              <RadioButton value="normal">正常</RadioButton>
              <RadioButton value="abnormal">异常</RadioButton>
            </RadioGroup>
            <a-tag v-else-if="item.result" :color="statusColor[item.result]">{{ statusText[item.result] }}</a-tag>
          </div>
          <a-textarea
            v-if="editing && results[item.itemNo]"
            v-model:value="results[item.itemNo]!.note" :aria-label="item.name + '说明'"
            :rows="2" :maxlength="500" :placeholder="results[item.itemNo]?.result === 'abnormal' ? '请说明异常现象' : '检查说明（选填）'"
          />
          <p v-else-if="item.note" class="check-note">{{ item.note }}</p>
        </section>
        <div class="inspection-actions">
          <a-button v-if="editing" type="primary" :loading="busy" @click="complete">提交结果</a-button>
          <a-button v-if="canRaise" type="primary" :loading="busy" @click="convert">转为工单</a-button>
          <a-space v-if="selected.inspection.ticket" wrap>
            <span>关联工单 {{ selected.inspection.ticket.id }}</span>
            <a-tag>{{ ticketStatuses[selected.inspection.ticket.status] }}</a-tag>
            <a-button type="link" @click="openTicket(selected.inspection.ticket)">查看工单</a-button>
          </a-space>
          <a-tag v-else-if="selected.inspection.hasTicket" color="blue">已转工单</a-tag>
        </div>
      </template>
      <a-button v-else-if="!detailLoading && selectedId" @click="open(selectedId)">重新加载</a-button>
    </a-spin>
  </a-modal>
</template>

<style scoped>
.inspection-list { list-style: none; padding: 0; margin: 0; }
.inspection-row {
  display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px;
  padding: 12px 0; border-bottom: 1px solid var(--nova-border);
}
.row-meta, .inspection-caption { color: var(--nova-text-secondary); font-size: 13px; }
.row-meta { margin-top: 4px; }
.inspection-pages, .inspection-actions { display: flex; justify-content: flex-end; margin-top: 16px; }
.inspection-alert { margin-bottom: 14px; }
.inspection-caption { margin-bottom: 12px; }
.inspection-check { padding: 12px; border: 1px solid var(--nova-border); border-radius: 8px; margin-bottom: 8px; }
.check-header { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 6px; }
.check-note { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
