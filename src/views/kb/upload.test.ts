import { enableAutoUnmount, mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { message, Upload } from 'ant-design-vue'
import { CanceledError } from 'axios'
import { CHUNK_SIZE } from '@/utils/kbUpload'
import KbList from './list.vue'

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('@/utils/request', () => ({ default: { get, post } }))
vi.mock('ant-design-vue', async () => ({
  Table: (await import('ant-design-vue/es/table')).default,
  Upload: (await import('ant-design-vue/es/upload')).default,
  message: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}))

const UploadStub = defineComponent({
  props: { beforeUpload: { type: Function, required: true } },
  template: '<div />',
})

function mountUpload() {
  const wrapper = mount(KbList, {
    global: {
      renderStubDefaultSlot: true,
      stubs: {
        ACard: { template: '<section><slot name="extra"/><slot/></section>' },
        AUpload: UploadStub, AForm: true, AFormItem: true, AInput: true, ASelect: true,
        AModal: true, AAlert: true, ADrawer: true, AButton: true, ATable: true, ATag: true,
        AList: true, AListItem: true, ASpace: true, ATooltip: true, Permission: true,
      },
    },
  })
  const submit = wrapper.getComponent(UploadStub).props('beforeUpload')
  return { wrapper, submit }
}

enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.resetAllMocks()
  get.mockResolvedValue({ list: [], total: 0 })
  vi.stubGlobal('crypto', { subtle: { digest: async () => new ArrayBuffer(32) } })
})
afterEach(() => vi.unstubAllGlobals())

const file = {
  name: 'manual.pdf', size: 16,
  arrayBuffer: async () => new ArrayBuffer(16),
  slice: () => new Blob(['sample']),
}
const session = { instant: false, sessionId: 'session', uploaded: [] }

it('shows local errors once and resets the upload indicator for a retry', async () => {
  const { wrapper, submit } = mountUpload()
  expect(await submit({ ...file, size: 0 })).toBe(Upload.LIST_IGNORE)
  expect(message.error).toHaveBeenCalledExactlyOnceWith('不能上传空文件')
  post.mockResolvedValueOnce({ ...session, uploaded: [1] })
  expect(await submit(file)).toBe(Upload.LIST_IGNORE)
  expect(message.error).toHaveBeenCalledTimes(2)
  expect(message.error).toHaveBeenLastCalledWith(expect.stringContaining('分片序号'))
  expect(wrapper.find('.upload-progress').exists()).toBe(false)
  post.mockResolvedValueOnce({ instant: true, documentId: 'ready' })
  expect(await submit(file)).toBe(Upload.LIST_IGNORE)
  expect(message.success).toHaveBeenCalledExactlyOnceWith('该文件已存在，当前可检索')
})

it('prevents overlapping attempts and does not repeat the request interceptor toast', async () => {
  const { submit } = mountUpload()
  post.mockImplementationOnce(async () => {
    message.error('上传连接中断')
    throw new Error('上传连接中断')
  })
  expect(await Promise.all([submit(file), submit(file)])).toEqual([Upload.LIST_IGNORE, Upload.LIST_IGNORE])
  expect(post).toHaveBeenCalledOnce()
  expect(message.error).toHaveBeenCalledExactlyOnceWith('上传连接中断')
  expect(message.success).not.toHaveBeenCalled()
})

it.each([
  ['PARSING', '文件已上传，正在解析，尚不可检索'],
  ['VECTORIZING', '文件已上传，正在向量化，尚不可检索'],
  ['READY', '文件已上传，当前可检索'],
  ['FAILED', '文档解析失败，请在列表中点击“重试”'],
])('uses the document returned by merge for %s and refreshes the list', async (status, expected) => {
  const { submit } = mountUpload()
  post.mockResolvedValueOnce({ ...session, uploaded: [0] }).mockResolvedValueOnce({ status })
  expect(await submit(file)).toBe(Upload.LIST_IGNORE)
  expect(post.mock.calls[1]?.[0]).toBe('/kb/uploads/session/merge')
  expect(post.mock.calls[1]?.[2]?.skipErrorToast).toBeFalsy()
  expect(get).toHaveBeenCalledTimes(2)
  const failed = status === 'FAILED'
  expect(failed ? message.error : message.success).toHaveBeenCalledExactlyOnceWith(expected)
  expect(failed ? message.success : message.error).not.toHaveBeenCalled()
})

it('does not claim success when merge returns a missing document', async () => {
  const { submit } = mountUpload()
  post.mockResolvedValueOnce({ ...session, uploaded: [0] }).mockResolvedValueOnce(null)
  await submit(file)
  expect(message.warning).toHaveBeenCalledOnce()
  expect(message.success).not.toHaveBeenCalled()
  expect(get).toHaveBeenCalledTimes(2)
})

it('shows a single interruption for three simultaneous failures and allows a retry', async () => {
  const { wrapper, submit } = mountUpload()
  const large = { ...file, size: 6 * CHUNK_SIZE }
  post.mockResolvedValueOnce(session).mockRejectedValue(new Error('Network Error'))
  expect(await submit(large)).toBe(Upload.LIST_IGNORE)
  expect(post.mock.calls.slice(1).map(([url]) => url)).toEqual(
    [0, 1, 2].map(index => `/kb/uploads/session/chunks?index=${index}`),
  )
  for (const [, , config] of post.mock.calls.slice(1)) {
    expect(config.skipErrorToast).toBe(true)
  }
  expect(message.error).toHaveBeenCalledExactlyOnceWith('上传中断，请重新选择同一文件继续上传')
  expect(message.success).not.toHaveBeenCalled()
  expect(wrapper.find('.upload-progress').exists()).toBe(false)
  post.mockResolvedValueOnce({ instant: true, documentId: 'ready' })
  await submit(large)
  expect(message.success).toHaveBeenCalledOnce()
})

it('preserves the server error and stays silent on session cancellation', async () => {
  const { submit } = mountUpload()
  post.mockResolvedValueOnce(session).mockRejectedValueOnce(Object.assign(new Error('权限已撤销'), { code: 403 }))
  await submit(file)
  post.mockResolvedValueOnce(session).mockRejectedValueOnce(new CanceledError('登录会话已变更'))
  await submit(file)
  expect(message.error).toHaveBeenCalledExactlyOnceWith('权限已撤销')
  expect(message.success).not.toHaveBeenCalled()
})

it('keeps invalid files out of the hidden upload list', async () => {
  const { submit } = mountUpload()
  expect(Upload.LIST_IGNORE).toBeTruthy()
  expect(await submit({ ...file, name: 'manual.exe' })).toBe(Upload.LIST_IGNORE)
  expect(await submit({ ...file, size: 30 * 1024 * 1024 + 1 })).toBe(Upload.LIST_IGNORE)
  expect(post).not.toHaveBeenCalled()
})
