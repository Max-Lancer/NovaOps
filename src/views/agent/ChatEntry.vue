<script setup lang="ts">
import { ref, shallowRef, type Component } from 'vue'
import { withChatUiStyles } from '@/utils/chatUi'

// 导航先完成，资源就绪后再挂载问答页，避免加载失败时消费路由中的提问。
const chatPage = shallowRef<Component>()
const loading = ref(false)
const loadChat = async () => {
  if (loading.value || chatPage.value) return
  loading.value = true
  try {
    const page = await withChatUiStyles(() => import('./chat.vue'))
    chatPage.value = page.default
  } catch {
    // 保留当前路由和查询参数，允许原地重试。
  } finally {
    loading.value = false
  }
}

void loadChat()
</script>

<template>
  <component :is="chatPage" v-if="chatPage" />
  <div v-else class="chat-entry">
    <span v-if="loading" role="status">正在加载问答…</span>
    <template v-else>
      <span role="alert">问答加载失败，请检查网络后重试。</span>
      <a-button @click="loadChat">重新加载</a-button>
    </template>
  </div>
</template>

<style scoped>
.chat-entry {
  display: grid;
  justify-items: center;
  gap: 12px;
  padding: 48px 16px;
  color: var(--nova-text);
}
</style>
