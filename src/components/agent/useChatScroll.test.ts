import { enableAutoUnmount, mount } from '@vue/test-utils'
import { defineComponent, nextTick } from 'vue'
import { afterEach, describe, expect, it } from 'vitest'
import { useChatScroll } from './useChatScroll'

enableAutoUnmount(afterEach)

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = []
  readonly callback: ResizeObserverCallback
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback
    FakeResizeObserver.instances.push(this)
  }
  observe() {}
  disconnect() {}
  trigger() {
    this.callback([], this as unknown as ResizeObserver)
  }
}

const mountScroll = async () => {
  FakeResizeObserver.instances = []
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    writable: true,
    value: FakeResizeObserver,
  })

  const viewport = document.createElement('div')
  viewport.className = 'elx-bubble-list__list'
  Object.defineProperties(viewport, {
    clientHeight: { configurable: true, get: () => 200 },
    scrollHeight: { configurable: true, get: () => 800 },
    scrollTop: { configurable: true, writable: true, value: 600 },
  })
  const root = document.createElement('div')
  root.append(viewport)

  let scrollApi!: ReturnType<typeof useChatScroll>
  const wrapper = mount(defineComponent({
    setup() {
      scrollApi = useChatScroll()
      return () => null
    },
  }))
  scrollApi.bubbleListRef.value = {
    $el: root,
    scrollToBottom: (smooth?: boolean) => {
      viewport.scrollTop = viewport.scrollHeight - viewport.clientHeight
      void smooth
    },
  }
  await nextTick()
  return { wrapper, viewport, scrollApi }
}

describe('useChatScroll', () => {
  const originalResizeObserver = globalThis.ResizeObserver
  afterEach(() => {
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      writable: true,
      value: originalResizeObserver,
    })
  })

  it('keeps following while the reader stays near the bottom', async () => {
    const { viewport, scrollApi } = await mountScroll()
    expect(scrollApi.managed.value).toBe(true)
    viewport.scrollTop = 600
    viewport.dispatchEvent(new Event('scroll'))
    Object.defineProperty(viewport, 'scrollHeight', { configurable: true, get: () => 920 })
    FakeResizeObserver.instances[0]!.trigger()
    expect(viewport.scrollTop).toBe(720)
    expect(scrollApi.following.value).toBe(true)
  })

  it('keeps following when virtual rows grow faster than the scroll offset', async () => {
    const { viewport, scrollApi } = await mountScroll()
    Object.defineProperty(viewport, 'scrollHeight', { configurable: true, get: () => 1152 })
    viewport.scrollTop = 670
    viewport.dispatchEvent(new Event('scroll'))
    expect(scrollApi.following.value).toBe(true)
    FakeResizeObserver.instances[0]!.trigger()
    expect(viewport.scrollTop).toBe(952)
  })

  it('honors an upward scroll before the resize callback and waits for the reader to return', async () => {
    const { viewport, scrollApi } = await mountScroll()
    viewport.scrollTop = 350
    Object.defineProperty(viewport, 'scrollHeight', { configurable: true, get: () => 1152 })
    FakeResizeObserver.instances[0]!.trigger()
    expect(viewport.scrollTop).toBe(350)
    expect(scrollApi.following.value).toBe(false)
    viewport.scrollTop = 550
    viewport.dispatchEvent(new Event('scroll'))
    expect(scrollApi.following.value).toBe(false)
    viewport.scrollTop = 940
    viewport.dispatchEvent(new Event('scroll'))
    expect(scrollApi.following.value).toBe(true)
  })

  it('does not steal scroll after the reader moves up', async () => {
    const { viewport, scrollApi } = await mountScroll()
    viewport.scrollTop = 240
    viewport.dispatchEvent(new Event('scroll'))
    expect(scrollApi.following.value).toBe(false)
    Object.defineProperty(viewport, 'scrollHeight', { configurable: true, get: () => 960 })
    FakeResizeObserver.instances[0]!.trigger()
    expect(viewport.scrollTop).toBe(240)
    scrollApi.jumpToLatest()
    expect(scrollApi.following.value).toBe(true)
    expect(viewport.scrollTop).toBe(760)
  })
})
