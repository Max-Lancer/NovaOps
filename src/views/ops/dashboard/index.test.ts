import { mount } from '@vue/test-utils'
import { h, KeepAlive, nextTick, ref } from 'vue'
import { expect, it, vi } from 'vitest'
import Dashboard from './index.vue'

const metrics = vi.hoisted(() => vi.fn(() => new Promise(() => {})))
vi.mock('@/api/dashboard', () => ({ getDashboardMetricsApi: metrics }))
vi.mock('@/store/auth', () => ({ useAuthStore: () => ({ permissions: ['ticket:view'] }) }))
vi.mock('@/store/theme', () => ({ useThemeStore: () => ({}) }))

it('requests metrics once on initial mount and once when returning to a cached dashboard', async () => {
  const visible = ref(true)
  const wrapper = mount({
    render: () => h(KeepAlive, () => visible.value ? h(Dashboard) : null),
  }, {
    global: {
      stubs: {
        ACard: true, AAlert: true, ARow: true, ACol: true, ASpace: true, ASpin: true,
        ATypographyTitle: true, ATypographyParagraph: true, ARangePicker: true,
        AButton: true, AStatistic: true, RouterLink: true,
      },
    },
  })
  expect(metrics).toHaveBeenCalledTimes(1)
  visible.value = false
  await nextTick()
  visible.value = true
  await nextTick()
  expect(metrics).toHaveBeenCalledTimes(2)
  wrapper.unmount()
})
