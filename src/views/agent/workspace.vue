<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { AGENT_CHAT, AGENT_CONSOLE, AGENT_TASKS } from '@/router/agentRoutes'
import { usePermissionStore } from '@/store/permission'

defineOptions({ name: 'AgentWorkspace' })

const route = useRoute()
const router = useRouter()
const permissionStore = usePermissionStore()
const hasPendingConfirmation = ref(false)
const canChat = computed(() => permissionStore.hasPermission('agent:chat'))
const canRunTasks = computed(() => permissionStore.hasPermission('agent:task'))
const inTaskCenter = computed(() => route.name === 'AgentTasks')
const activeTab = computed(() => {
  if (route.name === 'AgentChat') return AGENT_CHAT
  if (route.name === 'AgentConsole' || inTaskCenter.value) return AGENT_CONSOLE
  return undefined
})

const switchTab = (key: string | number) => {
  void router.push(String(key))
}
</script>

<template>
  <section class="agent-shell" aria-label="AI 助手">
    <RouterView v-slot="{ Component }">
      <a-tabs
        class="workspace-tabs"
        :active-key="activeTab"
        :animated="false"
        :destroy-inactive-tab-pane="false"
        @change="switchTab"
      >
        <template v-if="canRunTasks && activeTab === AGENT_CONSOLE" #rightExtra>
          <RouterLink class="workspace-link" :to="inTaskCenter ? AGENT_CONSOLE : AGENT_TASKS">
            {{ inTaskCenter ? '返回工作台' : '任务中心' }}
          </RouterLink>
        </template>

        <a-tab-pane v-if="canChat" :key="AGENT_CHAT" tab="AI 问答">
          <KeepAlive>
            <component :is="Component" v-if="activeTab === AGENT_CHAT" :key="route.name" />
          </KeepAlive>
        </a-tab-pane>
        <a-tab-pane v-if="canRunTasks" :key="AGENT_CONSOLE">
          <template #tab>
            <span class="workbench-label">
              Agent 工作台
              <span v-if="hasPendingConfirmation" class="pending-label">待确认</span>
            </span>
          </template>
          <KeepAlive>
            <component
              :is="Component"
              v-if="activeTab === AGENT_CONSOLE"
              :key="route.name"
              @pending-confirmation-change="hasPendingConfirmation = $event"
            />
          </KeepAlive>
        </a-tab-pane>
      </a-tabs>
    </RouterView>
  </section>
</template>

<style scoped>
.agent-shell {
  min-width: 0;
}
.workspace-tabs :deep(.ant-tabs-nav) {
  margin: 0 0 12px;
  padding-inline: 16px;
  border-radius: 8px;
  background: var(--nova-surface);
}
.workspace-tabs :deep(.ant-tabs-content-holder),
.workspace-tabs :deep(.ant-tabs-tabpane) {
  min-width: 0;
}
.workbench-label {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.pending-label {
  padding: 1px 6px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--ant-color-warning, #d48806) 14%, var(--nova-surface));
  color: var(--nova-text);
  font-size: 12px;
}
.workspace-link {
  margin-inline-start: 12px;
  color: var(--nova-primary);
  white-space: nowrap;
}
@media (max-width: 600px) {
  .workspace-tabs :deep(.ant-tabs-nav) {
    padding-inline: 8px;
  }
  .workspace-tabs :deep(.ant-tabs-tab + .ant-tabs-tab) {
    margin-inline-start: 14px;
  }
}
</style>
