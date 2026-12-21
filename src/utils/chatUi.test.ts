import { expect, it, vi } from 'vitest'
import { prefetchChatUi, withChatUiStyles } from './chatUi'

// Vitest 默认将 CSS 模块替换为空字符串，这里模拟两个独立的构建产物。
vi.mock('element-plus/dist/index.css?url', () => ({ default: '/element.css' }))
vi.mock('vue-element-plus-x/styles/index.css?url', () => ({ default: '/chat.css' }))
vi.mock('@/components/agent/ChatCore.vue', () => ({ default: {} }))

it('shares preloaded styles and retries only the failed stylesheet before rendering', async () => {
  const links = () => Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'))
  expect(links()).toHaveLength(0)
  prefetchChatUi()
  prefetchChatUi()
  expect(links()).toHaveLength(2)
  const [first, second] = links()
  // 只等待本次样式加载的结果，避免依赖其他异步模块的加载时机。
  const initial = withChatUiStyles(async () => 'chat')
  first!.dispatchEvent(new Event('load'))
  second!.dispatchEvent(new Event('error'))
  await expect(initial).rejects.toThrow('问答样式加载失败')
  expect(links()).toEqual([first])

  const render = vi.fn()
  const ready = withChatUiStyles(async () => 'chat').then(render)
  expect(links()).toHaveLength(2)
  expect(links()[1]!.href).toBe(second!.href)
  await Promise.resolve()
  expect(render).not.toHaveBeenCalled()
  links()[1]!.dispatchEvent(new Event('load'))
  await ready
  expect(render).toHaveBeenCalledWith('chat')
  links().forEach(link => link.remove())
})
