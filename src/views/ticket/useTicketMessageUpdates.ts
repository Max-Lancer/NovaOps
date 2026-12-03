import { onActivated, onDeactivated, onMounted, onScopeDispose, watch } from 'vue'
import { streamTicketMessageEvents } from '@/api/ticketMessages'
import { getAuthSessionVersion } from '@/utils/request/token'

interface Subscription {
  controller: AbortController
  session: number
  listeners: Set<() => void>
}

let active: Subscription | undefined

const isCurrent = (subscription: Subscription) => !subscription.controller.signal.aborted
  && subscription.session === getAuthSessionVersion()

const broadcast = (subscription: Subscription) => {
  if (!isCurrent(subscription) || document.hidden) return
  for (const listener of subscription.listeners) listener()
}

function reconnectDelay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) { resolve(); return }
    const finish = () => {
      window.clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = window.setTimeout(finish, ms)
    signal.addEventListener('abort', finish, { once: true })
  })
}

async function listen(subscription: Subscription) {
  const { signal } = subscription.controller
  let delay = 1000
  while (isCurrent(subscription)) {
    let readyAt = 0
    try {
      await streamTicketMessageEvents((event) => {
        if (event === 'ready') readyAt = Date.now()
        if (event === 'ready' || event === 'updated') broadcast(subscription)
      }, signal)
    } catch {
      // HTTP 读取和定时对账仍可用，连接按退避间隔重试。
    }
    if (!isCurrent(subscription)) break
    if (readyAt > 0 && Date.now() - readyAt >= 5000) delay = 1000
    await reconnectDelay(delay, signal)
    delay = Math.min(delay * 2, 15000)
  }
}

function subscribe(listener: () => void) {
  if (!active || !isCurrent(active)) {
    active?.controller.abort()
    const subscription: Subscription = {
      controller: new AbortController(), session: getAuthSessionVersion(), listeners: new Set([listener]),
    }
    active = subscription
    const reconcile = () => broadcast(subscription)
    const timer = window.setInterval(reconcile, 15000)
    window.addEventListener('focus', reconcile)
    document.addEventListener('visibilitychange', reconcile)
    subscription.controller.signal.addEventListener('abort', () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', reconcile)
      document.removeEventListener('visibilitychange', reconcile)
    }, { once: true })
    void listen(subscription)
  }
  const subscription = active
  subscription.listeners.add(listener)
  return () => {
    subscription.listeners.delete(listener)
    if (subscription.listeners.size === 0) {
      subscription.controller.abort()
      if (active === subscription) active = undefined
    }
  }
}

export function useTicketMessageUpdates(userId: () => string | undefined, refresh: () => void) {
  let unlisten: (() => void) | undefined
  let shown = false

  const stop = () => {
    unlisten?.()
    unlisten = undefined
  }
  const start = () => {
    shown = true
    if (!unlisten && userId()) unlisten = subscribe(refresh)
  }

  onMounted(start)
  onActivated(start)
  onDeactivated(() => { shown = false; stop() })
  onScopeDispose(stop)
  watch(userId, () => {
    stop()
    if (shown) start()
  }, { flush: 'sync' })
}
