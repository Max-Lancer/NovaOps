<script setup lang="ts">
import { computed, onUnmounted } from 'vue'
import { ConfigProvider } from 'ant-design-vue'
import { useThemeStore } from '@/store/theme'
import { buildNovaTheme } from '@/styles/novaTheme'

const themeStore = useThemeStore()
// 在首次渲染前同步应用一次主题，保证 ConfigProvider 读到的是当前模式的 --nova-* 变量
themeStore.initialize()
const themeConfig = computed(() => buildNovaTheme(themeStore.resolvedMode, themeStore.primaryColor))

onUnmounted(themeStore.dispose)
</script>

<template>
  <ConfigProvider :theme="themeConfig">
    <RouterView />
  </ConfigProvider>
</template>
