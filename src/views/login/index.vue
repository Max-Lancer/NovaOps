<script setup lang="ts">
import { reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { message } from 'ant-design-vue'
import { useAuthStore } from '@/store/auth'
import type { LoginRequestDto } from '@/types/auth'

const demo = import.meta.env.VITE_SHOW_DEMO_ACCOUNTS === 'true'
  ? { accounts: ['admin', 'staff', 'guest'], password: '123456' }
  : null

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()
const submitting = ref(false)
const loginError = ref('')
const formState = reactive<LoginRequestDto>({ username: '', password: '' })

const resolveLoginError = (error: unknown) => {
  if (typeof error === 'object' && error !== null) {
    const payload = error as { response?: { data?: { message?: unknown } }; message?: unknown }
    for (const detail of [payload.response?.data?.message, payload.message]) {
      if (typeof detail === 'string' && detail.trim()) return detail.trim()
    }
  }
  return '登录失败，请检查账号或密码'
}

const handleLogin = async () => {
  if (submitting.value) return
  try {
    submitting.value = true
    loginError.value = ''
    await authStore.login(formState)
    message.success('登录成功')
    // redirect 只接受站内路径：必须以单个 / 开头，防止外部 URL 借 query 注入跳转
    const redirect = String(route.query.redirect || '')
    const target = redirect.startsWith('/') && !redirect.startsWith('//') ? redirect : '/home'
    await router.replace(target)
  } catch (error) {
    // 请求层已 toast，页面只保留可见失败提示，避免再弹一次
    loginError.value = resolveLoginError(error)
  } finally { submitting.value = false }
}
</script>

<template>
  <main class="login-page">
    <section class="brand-panel" aria-label="NovaOps 产品介绍">
      <div class="brand-mask"></div>
      <div class="brand-content">
        <div class="brand-badge">NOVAOPS · ENTERPRISE AI</div>
        <h1>让企业知识与运维协作<br />真正连接起来</h1>
        <p>统一管理服务流程、企业知识和智能问答，让每一次决策都有依据可追溯。</p>
        <div class="brand-metrics">
          <span><strong>RAG</strong>可信知识检索</span><span><strong>24×7</strong>智能服务助手</span><span><strong>AI</strong>智能运维助手</span>
        </div>
      </div>
    </section>
    <section class="form-panel">
      <div class="mobile-brand">NovaOps</div>
      <a-card class="login-card" :bordered="false">
        <header class="login-heading"><span class="eyebrow">WELCOME BACK</span><h2>登录 NovaOps</h2><p>使用您的企业账号继续</p></header>
        <aside v-if="demo" class="login-demo" aria-label="演示账号">
          <p>演示账号：<code>{{ demo.accounts.join('、') }}</code></p>
          <p>演示密码：<code>{{ demo.password }}</code></p>
        </aside>
        <a-alert v-if="loginError" class="login-alert" type="error" show-icon :message="loginError" />
        <a-form layout="vertical" :model="formState" @finish="handleLogin">
          <a-form-item label="账号" name="username" :rules="[{ required: true, message: '请输入账号' }]">
            <a-input v-model:value="formState.username" placeholder="请输入账号" />
          </a-form-item>
          <a-form-item label="密码" name="password" :rules="[{ required: true, message: '请输入密码' }]">
            <a-input-password v-model:value="formState.password" placeholder="请输入密码" />
          </a-form-item>
          <a-form-item><a-button type="primary" html-type="submit" block :loading="submitting">登录</a-button></a-form-item>
        </a-form>
        <footer class="login-footer">没有账号？<a @click="router.replace('/register')">去注册</a></footer>
      </a-card>
    </section>
  </main>
</template>

<style scoped>
.login-page { display: grid; grid-template-columns: minmax(0, 2fr) minmax(360px, 1fr); min-height: 100vh; background: var(--nova-surface); }
.brand-panel { position: relative; min-height: 100vh; overflow: hidden; color: var(--nova-on-primary); background: var(--nova-brand-deep) url('/login-hero.svg') center/cover no-repeat; }
.brand-mask { position: absolute; inset: 0; background: linear-gradient(120deg, rgba(5,14,35,.92) 10%, rgba(10,39,79,.72) 52%, rgba(22,119,255,.28)); }
.brand-content { position: absolute; z-index: 1; left: clamp(48px,8vw,128px); right: clamp(36px,8vw,120px); bottom: clamp(72px,13vh,150px); max-width: 780px; }
.brand-badge, .eyebrow { color: var(--nova-brand-accent); font-weight: 700; letter-spacing: .14em; font-size: var(--nova-font-xs); }
.brand-content h1 { margin: 22px 0; color: var(--nova-on-primary); font-size: clamp(38px,4.5vw,68px); line-height: 1.16; letter-spacing: -.035em; }
.brand-content p { max-width: 650px; color: rgba(255,255,255,.74); font-size: 18px; }
.brand-metrics { display: flex; flex-wrap: wrap; gap: 28px; margin-top: 38px; color: rgba(255,255,255,.72); }
.brand-metrics span { display: grid; gap: 3px; }.brand-metrics strong { color: #fff; font-size: 18px; }
.form-panel { display: grid; place-items: center; padding: 48px clamp(28px,5vw,72px); background: var(--nova-surface); }
.mobile-brand { display: none; }.login-card { width: min(430px,100%); background: transparent; box-shadow: none; }
.login-heading { margin-bottom: 20px; }.login-heading h2 { margin: 8px 0 5px; color: var(--nova-text); font-size: 30px; }.login-heading p { margin: 0; color: var(--nova-text-secondary); }
.login-demo { margin-bottom: 20px; padding: 12px 14px; border: 1px solid var(--nova-border); border-radius: 10px; background: var(--nova-fill); color: var(--nova-text-secondary); font-size: 13px; line-height: 1.6; }
.login-demo p { margin: 0; }.login-demo code { color: var(--nova-text); font-family: var(--nova-font-mono); }
.login-alert { margin-bottom: 20px; }.login-footer { margin-top: 16px; text-align: center; color: var(--nova-text-secondary); }.login-footer a { color: var(--nova-primary); }
@media (max-width: 900px) { .login-page { grid-template-columns: 1fr; }.brand-panel { display: none; }.form-panel { min-height: 100vh; padding: 28px 20px; align-content: center; }.mobile-brand { display: block; margin-bottom: 16px; color: var(--nova-primary); font-size: 24px; font-weight: 800; } }
</style>
