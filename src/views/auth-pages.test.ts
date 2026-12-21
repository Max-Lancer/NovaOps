import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter, type RouteRecordRaw } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setupAntd } from '@/plugins/antd'
import { message } from 'ant-design-vue'
import { loginApi, registerApi } from '@/api/auth'
import LoginView from '@/views/login/index.vue'
import RegisterView from '@/views/register/index.vue'

vi.mock('@/api/auth', () => ({
  getRolesApi: vi.fn().mockResolvedValue([
    { id: 'role-staff', code: 'staff', name: '运维人员', description: '', permissions: [] },
  ]),
  loginApi: vi.fn(),
  registerApi: vi.fn(),
  verifyApi: vi.fn(),
  meApi: vi.fn(),
  refreshTokenApi: vi.fn(),
}))

const antdPlugin = { install: setupAntd }
const makeRouter = async (routes: RouteRecordRaw[], path: string) => {
  const router = createRouter({ history: createMemoryHistory(), routes })
  await router.push(path)
  await router.isReady()
  return router
}

describe('authentication pages', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    vi.stubEnv('VITE_SHOW_DEMO_ACCOUNTS', undefined)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('renders the login form without tenant/role selectors (single-tenant)', async () => {
    const router = await makeRouter([{ path: '/login', component: LoginView }], '/login')
    const wrapper = mount(LoginView, { global: { plugins: [antdPlugin, router] } })
    await flushPromises()
    expect(wrapper.text()).not.toContain('租户')
    expect(wrapper.text()).not.toContain('身份')
    expect(wrapper.find('input[placeholder="请输入账号"]').exists()).toBe(true)
  })

  it('hides demo credentials by default', async () => {
    const router = await makeRouter([{ path: '/login', component: LoginView }], '/login')
    const wrapper = mount(LoginView, { global: { plugins: [antdPlugin, router] } })
    expect(wrapper.find('[aria-label="演示账号"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('123456')
  })

  it('shows the documented credentials only in an explicit demo build', async () => {
    vi.stubEnv('VITE_SHOW_DEMO_ACCOUNTS', 'true')
    const router = await makeRouter([{ path: '/login', component: LoginView }], '/login')
    const wrapper = mount(LoginView, { global: { plugins: [antdPlugin, router] } })
    await flushPromises()
    const hint = wrapper.get('[aria-label="演示账号"]')
    expect(hint.text()).toContain('admin')
    expect(hint.text()).toContain('staff')
    expect(hint.text()).toContain('guest')
    expect(hint.text()).toContain('123456')
    expect(hint.text()).toContain('演示密码')
  })

  it.each([
    [new Error('账号或密码错误'), '账号或密码错误'],
    [{ response: { data: { message: '账号已停用' } }, message: 'HTTP 403' }, '账号已停用'],
    [{ response: { data: { message: 500 } } }, '登录失败，请检查账号或密码'],
  ] as const)('keeps login errors visible without another toast (%#)', async (error, expected) => {
    const errorSpy = vi.spyOn(message, 'error')
    vi.mocked(loginApi).mockRejectedValueOnce(error)
    const router = await makeRouter([{ path: '/login', component: LoginView }], '/login')
    const wrapper = mount(LoginView, { global: { plugins: [antdPlugin, router] } })
    await wrapper.get('input[placeholder="请输入账号"]').setValue('admin')
    await wrapper.get('input[placeholder="请输入密码"]').setValue('wrong-password')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(loginApi).toHaveBeenCalledWith({ username: 'admin', password: 'wrong-password' })
    expect(wrapper.get('.login-alert').text()).toContain(expected)
    expect(errorSpy).not.toHaveBeenCalled()
    errorSpy.mockRestore()
  })

  it('submits the email registration contract and jumps to the activation page with the returned token', async () => {
    const routes = [
      { path: '/register', component: RegisterView },
      { path: '/verify', component: { template: '<div>Verify</div>' } },
      { path: '/login', component: { template: '<div>Login</div>' } },
    ]
    vi.mocked(registerApi).mockResolvedValue({ activationToken: 'tok-abc' })
    const router = await makeRouter(routes, '/register')
    const wrapper = mount(RegisterView, { global: { plugins: [antdPlugin, router] } })
    await wrapper.get('input[placeholder="请输入账号"]').setValue('new_staff')
    await wrapper.get('input[placeholder="用于接收激活邮件"]').setValue('staff@example.com')
    await wrapper.get('input[type="password"]').setValue('strong-password')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(registerApi).toHaveBeenCalledWith({
      username: 'new_staff',
      email: 'staff@example.com',
      password: 'strong-password',
    })
    expect(router.currentRoute.value.path).toBe('/verify')
    expect(router.currentRoute.value.query.token).toBe('tok-abc')
  })

  it('returns to login with a prompt when no activation token is returned (smtp mode)', async () => {
    const routes = [
      { path: '/register', component: RegisterView },
      { path: '/login', component: { template: '<div>Login</div>' } },
    ]
    vi.mocked(registerApi).mockResolvedValue({ activationToken: null })
    const router = await makeRouter(routes, '/register')
    const wrapper = mount(RegisterView, { global: { plugins: [antdPlugin, router] } })
    await wrapper.get('input[placeholder="请输入账号"]').setValue('new_staff')
    await wrapper.get('input[placeholder="用于接收激活邮件"]').setValue('staff@example.com')
    await wrapper.get('input[type="password"]').setValue('strong-password')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/login')
  })
})
