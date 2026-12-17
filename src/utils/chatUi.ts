import elementStyles from 'element-plus/dist/index.css?url'
import chatStyles from 'vue-element-plus-x/styles/index.css?url'

const styles = new Map<string, Promise<void>>()

function loadStyle(href: string) {
  const existing = styles.get(href)
  if (existing) return existing

  const pending = new Promise<void>((resolve, reject) => {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = href
    link.onload = () => resolve()
    link.onerror = () => {
      styles.delete(href)
      link.remove()
      reject(new Error('问答样式加载失败'))
    }
    document.head.appendChild(link)
  })
  styles.set(href, pending)
  return pending
}

// 并行下载组件和样式，两者都加载完再显示问答界面。
export async function withChatUiStyles<T>(loader: () => Promise<T>): Promise<T> {
  const [component] = await Promise.all([loader(), loadStyle(elementStyles), loadStyle(chatStyles)])
  return component
}

export function prefetchChatUi() {
  void withChatUiStyles(() => import('@/components/agent/ChatCore.vue')).catch(() => {
    // 预加载失败不打断当前页面，打开问答时重试。
  })
}
