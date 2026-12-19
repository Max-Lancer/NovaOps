import { onBeforeUnmount, reactive } from 'vue'
import { message } from 'ant-design-vue'
import { useChatStore } from '@/store/chat'
import { streamSse } from '@/utils/sse'
import type { AgentPlanStepDto, ChatMessageDto, CitationDto, QueryRoute, ValidationStatus } from '@/types/agent'

export const useChat = () => {
  const store = useChatStore()
  let ownedController: AbortController | undefined

  const send = async (content: string) => {
    const question = content.trim()
    if (!question || store.conversationBusy) return

    const controller = new AbortController()
    ownedController = controller
    store.streamController = controller
    store.loading = true
    store.lastError = ''
    store.messages.push({ id: `local-user-${Date.now()}`, role: 'user', content: question })
    //必须先包一层 reactive 再 push：push 之后如果继续改闭包里的原始对象，
    //Vue 感知不到变更，delta 增量不会触发界面更新，流式效果失效
    const assistant = reactive<ChatMessageDto>({
      id: `local-ai-${Date.now()}`,
      role: 'assistant',
      content: '',
      citations: [] as CitationDto[],
      steps: [] as AgentPlanStepDto[],
      reasoningExpanded: false,
    })
    store.messages.push(assistant)

    // 连续文本每帧合并一次，后台标签页暂停绘制时由定时器兜底。
    let pending = ''
    let frame: number | undefined
    let timer: number | undefined
    const flushText = () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      if (timer !== undefined) window.clearTimeout(timer)
      frame = timer = undefined
      const text = pending
      pending = ''
      if (text && store.streamController === controller) assistant.content += text
    }
    controller.signal.addEventListener('abort', flushText, { once: true })

    try {
      await streamSse(
        '/agent/chat',
        { conversationId: store.conversationId || undefined, content: question },
        (event, data) => {
          if (store.streamController !== controller || controller.signal.aborted) return
          if (typeof data.conversationId === 'string') store.conversationId = data.conversationId
          if (event === 'delta') {
            pending += String(data.content || '')
            if (pending && frame === undefined) {
              frame = requestAnimationFrame(flushText)
              timer = window.setTimeout(flushText, 120)
            }
            return
          }
          // 在引用、步骤变更和终止事件前提交已收到的文本。
          flushText()
          if (event === 'route') {
            assistant.route = data.route as QueryRoute
            assistant.routeReason = String(data.reason || '')
          }
          if (event === 'plan' && Array.isArray(data.steps)) {
            assistant.steps = data.steps as AgentPlanStepDto[]
            assistant.reasoningExpanded = true
          }
          if (event === 'step' && typeof data.action === 'string' && typeof data.status === 'string') {
            const update = data as unknown as Partial<AgentPlanStepDto> & Pick<AgentPlanStepDto, 'action'|'status'>
            const existing = assistant.steps?.find((step) => step.action === update.action)
            if (existing) {
              assistant.steps = assistant.steps?.map((step) =>
                step.action === update.action ? { ...step, ...update } : step,
              )
            }
          }
          if (event === 'citation') assistant.citations = (data.citations || []) as CitationDto[]
          if (event === 'evidence') assistant.evidence = (data.evidence || []) as CitationDto[]
          if (event === 'meta') {
            assistant.retrievalExecuted = Boolean(data.retrievalExecuted)
            assistant.retrievedCount = Number(data.retrievedCount || 0)
            assistant.validatedCount = Number(data.validatedCount || 0)
            assistant.validationStatus = data.validationStatus as ValidationStatus
            assistant.validationReason = String(data.validationReason || '')
            if (typeof data.validationPassed === 'boolean') {
              assistant.validationPassed = data.validationPassed
            }
          }
          if (event === 'done') assistant.reasoningExpanded = false
          if (event === 'error') throw new Error(String(data.message || '问答失败'))
        },
        controller.signal,
      )
      flushText()
      if (store.streamController === controller && !controller.signal.aborted) await store.loadConversations()
    } catch (error) {
      flushText()
      if (store.streamController !== controller) return
      if ((error as Error).name === 'AbortError') {
        assistant.content = assistant.content || '已停止生成。'
      } else {
        store.lastError = (error as Error).message
        assistant.content = assistant.content || '服务暂时不可用，请稍后重试。'
        message.error(store.lastError)
      }
      assistant.steps = assistant.steps?.map((step) =>
        step.status === 'running' ? { ...step, status: 'failed' } : step,
      )
      assistant.reasoningExpanded = false
    } finally {
      controller.signal.removeEventListener('abort', flushText)
      if (store.streamController === controller) {
        store.loading = false
        store.streamController = null
      }
      if (ownedController === controller) ownedController = undefined
    }
  }

  const stop = () => store.streamController?.abort()
  onBeforeUnmount(() => {
    if (ownedController && store.streamController === ownedController) ownedController.abort()
  })
  return { store, send, stop }
}
