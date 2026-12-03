import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, expect, it, vi } from 'vitest'
import { getTicketMessages, markTicketMessagesRead, sendTicketMessage, streamTicketMessageEvents } from '@/api/ticketMessages'
import { advanceAuthSession } from '@/utils/request/token'
import TicketConversation from './TicketConversation.vue'

vi.mock('@/api/ticketMessages', () => ({
  getTicketMessages: vi.fn(),
  markTicketMessagesRead: vi.fn(),
  sendTicketMessage: vi.fn(),
  streamTicketMessageEvents: vi.fn(),
}))

const oldMessage = {
  id: 5, authorId: 'reporter', authorName: '报修人', content: '客户端出现 E806',
  createdAt: '2026-12-03T08:00:00+08:00',
}

const view = () => mount(TicketConversation, {
  props: { ticketId: 'ticket-1', viewerId: 'operator' },
  global: { stubs: {
    ADrawer: { template: '<div><slot name="extra" /><slot /></div>' },
    AButton: { template: '<button><slot /></button>' },
    AAlert: { props: ['message'], template: '<p>{{ message }}</p>' },
    AEmpty: true,
    ATextarea: {
      props: ['value'],
      emits: ['update:value'],
      template: '<textarea :value="value" @input="$emit(\'update:value\', $event.target.value)" />',
    },
  } },
})

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(streamTicketMessageEvents).mockImplementation((_onEvent, signal) => new Promise<void>((done) => {
    signal.addEventListener('abort', () => done(), { once: true })
  }))
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  vi.mocked(getTicketMessages).mockResolvedValue({ messages: [oldMessage], canSend: true, hasMore: false })
  vi.mocked(markTicketMessagesRead).mockResolvedValue(undefined)
})

it('reuses the same idempotency key after a send response is lost', async () => {
  vi.mocked(sendTicketMessage).mockRejectedValueOnce(new Error('连接中断'))
    .mockResolvedValueOnce({ ...oldMessage, id: 7, content: '已收到' })
  const wrapper = view()
  await flushPromises()
  expect(wrapper.text()).toContain(oldMessage.content)
  expect(markTicketMessagesRead).toHaveBeenCalledWith('ticket-1', oldMessage.id, expect.any(AbortSignal))

  await wrapper.get('textarea').setValue('已收到')
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(wrapper.text()).toContain('连接中断')
  await wrapper.get('form').trigger('submit')
  await flushPromises()

  const calls = vi.mocked(sendTicketMessage).mock.calls
  expect(calls[0]?.[1]).toEqual(calls[1]?.[1])
  wrapper.unmount()
})

it('clears the old conversation when the server revokes access', async () => {
  const wrapper = view()
  await flushPromises()
  vi.mocked(getTicketMessages).mockRejectedValueOnce(Object.assign(new Error('工单沟通不存在'), { code: 404 }))
  await wrapper.findAll('button').find((button) => button.text() === '刷新')!.trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('工单沟通不存在')
  expect(wrapper.text()).not.toContain(oldMessage.content)
  expect(wrapper.find('textarea').exists()).toBe(false)
  wrapper.unmount()
})

it('uses the last persisted id to recover omitted and duplicate notifications', async () => {
  const wrapper = view()
  await flushPromises()
  const [notify, signal] = vi.mocked(streamTicketMessageEvents).mock.calls[0]!
  const next = { ...oldMessage, id: 8, content: '第一条漏掉的更新' }
  const last = { ...oldMessage, id: 10, content: '第二条漏掉的更新' }
  vi.mocked(getTicketMessages)
    .mockResolvedValueOnce({ messages: [next], canSend: true, hasMore: true })
    .mockResolvedValueOnce({ messages: [last], canSend: true, hasMore: false })
    .mockResolvedValue({ messages: [], canSend: true, hasMore: false })
  window.dispatchEvent(new Event('focus'))
  await flushPromises()
  notify('updated')
  notify('updated')
  await flushPromises()
  expect(getTicketMessages).toHaveBeenCalledWith('ticket-1', { afterId: 5 }, expect.any(AbortSignal))
  expect(getTicketMessages).toHaveBeenCalledWith('ticket-1', { afterId: 8 }, expect.any(AbortSignal))
  expect(getTicketMessages).toHaveBeenCalledWith('ticket-1', { afterId: 10 }, expect.any(AbortSignal))
  expect(wrapper.findAll('li').map((item) => item.get('p').text()))
    .toEqual([oldMessage.content, next.content, last.content])
  wrapper.unmount()
  expect(signal.aborted).toBe(true)
})

it('discards a response that arrives after the login session changed', async () => {
  let resolve!: (value: Awaited<ReturnType<typeof getTicketMessages>>) => void
  vi.mocked(getTicketMessages).mockImplementationOnce(() => new Promise((done) => { resolve = done }))
  const wrapper = view()
  advanceAuthSession()
  resolve({ messages: [oldMessage], canSend: true, hasMore: false })
  await flushPromises()
  expect(wrapper.text()).not.toContain(oldMessage.content)
  expect(markTicketMessagesRead).not.toHaveBeenCalled()
  wrapper.unmount()
})
