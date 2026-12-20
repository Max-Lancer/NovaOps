import { flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initKbUploadApi, mergeKbUploadApi, uploadKbChunkApi } from '@/api/kb'
import { CHUNK_SIZE, uploadFileResumable, type UploadProgress } from './kbUpload'

vi.mock('@/api/kb', () => ({
  initKbUploadApi: vi.fn(),
  uploadKbChunkApi: vi.fn(),
  mergeKbUploadApi: vi.fn(),
}))

const init = vi.mocked(initKbUploadApi)
const upload = vi.mocked(uploadKbChunkApi)
const merge = vi.mocked(mergeKbUploadApi)
const MiB = 1024 * 1024

// 仅模拟文件长度与切片边界，摘要和网络传输不参与调度测试。
const fileOfSize = (size: number) => ({
  name: 'manual.pdf',
  size,
  arrayBuffer: async () => new ArrayBuffer(0),
  slice: (start: number, end: number) => ({ size: end - start }),
}) as File

const pendingChunk = () => {
  let resolve!: () => void
  let reject!: (error: Error) => void
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

describe('knowledge base upload scheduling', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubGlobal('crypto', { subtle: { digest: async () => new ArrayBuffer(32) } })
    init.mockResolvedValue({ instant: false, sessionId: 'session', uploaded: [] })
    upload.mockResolvedValue(undefined)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('stops scheduling on the first failure, drains in-flight requests and resumes only missing chunks', async () => {
    const file = fileOfSize(30 * MiB)
    const pending = [pendingChunk(), pendingChunk(), pendingChunk()]
    upload.mockImplementation((_session, index) => pending[index]?.promise ?? Promise.resolve())
    const progress = vi.fn()
    const failure = new Error('传输中断')
    const rejected = vi.fn()
    const attempt = uploadFileResumable(file, progress).catch(rejected)
    await flushPromises()
    expect(upload.mock.calls.map(([, index]) => index)).toEqual([0, 1, 2])

    pending[1]!.reject(failure)
    await flushPromises()
    const endedEarly = rejected.mock.calls.length
    pending[0]!.resolve()
    pending[2]!.resolve()
    await attempt
    await flushPromises()
    expect(upload.mock.calls.map(([, index]) => index)).toEqual([0, 1, 2])
    expect(endedEarly).toBe(0)
    expect(rejected).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      cause: failure, message: '上传中断，请重新选择同一文件继续上传',
    }))
    expect(progress).toHaveBeenCalledTimes(2)
    expect(merge).not.toHaveBeenCalled()

    upload.mockReset().mockResolvedValue(undefined)
    init.mockResolvedValue({ instant: false, sessionId: 'session', uploaded: [0, 2] })
    await uploadFileResumable(file)
    expect(upload.mock.calls.map(([, index]) => index)).toEqual([1, 3, 4, 5])
    expect(merge).toHaveBeenCalledExactlyOnceWith('session')
  })

  it('counts confirmed bytes once, including a short final chunk received out of order', async () => {
    const progress: UploadProgress[] = []
    init.mockResolvedValue({ instant: false, sessionId: 'session', uploaded: [2, 2] })
    await uploadFileResumable(fileOfSize(11 * MiB), (update) => progress.push(update))
    expect(upload.mock.calls.map(([, index, chunk]) => [index, chunk.size])).toEqual([[0, CHUNK_SIZE], [1, CHUNK_SIZE]])
    expect(progress.map(({ phase, percent }) => [phase, percent])).toEqual([
      ['hashing', 0], ['uploading', 9], ['uploading', 54], ['uploading', 100], ['merging', 100],
    ])
  })

  it('does not show 100% until the last byte is confirmed', async () => {
    init.mockResolvedValue({ instant: false, sessionId: 'session', uploaded: [0] })
    const progress = vi.fn()
    await uploadFileResumable(fileOfSize(CHUNK_SIZE + 1), progress)
    expect(progress).toHaveBeenNthCalledWith(2, expect.objectContaining({ percent: 99 }))
    expect(upload.mock.calls[0]?.[2].size).toBe(1)
  })

  it.each([-1, 2, 0.5])('rejects an invalid resume index %s before sending or merging', async (index) => {
    init.mockResolvedValue({ instant: false, sessionId: 'session', uploaded: [index] })
    await expect(uploadFileResumable(fileOfSize(6 * MiB))).rejects.toThrow('分片序号')
    expect(upload).not.toHaveBeenCalled()
    expect(merge).not.toHaveBeenCalled()
  })

  it('retries a failed merge without re-uploading previously confirmed chunks', async () => {
    init.mockResolvedValue({ instant: false, sessionId: 'session', uploaded: [1, 0] })
    merge.mockRejectedValueOnce(new Error('合并失败'))
    const file = fileOfSize(6 * MiB)
    await expect(uploadFileResumable(file)).rejects.toThrow('合并失败')
    await uploadFileResumable(file)
    expect(upload).not.toHaveBeenCalled()
    expect(merge).toHaveBeenCalledTimes(2)
  })

  it('rejects an empty file before creating a session', async () => {
    await expect(uploadFileResumable(fileOfSize(0))).rejects.toThrow('空文件')
    expect(init).not.toHaveBeenCalled()
  })

  it('bypasses upload and merge when the document is already ready', async () => {
    init.mockResolvedValue({ instant: true, documentId: 'ready' })
    await expect(uploadFileResumable(fileOfSize(6 * MiB))).resolves.toMatchObject({ instant: true, documentId: 'ready' })
    expect(upload).not.toHaveBeenCalled()
    expect(merge).not.toHaveBeenCalled()
  })
})
