<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import dayjs from 'dayjs'
import {
  getTicketMessages, markTicketMessagesRead, sendTicketMessage,
  type TicketMessage, type TicketMessageDraft,
} from '@/api/ticketMessages'
import { useTicketMessageUpdates } from '@/views/ticket/useTicketMessageUpdates'
import { getAuthSessionVersion } from '@/utils/request/token'

const props = defineProps<{ ticketId: string; viewerId: string }>()
const emit = defineEmits<{ close: [] }>()
const messages = ref<TicketMessage[]>([])
const scrollbox = ref<HTMLElement>()
const content = ref('')
const busy = ref(false)
const sending = ref(false)
const canSend = ref(false)
const moreHistory = ref(false)
const error = ref('')
const ready = ref(false)
const controller = new AbortController()
const sessionVersion = getAuthSessionVersion()
let failedDraft: TicketMessageDraft | undefined
let markedId = -1
let markingId = -1
let refreshQueued = false

const isCurrent = () => !controller.signal.aborted && sessionVersion === getAuthSessionVersion()
const atLatest = () => !scrollbox.value ||
  scrollbox.value.scrollHeight - scrollbox.value.scrollTop - scrollbox.value.clientHeight < 35

const setError = (reason: unknown) => {
  if (!isCurrent()) return
  error.value = reason instanceof Error ? reason.message : '工单沟通暂不可用'
  if (reason instanceof Error && 'code' in reason && reason.code === 404) {
    messages.value = []
    content.value = ''
    failedDraft = undefined
    canSend.value = false
    moreHistory.value = false
    ready.value = false
  }
}

const markDisplayed = async () => {
  if (!isCurrent() || !ready.value || document.hidden || !atLatest()) return
  const lastId = messages.value[messages.value.length - 1]?.id ?? 0
  if (lastId <= markedId || lastId <= markingId) return
  markingId = lastId
  try {
    await markTicketMessagesRead(props.ticketId, lastId, controller.signal)
    if (isCurrent()) markedId = Math.max(markedId, lastId)
  } catch (reason) {
    setError(reason)
  } finally {
    if (markingId === lastId) markingId = -1
  }
}

const moveToLatest = async () => {
  await nextTick()
  if (scrollbox.value) scrollbox.value.scrollTop = scrollbox.value.scrollHeight
  await markDisplayed()
}

const load = async (mode: 'latest' | 'older' | 'catch-up' = 'latest') => {
  if (!isCurrent()) return
  if (busy.value) {
    if (mode === 'catch-up') refreshQueued = true
    return
  }
  busy.value = true
  error.value = ''
  try {
    const catchUp = mode === 'catch-up' && ready.value
    const shouldScroll = !catchUp || atLatest()
    if (catchUp) {
      let more = false
      do {
        const afterId = messages.value[messages.value.length - 1]?.id ?? 0
        const page = await getTicketMessages(props.ticketId, { afterId }, controller.signal)
        if (!isCurrent()) return
        canSend.value = page.canSend
        const added = page.messages.filter((message) => message.id > afterId)
        messages.value = [...messages.value, ...added]
        more = page.hasMore && added.length > 0
      } while (more)
    } else {
      const beforeId = mode === 'older' ? messages.value[0]?.id : undefined
      const height = scrollbox.value?.scrollHeight ?? 0
      const top = scrollbox.value?.scrollTop ?? 0
      const page = await getTicketMessages(props.ticketId, { beforeId }, controller.signal)
      if (!isCurrent()) return
      canSend.value = page.canSend
      moreHistory.value = page.hasMore
      ready.value = true
      if (mode === 'older') {
        messages.value = [...page.messages, ...messages.value]
        await nextTick()
        if (scrollbox.value) scrollbox.value.scrollTop = top + scrollbox.value.scrollHeight - height
        return
      }
      messages.value = page.messages
    }
    if (shouldScroll) await moveToLatest()
  } catch (reason) {
    setError(reason)
  } finally {
    busy.value = false
    if (refreshQueued) {
      refreshQueued = false
      void load('catch-up')
    }
  }
}

const submit = async () => {
  const text = content.value.trim()
  if (!text || !canSend.value || busy.value || sending.value || !isCurrent()) return
  error.value = ''
  sending.value = true
  try {
    const draft = failedDraft?.content === text ? failedDraft : { clientMessageId: crypto.randomUUID(), content: text }
    failedDraft = draft
    await sendTicketMessage(props.ticketId, draft, controller.signal)
    if (!isCurrent()) return
    failedDraft = undefined
    content.value = ''
    await load('catch-up')
  } catch (reason) {
    setError(reason)
  } finally {
    sending.value = false
  }
}

watch(() => props.viewerId, () => {
  controller.abort()
  messages.value = []
  content.value = ''
  emit('close')
})
onMounted(() => { void load() })
useTicketMessageUpdates(() => props.viewerId, () => { void load('catch-up') })
onUnmounted(() => { controller.abort() })
</script>

<template>
  <a-drawer
    open title="工单沟通" width="min(100vw, 520px)" :root-style="{ zIndex: 1100 }"
    :body-style="{ padding: '16px 20px', display: 'flex', flexDirection: 'column' }"
    @close="emit('close')"
  >
    <template #extra>
      <a-button type="link" :loading="busy" @click="load('catch-up')">刷新</a-button>
    </template>
    <a-alert v-if="error" class="conversation-error" :message="error" type="warning" show-icon />
    <div ref="scrollbox" class="conversation-history" aria-label="沟通记录" @scroll.passive="markDisplayed">
      <a-button v-if="moreHistory" type="link" class="older-messages" :loading="busy" @click="load('older')">
        查看更早消息
      </a-button>
      <a-empty v-if="ready && !messages.length" description="还没有消息" />
      <ol class="message-list" aria-live="polite">
        <li
          v-for="item in messages" :key="item.id" class="message"
          :class="{ 'message-mine': item.authorId === viewerId }"
        >
          <div class="message-meta">
            <span>{{ item.authorId === viewerId ? '我' : item.authorName || '工单参与人' }}</span>
            <time :datetime="item.createdAt">{{ dayjs(item.createdAt).format('MM-DD HH:mm') }}</time>
          </div>
          <p class="message-body">{{ item.content }}</p>
        </li>
      </ol>
    </div>
    <form v-if="canSend" class="conversation-compose" @submit.prevent="submit">
      <a-textarea
        v-model:value="content" aria-label="消息内容" :rows="3" :maxlength="2000"
        :disabled="sending" placeholder="补充故障现象、错误码或处理进展"
      />
      <a-button type="primary" html-type="submit" :loading="sending" :disabled="busy || !content.trim()">
        发送
      </a-button>
    </form>
    <p v-else-if="ready" class="read-only">工单已完成，沟通记录可查看。</p>
  </a-drawer>
</template>

<style scoped>
.conversation-error { margin-bottom: 12px; }
.conversation-history { flex: 1; min-height: 0; overflow: auto; }
.older-messages { display: block; margin: 0 auto 8px; }
.message-list { display: grid; gap: 16px; margin: 0; padding: 0 2px 16px; list-style: none; }
.message { max-width: 85%; justify-self: start; min-width: 0; }
.message-mine { justify-self: end; }
.message-meta { display: flex; gap: 8px; flex-wrap: wrap; color: var(--nova-text-secondary); font-size: 12px; }
.message-mine .message-meta { justify-content: end; }
.message-body {
  margin: 4px 0 0; padding: 9px 12px; border: 1px solid var(--ant-color-border-secondary, #e5e7eb);
  border-radius: 8px; white-space: pre-wrap; overflow-wrap: anywhere;
}
.message-mine .message-body { border-color: #91caff; background: rgba(22, 119, 255, .09); }
.conversation-compose { display: grid; gap: 8px; padding-top: 12px; border-top: 1px solid var(--ant-color-border-secondary, #e5e7eb); }
.conversation-compose button { justify-self: end; }
.read-only { margin: 0; padding-top: 12px; color: var(--nova-text-secondary); }
</style>
