<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { retryKbDocumentApi } from '@/api/kb'
import {
  getRetrospectiveDraftApi, previewTicketRetrospectiveApi,
  publishRetrospectiveApi, saveRetrospectiveDraftApi,
} from '@/api/ticket'
import { useAuthStore } from '@/store/auth'
import type { RetrospectiveDraft, TicketRetrospectiveDto } from '@/types/ticket'

const props = defineProps<{ ticketId: string }>()
const auth = useAuthStore()
const fields = [
  { key: 'summary', label: '问题概述' },
  { key: 'resolution', label: '处理结果' },
  { key: 'followUp', label: '后续建议' },
] as const
const statusText = {
  PARSING: '正在解析', VECTORIZING: '正在建立索引', READY: '可检索',
  FAILED: '索引处理失败', DELETED: '知识库文档已删除',
}
const canReview = computed(() =>
  ['ticket:approve', 'kb:view', 'kb:edit'].every(code => auth.permissions.includes(code)))
const saved = ref<RetrospectiveDraft>()
const content = ref<TicketRetrospectiveDto>()
const editing = ref(false)
const confirming = ref(false)
const busy = ref('')
const errorText = ref('')
const needsReload = ref(false)
const published = computed(() => saved.value?.status === 'PUBLISHED')
const docState = computed(() => auth.permissions.includes('kb:view') && saved.value?.documentStatus)
const valid = computed(() => fields.every(({ key }) => {
  const text = content.value?.[key]
  return text?.trim() && text.length <= 1000
}))
let pending: AbortController | undefined
let inactive = false

function clear() {
  pending?.abort()
  pending = undefined
  content.value = saved.value = undefined
  editing.value = confirming.value = needsReload.value = false
  busy.value = errorText.value = ''
}

function cancelPreview() {
  if (busy.value !== 'generate') return
  pending?.abort()
  pending = undefined
  busy.value = ''
}

function accept(data?: RetrospectiveDraft | null) {
  if (data && (data.ticketId !== props.ticketId || !data.sources?.length)) throw new Error()
  saved.value = data || undefined
  content.value = data ? { ...data } : undefined
  editing.value = false
  needsReload.value = false
}

async function run(action: 'load' | 'generate' | 'save' | 'publish' | 'retry') {
  if (busy.value || inactive) return
  const id = props.ticketId
  const request = new AbortController()
  pending = request
  busy.value = action
  errorText.value = ''
  const { signal } = request
  const draft = saved.value
  const value = content.value
  try {
    if (action === 'generate') {
      if (published.value || editing.value || needsReload.value) return
      const result = await previewTicketRetrospectiveApi(id, signal)
      if (signal.aborted) return
      if (result.ticketId !== id || !result.sources?.length) {
        errorText.value = '未找到可核对的处理记录，请刷新工单后重试。'
        return
      }
      content.value = result
      editing.value = !!draft
      return
    }
    let result: RetrospectiveDraft | null
    if (action === 'save') {
      if (!value || !valid.value || published.value || needsReload.value) return
      result = await saveRetrospectiveDraftApi(id, {
        version: draft?.version ?? 0, summary: value.summary.trim(), resolution: value.resolution.trim(),
        followUp: value.followUp.trim(), sourceIds: value.sources.map(source => source.id),
      }, signal)
    } else if (action === 'publish') {
      if (!draft || published.value || !canReview.value || editing.value || !confirming.value || needsReload.value) return
      confirming.value = false
      result = await publishRetrospectiveApi(id, draft.version, signal)
    } else {
      if (action === 'retry') {
        if (!canReview.value || !draft?.documentId || docState.value !== 'FAILED') return
        try {
          await retryKbDocumentApi(draft.documentId)
        } catch (error) {
          // 文档可能在另一页被删除或已领取，重新读取工单上的关联状态。
          const code = (error as { code?: number })?.code
          if (code !== 404 && code !== 409) throw error
        }
        if (signal.aborted) return
      }
      result = await getRetrospectiveDraftApi(id, signal)
    }
    if (!signal.aborted) accept(result)
  } catch (error) {
    if (signal.aborted) return
    const code = (error as { code?: number })?.code
    if (code === 403 || code === 404) clear()
    needsReload.value = code === 403 || code === 404 || (action !== 'generate' && code !== 400)
    errorText.value = code === 403 ? '当前账号权限已变化，请重新加载。'
      : code === 404 ? '找不到此工单，请刷新页面。'
      : code === 409 ? '记录已变化或缺少有效处理备注，请核对最新记录。'
      : action === 'generate' ? '暂时无法生成复盘，请稍后重试。'
      : code === 400 ? '请检查各段正文和引用后重试。'
      : '无法确认操作结果，请重新加载核对。'
  } finally {
    if (pending === request) {
      busy.value = ''
      pending = undefined
    }
  }
}

watch(canReview, allowed => { if (!allowed) confirming.value = false })
onMounted(() => run('load'))
onBeforeUnmount(clear)
onDeactivated(() => { inactive = true; clear() })
onActivated(() => {
  if (inactive) {
    inactive = false
    void run('load')
  }
})
</script>

<template>
  <a-card class="panel-card" title="AI 工单复盘" :bordered="false">
    <template #extra>
      <a-tag v-if="saved" :color="published ? 'green' : 'blue'">
        {{ published ? '已发布' : '草稿' }} · v{{ saved.version }}
      </a-tag>
    </template>
    <section class="review" :aria-busy="!!busy" aria-live="polite">
      <a-alert v-if="errorText" type="warning" show-icon :message="errorText" />
      <p v-if="busy === 'load'">正在读取复盘…</p>
      <p v-else-if="busy === 'generate'">正在整理本次处理记录，模型首次启动可能需要几分钟…</p>
      <template v-else-if="content">
        <a-typography-text type="secondary">
          <template v-if="editing">修改尚未保存。请核对正文和引用后保存草稿。</template>
          <template v-else-if="saved">
            {{ dayjs(saved.updatedAt).format('YYYY-MM-DD HH:mm:ss') }}
            {{ published ? '已发布到共享知识库' : '仅工单内可见' }}
            <template v-if="docState"> · {{ statusText[docState] }}</template>
          </template>
          <template v-else>预览尚未保存。请根据原始记录核对内容。</template>
        </a-typography-text>
        <div v-for="field in fields" :key="field.key">
          <h4>{{ field.label }}</h4>
          <a-textarea
v-if="editing" v-model:value="content[field.key]" :aria-label="field.label"
            :disabled="!!busy" :maxlength="1000" :auto-size="{ minRows: 2, maxRows: 5 }" />
          <p v-else>{{ content[field.key] }}</p>
        </div>
        <h4>引用的流转记录</h4>
        <ol>
          <li v-for="source in content.sources" :key="source.id">
            <a-typography-text type="secondary">
              {{ source.action === 'advance' ? '提交复核' : source.action === 'approve' ? '复核通过' : '关闭' }}
              · {{ dayjs(source.createdAt).format('YYYY-MM-DD HH:mm:ss') }} · #{{ source.id }}
            </a-typography-text>
            <p>{{ source.remark }}</p>
          </li>
        </ol>
      </template>
      <p v-else-if="!errorText">根据处理和关单备注生成复盘。保存草稿后，审核人可核对正文并发布到共享知识库。</p>
    </section>
    <a-space wrap class="actions" size="small">
      <a-button v-if="busy === 'generate'" @click="cancelPreview">停止等待</a-button>
      <a-button v-else-if="needsReload" :disabled="!!busy" @click="run('load')">
        {{ editing ? '放弃修改并重新加载' : '重新加载' }}
      </a-button>
      <template v-else-if="published">
        <a-button :disabled="!!busy" @click="run('load')">刷新状态</a-button>
        <a-button v-if="canReview && docState === 'FAILED'" :disabled="!!busy" @click="run('retry')">重试索引</a-button>
      </template>
      <template v-else-if="content">
        <a-button v-if="!editing" :disabled="!!busy" @click="editing = true">编辑正文</a-button>
        <a-button
v-if="editing || !saved" type="primary" :loading="busy === 'save'"
          :disabled="!!busy || !valid" @click="run('save')">保存草稿</a-button>
        <a-button v-if="editing && saved" :disabled="!!busy" @click="accept(saved)">取消修改</a-button>
        <a-button
v-if="!editing && saved && canReview" type="primary" :disabled="!!busy"
          @click="confirming = true">审核发布</a-button>
        <a-button v-if="!editing" :disabled="!!busy" @click="run('generate')">重新生成</a-button>
      </template>
      <a-button v-else type="primary" :disabled="!!busy" @click="run('generate')">
        {{ errorText ? '重试' : '生成预览' }}
      </a-button>
    </a-space>
    <a-modal
v-if="saved && canReview" v-model:open="confirming" title="确认发布到共享知识库"
      ok-text="确认发布" cancel-text="返回核对" @ok="run('publish')">
      <a-alert type="warning" message="以下三段正文将对知识库用户可见。处理结果可能包含原始备注，请先移除敏感信息。发布后工单内不可再编辑。" />
      <section v-for="field in fields" :key="field.key" class="review">
        <h4>{{ field.label }}</h4>
        <p>{{ saved[field.key] }}</p>
      </section>
    </a-modal>
  </a-card>
</template>

<style scoped>
.review { overflow-y: auto; overflow-wrap: anywhere; }
.review h4 { margin: 12px 0 4px; font-weight: 600; }
.review p { margin: 0 0 8px; white-space: pre-wrap; }
.review ol { padding-left: 20px; }
.actions { flex: none; margin-top: 12px; }
</style>
