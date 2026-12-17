<script setup lang="ts">
import { onDeactivated, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import ChatCore from '@/components/agent/ChatCore.vue'
import ConversationHistory from '@/components/agent/ConversationHistory.vue'
import { useChat } from '@/composables/useChat'
import { AGENT_CHAT } from '@/router/agentRoutes'
import { useChatStore } from '@/store/chat'

defineOptions({ name: 'AgentChat' })

const route = useRoute()
const router = useRouter()
const store = useChatStore()
const historyOpen = ref(false)
const { send } = useChat()

const questionFromRoute = () => {
  if (route.path !== AGENT_CHAT) return ''
  const value = route.query.q
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value[0] || ''
  return ''
}

watch(
  questionFromRoute,
  (question) => {
    const text = question.trim()
    if (!text) return
    const nextQuery = { ...route.query }
    delete nextQuery.q
    void router.replace({ path: route.path, query: nextQuery })
    void send(text)
  },
  { immediate: true },
)

onMounted(() => {
  store.loadConversations().catch(() => {})
})
onDeactivated(() => { historyOpen.value = false })
</script>

<template>
  <section class="agent-workspace">
    <ConversationHistory class="desktop-history" />
    <main class="chat-panel">
      <header class="chat-head">
        <div><strong>NovaOps 企业知识助手</strong><span>知识库回答附原文引用</span></div>
        <a-button class="mobile-history-button" size="small" @click="historyOpen = true">对话记录</a-button>
      </header>
      <ChatCore />
    </main>
    <a-drawer
      v-model:open="historyOpen"
      title="历史会话"
      placement="left"
      width="min(340px, 100vw)"
      :body-style="{ display: 'grid', padding: 0 }"
      destroy-on-close
    >
      <ConversationHistory @selected="historyOpen = false" />
    </a-drawer>
  </section>
</template>

<style scoped>
.agent-workspace{display:grid;grid-template-columns:280px minmax(0,1fr);height:calc(100dvh - 232px);min-height:420px;overflow:hidden;border:1px solid var(--nova-border);border-radius:var(--nova-radius-xl);background:var(--nova-surface);box-shadow:var(--nova-shadow-md)}
.desktop-history{border-right:1px solid var(--nova-border)}
.chat-panel{display:grid;grid-template-rows:auto minmax(0,1fr);min-width:0;min-height:0}
.chat-head{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:14px 20px;border-bottom:1px solid var(--nova-border);background:var(--nova-surface)}
.chat-head>div{display:grid;gap:3px}.chat-head strong{color:var(--nova-text);font-size:15px}.chat-head span{color:var(--nova-text-secondary);font-size:12px}
.mobile-history-button{display:none}
@media(max-width:800px){.agent-workspace{grid-template-columns:minmax(0,1fr)}.desktop-history{display:none}.chat-head{padding:12px 14px}.chat-head>div span{display:none!important}.mobile-history-button{display:inline-flex}}
</style>
