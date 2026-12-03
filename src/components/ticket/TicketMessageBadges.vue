<script setup lang="ts">
import type { TicketMessageSummary } from '@/api/ticketMessages'

defineProps<{ summary?: TicketMessageSummary }>()
</script>

<template>
  <a-space v-if="summary?.handoffPending || summary?.unreadCount" size="small">
    <a-tag v-if="summary.handoffPending" color="gold">待接手</a-tag>
    <a-tag v-if="summary.unreadCount > 0" color="blue">{{ summary.unreadCount }} 条未读</a-tag>
  </a-space>
</template>
