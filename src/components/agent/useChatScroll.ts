import { onActivated, onDeactivated, ref, watch } from 'vue'

const NEAR_BOTTOM = 48

type BubbleListHandle = {
  $el: HTMLElement
  virtualizerRef?: {
    findItemIndex: (offset: number) => number
    getItemOffset: (index: number) => number
    scrollToIndex: (index: number, options: { align: 'start'; offset: number }) => void
  }
  scrollToBottom: (smooth?: boolean) => void
}

export const useChatScroll = () => {
  const bubbleListRef = ref<BubbleListHandle>()
  const active = ref(true)
  const following = ref(true)
  const managed = ref(false)

  onDeactivated(() => { active.value = false })
  onActivated(() => { active.value = true })

  const jumpToLatest = () => {
    following.value = true
    const list = bubbleListRef.value
    if (active.value && typeof list?.scrollToBottom === 'function') list.scrollToBottom(false)
  }

  watch([bubbleListRef, active], ([list, enabled], _, onCleanup) => {
    if (!list || !enabled) return
    // BubbleList 的虚拟列表只按最后一条正文和加载状态跟随，无法感知引用及异步排版。
    const viewport = list.$el.querySelector<HTMLElement>('.elx-bubble-list__list')
    if (!viewport) return
    managed.value = true
    let lastTop = viewport.scrollTop
    let anchored = false
    const distance = () => viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop
    const anchorVisibleRow = () => {
      const virtualizer = list.virtualizerRef
      if (!virtualizer || !viewport.clientHeight) return
      const top = Math.max(0, viewport.scrollTop)
      const index = virtualizer.findItemIndex(top)
      if (index < 0) return
      virtualizer.scrollToIndex(index, { align: 'start', offset: top - virtualizer.getItemOffset(index) })
      anchored = true
    }
    const onScroll = () => {
      // 首次定位可能在虚拟行重测后再次回底。上翻时改以当前首行和行内偏移为锚点。
      // 随后下翻要重新定位，否则虚拟列表会在滚动空闲后把视口拉回上一次上翻位置。
      if (viewport.clientHeight && distance() > NEAR_BOTTOM) {
        if (viewport.scrollTop < lastTop || (anchored && viewport.scrollTop > lastTop)) anchorVisibleRow()
      } else {
        anchored = false
      }
      if (!viewport.clientHeight || lastTop === viewport.scrollTop) return
      // 虚拟行重测时，列表高度可能比向下滚动的距离增长得更快。
      // 已经在跟随时只因上翻而退出，手动阅读时仍需接近底部才能恢复。
      const movedUp = viewport.scrollTop < lastTop
      lastTop = viewport.scrollTop
      if (movedUp || !following.value) following.value = distance() <= NEAR_BOTTOM
    }
    const observer = new ResizeObserver(() => {
      if (!managed.value || !active.value || bubbleListRef.value !== list || !viewport.clientHeight) return
      if (!following.value) {
        if (distance() <= 0) following.value = true
        return
      }
      // 在尺寸变化与 scroll 事件同帧发生时，优先保留用户刚刚上翻的位置。
      if (viewport.scrollTop < lastTop && distance() > NEAR_BOTTOM) {
        onScroll()
        return
      }
      viewport.scrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight)
      lastTop = viewport.scrollTop
    })
    viewport.addEventListener('scroll', onScroll, { passive: true })
    observer.observe(viewport)
    // 虚拟列表用一个固定的容器表示所有行的总高度。
    for (const content of Array.from(viewport.children)) observer.observe(content)
    onCleanup(() => {
      managed.value = false
      viewport.removeEventListener('scroll', onScroll)
      observer.disconnect()
    })
  }, { flush: 'post' })

  return { bubbleListRef, following, managed, jumpToLatest }
}
