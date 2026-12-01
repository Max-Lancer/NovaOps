const ACCESS_TOKEN_KEY = 'novaops_access_token'
const REFRESH_TOKEN_KEY = 'novaops_refresh_token'

// 只有登录会话切换会增加版本，当前账号刷新 token 沿用原版本。
let authSessionVersion = 0

export const getAuthSessionVersion = () => authSessionVersion
export const advanceAuthSession = () => { authSessionVersion += 1 }

export const getAccessToken = () => localStorage.getItem(ACCESS_TOKEN_KEY) || ''

export const getRefreshToken = () => localStorage.getItem(REFRESH_TOKEN_KEY) || ''

export const setTokens = (accessToken: string, refreshToken: string) => {
  localStorage.setItem(ACCESS_TOKEN_KEY, accessToken)
  localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken)
}

export const clearTokens = () => {
  localStorage.removeItem(ACCESS_TOKEN_KEY)
  localStorage.removeItem(REFRESH_TOKEN_KEY)
}
