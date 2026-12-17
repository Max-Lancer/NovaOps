import { enableAutoUnmount, mount } from '@vue/test-utils'
import { h, KeepAlive, nextTick, ref } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import KbList from './list.vue'

const documents = vi.hoisted(() => vi.fn())
vi.mock('@/api/kb', () => ({ getKbDocumentsApi: documents }))
vi.mock('@/utils/kbUpload', () => ({ uploadFileResumable: vi.fn() }))

const pending = { list: [{ status: 'PARSING' }], total: 1 }
const ready = { list: [{ status: 'READY' }], total: 1 }
let hidden = false

function setHidden(value: boolean) {
  hidden = value
  document.dispatchEvent(new Event('visibilitychange'))
}

function mountList() {
  const visible = ref(true)
  mount({
    render: () => h(KeepAlive, () => visible.value ? h(KbList) : null),
  }, {
    global: {
      stubs: {
        ACard: true, AForm: true, AFormItem: true, AInput: true, ASelect: true, AUpload: true,
        AModal: true, AAlert: true, ADrawer: true, AButton: true, ATable: true, ATag: true,
        AList: true, AListItem: true, ASpace: true, ATooltip: true, Permission: true,
      },
    },
  })
  return visible
}

enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.useFakeTimers()
  hidden = false
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  documents.mockReset().mockResolvedValue(pending)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('ignores late responses and visibility changes while the tab is deactivated', async () => {
  let finish!: (data: typeof pending) => void
  documents.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const visible = mountList()
  expect(documents).toHaveBeenCalledTimes(1)
  visible.value = false
  await nextTick()
  finish(pending)
  await nextTick()
  setHidden(true)
  setHidden(false)
  await vi.advanceTimersByTimeAsync(9000)
  expect(documents).toHaveBeenCalledTimes(1)
  visible.value = true
  await nextTick()
  expect(documents).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(3000)
  expect(documents).toHaveBeenCalledTimes(3)
})

it('defers hidden requests and stops polling when processing completes', async () => {
  setHidden(true)
  mountList()
  expect(documents).not.toHaveBeenCalled()
  setHidden(false)
  await nextTick()
  setHidden(true)
  await vi.advanceTimersByTimeAsync(9000)
  expect(documents).toHaveBeenCalledTimes(1)
  documents.mockResolvedValueOnce(ready)
  setHidden(false)
  await vi.advanceTimersByTimeAsync(9000)
  expect(documents).toHaveBeenCalledTimes(2)
})

it('does not overlap slow polls and stops after three consecutive errors', async () => {
  mountList()
  await nextTick()
  let fail!: () => void
  documents.mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
  documents.mockRejectedValue(new Error('offline'))
  await vi.advanceTimersByTimeAsync(12000)
  expect(documents).toHaveBeenCalledTimes(2)
  fail()
  await vi.advanceTimersByTimeAsync(15000)
  expect(documents).toHaveBeenCalledTimes(4)
})
