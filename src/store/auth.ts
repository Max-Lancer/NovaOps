import { defineStore } from 'pinia'
import { loginApi, meApi, refreshTokenApi } from '@/api/auth'
import type { LoginRequestDto, UserProfile } from '@/types/auth'
import { advanceAuthSession, clearTokens, getAuthSessionVersion, setTokens as setTokenCache } from '@/utils/request/token'
import { useChatStore } from './chat'

const ensureCurrentSession = (version: number) => {
  if (version !== getAuthSessionVersion()) throw new DOMException('登录会话已变更', 'AbortError')
}

//用户信息
interface AuthState {
  accessToken: string
  refreshToken: string
  user: UserProfile | null
}

export const useAuthStore = defineStore('auth', {
  state: (): AuthState => ({
    accessToken: '',
    refreshToken: '',
    user: null,
  }),

  getters: {
    isAuthenticated: (state) => Boolean(state.accessToken),
    permissions: (state) => state.user?.permissions || [],
  },
  
  actions: {
    setTokens(accessToken: string, refreshToken: string) {
      this.accessToken = accessToken
      this.refreshToken = refreshToken
      setTokenCache(accessToken, refreshToken)
    },

    clearAuth() {
      advanceAuthSession()
      useChatStore().clearSession()
      this.accessToken = ''
      this.refreshToken = ''
      this.user = null
      clearTokens()
    },

    async login(payload: LoginRequestDto) {
      const sessionVersion = getAuthSessionVersion()
      const data = await loginApi(payload)
      ensureCurrentSession(sessionVersion)
      advanceAuthSession()
      useChatStore().clearSession()

      this.setTokens(data.accessToken, data.refreshToken)

      await this.me()
    },

    async refresh() {
      if (!this.refreshToken) {
        throw new Error('Missing refresh token')
      }

      const sessionVersion = getAuthSessionVersion()
      const data = await refreshTokenApi(this.refreshToken)
      ensureCurrentSession(sessionVersion)

      this.setTokens(data.accessToken, data.refreshToken)
    },

    async me() {
      const sessionVersion = getAuthSessionVersion()
      const data = await meApi()
      ensureCurrentSession(sessionVersion)
      //拿到用户信息对象
      this.user = data
      return data
    },

    logout() {
      this.clearAuth()
    },
  },
  
  persist: {
    key: 'novaops_auth',
    pick: ['accessToken', 'refreshToken'],
  },
})
