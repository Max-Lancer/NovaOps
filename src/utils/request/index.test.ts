import axios, { type AxiosAdapter, type AxiosResponse } from 'axios'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { pinia } from '@/store'
import type { useAuthStore as AuthStoreFactory } from '@/store/auth'
import { getAccessToken } from './token'
import type Request from './index'

const adapter = vi.fn<AxiosAdapter>()
let request: typeof Request
let auth: ReturnType<typeof AuthStoreFactory>

beforeAll(async () => {
  const create = axios.create.bind(axios)
  vi.spyOn(axios, 'create').mockImplementation((config) => create({ ...config, adapter }))
  request = (await import('./index')).default
  const { useAuthStore } = await import('@/store/auth')
  auth = useAuthStore(pinia)
})

beforeEach(() => {
  auth.clearAuth()
  auth.setTokens('prior-access', 'prior-refresh')
  adapter.mockReset()
})

describe('HTTP token refresh session ownership', () => {
  it.each(['succeeds', 'fails'])('ignores a previous account refresh that %s after logout', async (outcome) => {
    let finish!: () => void
    const post = vi.spyOn(axios, 'post').mockImplementationOnce(() => new Promise<AxiosResponse>((resolve, reject) => {
      finish = outcome === 'succeeds'
        ? () => resolve({ data: { code: 0, data: { accessToken: 'stale-access', refreshToken: 'stale-refresh' } } } as AxiosResponse)
        : () => reject(new Error('stale refresh refused'))
    }))
    adapter.mockImplementation(async (config) => ({
      config,
      status: 200,
      statusText: 'OK',
      headers: {},
      data: { code: 401, message: 'Expired', data: null },
    }))

    try {
      const oldRequest = request.get('/example').catch((error: unknown) => error)
      await vi.waitFor(() => expect(post).toHaveBeenCalledWith(expect.stringMatching(/\/auth\/refresh$/), {
        refreshToken: 'prior-refresh',
      }, expect.anything()))

      auth.logout()
      auth.setTokens('new-access', 'new-refresh')
      finish()
      expect(axios.isCancel(await oldRequest)).toBe(true)
      expect(auth.accessToken).toBe('new-access')
      expect(getAccessToken()).toBe('new-access')
      expect(adapter).toHaveBeenCalledTimes(1)
    } finally {
      post.mockRestore()
    }
  })
})
