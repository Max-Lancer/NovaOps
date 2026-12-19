import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ChatFloatWidget from './ChatFloatWidget.vue'

const loadConversations = vi.hoisted(() => vi.fn())
const withStyles = vi.hoisted(() => vi.fn((loader: () => Promise<unknown>) => loader()))
vi.mock('@/utils/chatUi', () => ({
  withChatUiStyles: withStyles,
  prefetchChatUi: vi.fn(),
}))
vi.mock('@/store/chat', () => ({
  useChatStore: () => ({ loadConversations, conversations: [], conversationBusy: false }),
}))
vi.mock('@/store/permission', () => ({ usePermissionStore: () => ({ hasPermission: () => true }) }))
vi.mock('vue-router', () => ({
  useRoute: () => ({ matched: [] }),
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock('@/components/agent/ChatCore.vue', () => ({
  __esModule: true,
  default: { template: '<div data-testid="chat-core">共享问答</div>' },
}))

function setViewport(width: number, height: number) {
  vi.stubGlobal('innerWidth', width)
  vi.stubGlobal('innerHeight', height)
  window.dispatchEvent(new Event('resize'))
}

function mountWidget() {
  const wrapper = mount(ChatFloatWidget, {
    global: { stubs: { ATooltip: { template: '<div><slot /></div>' }, ASpin: true } },
  })
  const launcher = wrapper.get<HTMLButtonElement>('.chat-float-btn')
  const root = wrapper.get<HTMLElement>('.chat-float-container')
  vi.spyOn(launcher.element, 'getBoundingClientRect').mockImplementation(() => new DOMRect(
    Number.parseFloat(root.element.style.left),
    Number.parseFloat(root.element.style.top),
    Number.parseFloat(root.element.style.width), 48,
  ))
  function pointer(name: string, x: number, y: number, pointerType = 'mouse') {
    const event = new MouseEvent(name, { bubbles: true, clientX: x, clientY: y, button: 0 })
    Object.defineProperties(event, {
      pointerId: { value: 1 },
      pointerType: { value: pointerType },
      isPrimary: { value: true },
    })
    launcher.element.dispatchEvent(event)
  }
  async function drag(x: number, y: number) {
    const bounds = launcher.element.getBoundingClientRect()
    pointer('pointerdown', bounds.left + bounds.width / 2, bounds.top + bounds.height / 2)
    pointer('pointermove', x, y)
    pointer('pointerup', x, y)
    await flushPromises()
  }
  async function click(detail = 0) {
    launcher.element.dispatchEvent(new MouseEvent('click', { bubbles: true, detail }))
    await flushPromises()
  }
  return { wrapper, launcher, root, pointer, drag, click }
}

beforeEach(() => {
  localStorage.clear()
  setViewport(1280, 800)
  loadConversations.mockResolvedValue(undefined)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('floating AI assistant', () => {
  it('allows retrying a failed chat load without closing the panel', async () => {
    withStyles.mockRejectedValueOnce(new Error('offline'))
    const { wrapper, click } = mountWidget()
    await click()
    await wrapper.get('.chat-load-state button').trigger('click')
    await vi.dynamicImportSettled()
    await flushPromises()
    expect(wrapper.get('[data-testid="chat-core"]').isVisible()).toBe(true)
    wrapper.unmount()
  })

  it('docks to both edges and ignores the click emitted at the end of a drag', async () => {
    const { wrapper, launcher, root, drag, click } = mountWidget()

    await drag(0, 240)
    expect(root.classes()).toContain('is-docked-left')
    expect(root.element.style.left).toBe('0px')
    expect(launcher.text()).not.toContain('AI 助手')
    await click(1)
    expect(launcher.attributes('aria-expanded')).toBe('false')

    await click()
    await flushPromises()
    expect(wrapper.get('[data-testid="chat-core"]').isVisible()).toBe(true)
    const chat = wrapper.get('[data-testid="chat-core"]').element

    await drag(1279, 500)
    expect(root.classes()).toContain('is-docked-right')
    expect(root.element.style.left).toBe('1236px')
    expect(launcher.attributes('aria-expanded')).toBe('false')
    await click()
    expect(wrapper.get('[data-testid="chat-core"]').element).toBe(chat)
    expect(wrapper.get('[data-testid="chat-core"]').isVisible()).toBe(true)
    wrapper.unmount()
  })

  it('restores the last dock position and can be pulled back into the page', async () => {
    const first = mountWidget()
    await first.drag(0, 425)
    first.wrapper.unmount()

    const { wrapper, launcher, root, drag } = mountWidget()
    expect(root.classes()).toContain('is-docked-left')
    await drag(440, 330)
    expect(root.classes()).not.toContain('is-docked-left')
    expect(Number.parseFloat(root.element.style.left)).toBeGreaterThan(300)
    expect(launcher.text()).toContain('AI 助手')
    wrapper.unmount()
  })

  it('keeps a docked panel within a narrow resized viewport', async () => {
    const { wrapper, root, drag, click } = mountWidget()
    await drag(1279, 400)
    setViewport(360, 540)
    await click()
    await flushPromises()
    const panel = wrapper.get<HTMLElement>('.chat-widget-panel').element
    const left = Number.parseFloat(root.element.style.left) + Number.parseFloat(panel.style.left)
    const top = Number.parseFloat(root.element.style.top) + Number.parseFloat(panel.style.top)
    expect(left).toBeGreaterThanOrEqual(0)
    expect(left + Number.parseFloat(panel.style.width)).toBeLessThanOrEqual(360)
    expect(top).toBeGreaterThanOrEqual(0)
    expect(top + Number.parseFloat(panel.style.height)).toBeLessThanOrEqual(540)
    wrapper.unmount()
  })

  it('opens from a touch tap and suppresses a duplicate synthetic click', async () => {
    const { wrapper, launcher, pointer, click } = mountWidget()
    const bounds = launcher.element.getBoundingClientRect()
    pointer('pointerdown', bounds.left + 20, bounds.top + 20, 'touch')
    pointer('pointerup', bounds.left + 20, bounds.top + 20, 'touch')
    await flushPromises()
    expect(launcher.attributes('aria-expanded')).toBe('true')

    await click(1)
    expect(launcher.attributes('aria-expanded')).toBe('true')
    wrapper.unmount()
  })

  it('keeps a small pointer movement clickable and supports docking from the keyboard', async () => {
    const { wrapper, launcher, root, pointer, click } = mountWidget()
    const bounds = launcher.element.getBoundingClientRect()
    pointer('pointerdown', bounds.left + 20, bounds.top + 20)
    pointer('pointermove', bounds.left + 22, bounds.top + 21)
    pointer('pointerup', bounds.left + 22, bounds.top + 21)
    await click(1)
    expect(launcher.attributes('aria-expanded')).toBe('true')

    await launcher.trigger('keydown', { key: 'ArrowLeft', altKey: true })
    expect(root.classes()).toContain('is-docked-left')
    expect(launcher.attributes('aria-expanded')).toBe('false')
    await launcher.trigger('keydown', { key: 'Home', altKey: true })
    expect(root.classes()).not.toContain('is-docked-left')
    wrapper.unmount()
  })
})
