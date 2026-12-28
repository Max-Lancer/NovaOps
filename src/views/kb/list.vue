<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, reactive, ref } from 'vue'
import { Modal, Upload, Table as ATable, message, type TablePaginationConfig, type TableProps, type UploadProps } from 'ant-design-vue'
import dayjs from 'dayjs'
import { deleteKbDocumentApi, getKbDocumentChunksApi, getKbDocumentsApi, retryKbDocumentApi, updateKbDocumentTitleApi } from '@/api/kb'
import { KbUploadError, uploadFileResumable } from '@/utils/kbUpload'
import type { UploadPhase } from '@/utils/kbUpload'
import type { KbChunkDto, KbDocumentDto, KbDocumentStatus } from '@/types/kb'

defineOptions({ name: 'KbList' })
const loading=ref(false),uploading=ref(false),drawerOpen=ref(false),titleOpen=ref(false)
const uploadPercent=ref(0),uploadPhase=ref('')
const list=ref<KbDocumentDto[]>([]),chunks=ref<KbChunkDto[]>([]),selected=ref<KbDocumentDto>(),editingTitle=ref('')
const page=ref(1),pageSize=ref(10),total=ref(0)
const filters=reactive<{keyword:string;fileType?:string;status?:KbDocumentStatus}>({keyword:''})
const columns:TableProps['columns']=[{title:'文档',dataIndex:'title',key:'title'},{title:'源文件',dataIndex:'fileName',key:'fileName'},{title:'类型',dataIndex:'fileType',key:'fileType',width:90},{title:'状态',key:'status',width:130},{title:'分块',dataIndex:'chunkCount',key:'chunkCount',width:90},{title:'更新时间',key:'updatedAt',width:180},{title:'操作',key:'actions',width:250}]
const statusMeta:Record<KbDocumentStatus,{label:string;color:string}>={PARSING:{label:'解析中，不可检索',color:'processing'},VECTORIZING:{label:'向量化中，不可检索',color:'processing'},READY:{label:'可检索',color:'success'},FAILED:{label:'失败',color:'error'}}
const hasPending=computed(()=>list.value.some(item=>item.status==='PARSING'||item.status==='VECTORIZING'))
let pollTimer: number | undefined
let pollFailures = 0
let active = false
let needsRefresh = true
let request = 0

const pausePolling = () => {
  window.clearTimeout(pollTimer)
  // 离开页面后，旧请求不能覆盖列表或重新启动定时器。
  request++
  if (loading.value) needsRefresh = true
  loading.value = false
}

const fetchList = async () => {
  window.clearTimeout(pollTimer)
  if (!active || document.hidden) {
    needsRefresh = true
    return
  }
  const current = ++request
  loading.value = true
  try {
    const data = await getKbDocumentsApi({
      page: page.value,
      pageSize: pageSize.value,
      keyword: filters.keyword || undefined,
      fileType: filters.fileType,
      status: filters.status,
    })
    if (current !== request) return
    list.value = data.list
    total.value = data.total
    pollFailures = 0
    needsRefresh = false
  } catch {
    if (current === request) {
      needsRefresh = true
      pollFailures++
    }
  } finally {
    if (current === request) {
      loading.value = false
      if (active && !document.hidden && hasPending.value && pollFailures < 3) {
        pollTimer = window.setTimeout(fetchList, 3000)
      }
    }
  }
}

const handleVisibility = () => {
  if (document.hidden) pausePolling()
  else if (needsRefresh || hasPending.value) void fetchList()
}

const activate = () => {
  if (active) return
  active = true
  document.addEventListener('visibilitychange', handleVisibility)
  handleVisibility()
}

const deactivate = () => {
  active = false
  document.removeEventListener('visibilitychange', handleVisibility)
  pausePolling()
}

const uploadPhaseText: Record<UploadPhase, string> = {
  hashing: '计算文件摘要',
  uploading: '上传分片',
  merging: '合并分片',
}

const showUploadResult = (result: Awaited<ReturnType<typeof uploadFileResumable>>) => {
  if (result.instant) {
    message.success('该文件已存在，当前可检索')
    return
  }
  switch (result.document?.status) {
    case 'PARSING':
      message.success('文件已上传，正在解析，尚不可检索')
      break
    case 'VECTORIZING':
      message.success('文件已上传，正在向量化，尚不可检索')
      break
    case 'READY':
      message.success('文件已上传，当前可检索')
      break
    case 'FAILED':
      message.error('文档解析失败，请在列表中点击“重试”')
      break
    default:
      message.warning('未能确认文档状态，请刷新列表查看')
  }
}

const beforeUpload: UploadProps['beforeUpload'] = async (file) => {
  // 自行处理上传，避免组件的隐藏列表在页面缓存期间一直持有 File。
  if (uploading.value) return Upload.LIST_IGNORE
  const ext = file.name.split('.').pop()?.toLowerCase()
  if (!['md', 'pdf', 'doc', 'docx'].includes(ext || '')) {
    message.error('仅支持 md/pdf/doc/docx')
    return Upload.LIST_IGNORE
  }
  if (file.size > 30 * 1024 * 1024) {
    message.error('文件不能超过 30MB')
    return Upload.LIST_IGNORE
  }
  uploading.value = true
  uploadPercent.value = 0
  uploadPhase.value = uploadPhaseText.hashing
  try {
    const result = await uploadFileResumable(file as File, (progress) => {
      uploadPhase.value = uploadPhaseText[progress.phase]
      uploadPercent.value = progress.percent
    })
    showUploadResult(result)
    await fetchList()
  } catch (error) {
    // 初始化和合并接口由拦截器提示。分片失败与本地错误在这里提示一次。
    if (error instanceof KbUploadError) message.error(error.message)
  } finally {
    uploading.value = false
    uploadPercent.value = 0
    uploadPhase.value = ''
  }
  return Upload.LIST_IGNORE
}
const showChunks=async(document:KbDocumentDto)=>{selected.value=document;chunks.value=await getKbDocumentChunksApi(document.id);drawerOpen.value=true}
const editTitle=(document:KbDocumentDto)=>{selected.value=document;editingTitle.value=document.title;titleOpen.value=true}
const saveTitle=async()=>{if(!selected.value||!editingTitle.value.trim())return;await updateKbDocumentTitleApi(selected.value.id,editingTitle.value.trim());titleOpen.value=false;message.success('标题已更新');await fetchList()}
const remove=(document:KbDocumentDto)=>Modal.confirm({title:'确认删除文档？',content:'系统会先清理向量，再删除元数据。此操作不可撤销。',okType:'danger',async onOk(){await deleteKbDocumentApi(document.id);message.success('文档已删除');await fetchList()}})
const retryDocument=async(document:KbDocumentDto)=>{await retryKbDocumentApi(document.id);message.success('已重新提交解析');await fetchList()}
onMounted(activate)
onActivated(activate)
onDeactivated(deactivate)
onBeforeUnmount(deactivate)
</script>

<template>
  <a-card title="知识库管理">
    <template #extra><Permission code="kb:edit"><a-upload :show-upload-list="false" :before-upload="beforeUpload" accept=".md,.pdf,.doc,.docx"><a-button type="primary" :loading="uploading">上传文档</a-button></a-upload></Permission></template>
    <a-alert type="info" show-icon message="上传完成只表示文件已接收。解析和向量化完成前不可检索；只有状态为“可检索”的文档才能预览分块。支持 md、pdf、doc、docx，最大 30MB。大文件按 5MB 分片上传，中断后重传只补缺失分片，相同内容自动秒传。" class="hint" />
    <div v-if="uploading" class="upload-progress">
      <span>{{ uploadPhase }} {{ uploadPercent }}%</span>
      <div class="upload-track">
        <div class="upload-progress-bar" :style="{ width: uploadPercent + '%' }"></div>
      </div>
    </div>
    <a-form layout="inline" class="filters">
      <a-form-item><a-input v-model:value="filters.keyword" allow-clear placeholder="文件名或标题" /></a-form-item>
      <a-form-item label="类型"><a-select v-model:value="filters.fileType" allow-clear style="width:120px" :options="['md','pdf','doc','docx'].map(value=>({label:value.toUpperCase(),value}))" /></a-form-item>
      <a-form-item label="状态"><a-select v-model:value="filters.status" allow-clear style="width:140px" :options="Object.entries(statusMeta).map(([value,item])=>({value,label:item.label}))" /></a-form-item>
      <a-form-item><a-button type="primary" @click="page=1;fetchList()">查询</a-button></a-form-item>
    </a-form>
    <a-table :columns="columns" :data-source="list" :loading="loading" row-key="id" :pagination="{current:page,pageSize,total,showSizeChanger:true}" @change="(p: TablePaginationConfig) => { page = p.current || 1; pageSize = p.pageSize || 10; fetchList() }">
      <template #bodyCell="{column,record}">
        <template v-if="column.key==='status'"><a-tooltip v-if="record.errorMsg" :title="record.errorMsg"><a-tag :color="statusMeta[record.status as KbDocumentStatus].color">{{statusMeta[record.status as KbDocumentStatus].label}}</a-tag></a-tooltip><a-tag v-else :color="statusMeta[record.status as KbDocumentStatus].color">{{statusMeta[record.status as KbDocumentStatus].label}}</a-tag></template>
        <template v-else-if="column.key==='updatedAt'">{{dayjs(record.updatedAt).format('YYYY-MM-DD HH:mm')}}</template>
        <template v-else-if="column.key==='actions'"><a-space><a-button type="link" size="small" :disabled="record.status!=='READY'" @click="showChunks(record as KbDocumentDto)">分块预览</a-button><Permission code="kb:edit"><a-button v-if="record.status==='FAILED'" type="link" size="small" @click="retryDocument(record as KbDocumentDto)">重试</a-button></Permission><Permission code="kb:edit"><a-button type="link" size="small" @click="editTitle(record as KbDocumentDto)">改标题</a-button></Permission><Permission code="kb:edit"><a-button type="link" danger size="small" @click="remove(record as KbDocumentDto)">删除</a-button></Permission></a-space></template>
      </template>
    </a-table>
    <a-drawer v-model:open="drawerOpen" width="min(720px, 92vw)" :title="`${selected?.title||''} · 分块预览`"><a-list :data-source="chunks"><template #renderItem="{item}"><a-list-item><a-card size="small" :title="`Chunk ${item.chunkIndex+1}`" class="chunk-card">{{item.content}}</a-card></a-list-item></template></a-list></a-drawer>
    <a-modal v-model:open="titleOpen" title="编辑文档标题" @ok="saveTitle"><a-input v-model:value="editingTitle" :maxlength="255" /></a-modal>
  </a-card>
</template>

<style scoped>
.hint,.filters{margin-bottom:16px}.chunk-card{width:100%;white-space:pre-wrap;line-height:1.7}
.upload-progress{margin-bottom:16px;font-size:12px;line-height:20px;color:var(--nova-text)}
.upload-track{height:8px;background:var(--nova-fill);border-radius:var(--nova-radius-md);overflow:hidden}
.upload-progress-bar{height:100%;background:var(--nova-primary);transition:width .2s}
</style>
