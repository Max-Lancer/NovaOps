<script setup lang="ts">
import { computed } from 'vue'
import { PlusOutlined } from '@ant-design/icons-vue'
import { message } from 'ant-design-vue'
import { Conversations } from 'vue-element-plus-x'
import type { ConversationItem } from 'vue-element-plus-x/types/Conversations'
import { useChatStore } from '@/store/chat'
import type { ConversationDto } from '@/types/agent'

const emit = defineEmits<{ selected: [] }>()
const store = useChatStore()
const conversationItems = computed<Array<ConversationItem<ConversationDto>>>(() =>
  store.conversations.map((item) => ({ ...item, label: item.title, disabled: store.conversationBusy })),
)

const openConversation = async (item: ConversationItem<ConversationDto>) => {
  try {
    if (await store.openConversation(item.id)) emit('selected')
  } catch (error) {
    message.error((error as Error).message || '对话记录加载失败')
  }
}

const startConversation = () => {
  if (store.newConversation()) emit('selected')
}
</script>

<template>
  <aside class="conversation-rail" aria-label="对话记录">
    <div class="rail-head">
      <h2>对话记录</h2>
      <a-button type="primary" shape="circle" aria-label="新建会话" :disabled="store.conversationBusy" @click="startConversation">
        <PlusOutlined />
      </a-button>
    </div>
    <Conversations
      v-if="conversationItems.length"
      :active="store.conversationId"
      class="conversation-list"
      :items="conversationItems"
      row-key="id"
      label-key="title"
      :show-built-in-menu="false"
      :items-active-style="{ background: 'color-mix(in srgb, var(--nova-primary) 12%, transparent)', color: 'var(--nova-primary)' }"
      @change="openConversation"
    />
    <div v-else class="rail-empty">尚无历史会话</div>
  </aside>
</template>

<style scoped>
.conversation-rail {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  min-width: 0;
  min-height: 0;
  background: var(--nova-surface-elevated);
}
.rail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 18px;
  border-bottom: 1px solid var(--nova-border);
}
.rail-head h2 {
  margin: 0;
  color: var(--nova-text);
  font-size: 16px;
}
.conversation-list {
  min-height: 0;
  padding: 10px 8px;
  overflow: auto;
}
.conversation-list :deep(.el-conversations-item) {
  border-radius: 9px;
  color: var(--nova-text);
}
.rail-empty {
  padding: 18px;
  color: var(--nova-text-secondary);
  font-size: 13px;
  text-align: center;
}
</style>
