import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

type Edge = 'left' | 'right'
type Position = { x: number; y: number; edge: Edge | null }
type Drag = {
  id: number
  startX: number
  startY: number
  offsetX: number
  offsetY: number
  origin: Position
}

const KEY = 'novaops-ai-float-position'
const DEFAULT: Position = { x: 1, y: 1, edge: null }
const FLOAT_WIDTH = 108
const TAB_WIDTH = 44
const HEIGHT = 48
const MARGIN = 24
const PANEL_MARGIN = 12
const GAP = 10
const SNAP_DISTANCE = 16
const DRAG_DISTANCE = 6

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)
const px = (value: number) => value + 'px'
const viewport = () => ({
  width: document.documentElement.clientWidth || window.innerWidth,
  height: document.documentElement.clientHeight || window.innerHeight,
})

function readPosition(): Position {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) || 'null') as Partial<Position> | null
    if (stored && typeof stored.x === 'number' && typeof stored.y === 'number'
      && Number.isFinite(stored.x) && Number.isFinite(stored.y)
      && (stored.edge === null || stored.edge === 'left' || stored.edge === 'right')) {
      return { x: clamp(stored.x, 0, 1), y: clamp(stored.y, 0, 1), edge: stored.edge }
    }
  } catch {
    // 关闭存储的浏览器可以使用本次页面的位置。
  }
  return DEFAULT
}

export function useChatFloatPosition(onDock: () => void) {
  const position = ref(readPosition())
  const screen = ref(viewport())
  const dragging = ref(false)
  let drag: Drag | undefined
  let suppressClick = false

  const resize = () => { screen.value = viewport() }
  onMounted(() => { window.addEventListener('resize', resize) })
  onBeforeUnmount(() => { window.removeEventListener('resize', resize) })

  const width = computed(() => Math.min(screen.value.width, position.value.edge ? TAB_WIDTH : FLOAT_WIDTH))
  const horizontalGap = computed(() => Math.min(MARGIN, Math.max(0, (screen.value.width - FLOAT_WIDTH) / 2)))
  const verticalGap = computed(() => Math.min(MARGIN, Math.max(0, (screen.value.height - HEIGHT) / 2)))
  const horizontalTrack = computed(() => Math.max(0, screen.value.width - FLOAT_WIDTH - 2 * horizontalGap.value))
  const verticalTrack = computed(() => Math.max(0, screen.value.height - HEIGHT - 2 * verticalGap.value))
  const left = computed(() => {
    if (position.value.edge === 'right') return screen.value.width - width.value
    if (position.value.edge === 'left') return 0
    return horizontalGap.value + position.value.x * horizontalTrack.value
  })
  const top = computed(() => verticalGap.value + position.value.y * verticalTrack.value)
  const style = computed(() => ({ left: px(left.value), top: px(top.value), width: px(width.value) }))

  const panelStyle = computed(() => {
    const { width: viewWidth, height: viewHeight } = screen.value
    const margin = Math.min(PANEL_MARGIN, viewWidth / 2, viewHeight / 2)
    const panelWidth = Math.min(400, viewWidth - 2 * margin)
    const maxHeight = Math.min(590, viewHeight - 2 * margin)
    const before = Math.max(0, top.value - margin - GAP)
    const after = Math.max(0, viewHeight - top.value - HEIGHT - margin - GAP)
    const above = before >= maxHeight || before >= after
    let panelLeft = left.value + (left.value >= viewWidth / 2 ? width.value - panelWidth : 0)
    let panelTop: number
    let panelHeight = maxHeight
    const edge = position.value.edge
    if (edge && viewWidth >= width.value + GAP + panelWidth + margin) {
      panelLeft = edge === 'left' ? width.value + GAP : left.value - GAP - panelWidth
      panelTop = clamp(top.value + (HEIGHT - panelHeight) / 2, margin, viewHeight - margin - panelHeight)
    } else if (Math.max(before, after) < Math.min(240, maxHeight)) {
      panelTop = viewHeight - margin - panelHeight
    } else {
      panelHeight = Math.min(maxHeight, above ? before : after)
      panelTop = above ? top.value - GAP - panelHeight : top.value + HEIGHT + GAP
    }
    panelLeft = clamp(panelLeft, margin, viewWidth - margin - panelWidth)
    return {
      left: px(panelLeft - left.value), top: px(panelTop - top.value),
      width: px(panelWidth), height: px(panelHeight),
    }
  })

  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(position.value))
    } catch {
      // 存储可能不可写，页面内的位置仍然有效。
    }
  }

  function start(event: PointerEvent) {
    if (drag || event.button !== 0 || !event.isPrimary) return
    const target = event.currentTarget as HTMLElement
    const bounds = target.getBoundingClientRect()
    drag = {
      id: event.pointerId, startX: event.clientX, startY: event.clientY,
      offsetX: clamp((event.clientX - bounds.left) / Math.max(bounds.width, 1), 0, 1),
      offsetY: clamp(event.clientY - bounds.top, 0, HEIGHT),
      origin: position.value,
    }
    suppressClick = false
    target.setPointerCapture?.(event.pointerId)
  }

  function move(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.id) return
    if (!dragging.value && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_DISTANCE) return
    dragging.value = true
    const rawLeft = event.clientX - drag.offsetX * FLOAT_WIDTH
    const edge = rawLeft <= SNAP_DISTANCE && event.clientX < screen.value.width / 2
      ? 'left'
      : rawLeft + FLOAT_WIDTH >= screen.value.width - SNAP_DISTANCE && event.clientX >= screen.value.width / 2
        ? 'right'
        : null
    position.value = {
      x: clamp((rawLeft - horizontalGap.value) / Math.max(1, horizontalTrack.value), 0, 1),
      y: clamp((event.clientY - drag.offsetY - verticalGap.value) / Math.max(1, verticalTrack.value), 0, 1),
      edge,
    }
  }

  function finish(event: PointerEvent, cancelled = false) {
    if (!drag || event.pointerId !== drag.id) return false
    const touchTap = !cancelled && !dragging.value && event.pointerType === 'touch'
    if (dragging.value) {
      suppressClick = true
      if (cancelled) position.value = drag.origin
      else {
        save()
        if (position.value.edge) onDock()
      }
    }
    if (touchTap) suppressClick = true
    drag = undefined
    dragging.value = false
    return touchTap
  }

  function ignoreClick(event: MouseEvent) {
    const pointerClick = event.detail > 0 || ('pointerType' in event && event.pointerType === 'touch')
    const ignored = suppressClick && pointerClick
    suppressClick = false
    return ignored
  }

  function shortcut(event: KeyboardEvent) {
    if (!event.altKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home')) return
    event.preventDefault()
    if (event.key === 'Home') position.value = DEFAULT
    else {
      position.value = { ...position.value, edge: event.key === 'ArrowLeft' ? 'left' : 'right' }
      onDock()
    }
    save()
  }

  return {
    edge: computed(() => position.value.edge),
    style, panelStyle, dragging, start, move, finish, ignoreClick, shortcut,
  }
}
