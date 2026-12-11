import { onScopeDispose, shallowRef } from 'vue'
import { getTicketMessageSummaries, type TicketMessageSummary } from '@/api/ticketMessages'
import { getAuthSessionVersion } from '@/utils/request/token'

export function useTicketMessageSummaries() {
  const summaries = shallowRef<Record<string, TicketMessageSummary>>({})
  let pending: AbortController | undefined

  function clear() {
    pending?.abort()
    summaries.value = {}
  }

  async function load(ids: string[]) {
    pending?.abort()
    if (!ids.length) {
      summaries.value = {}
      return
    }
    const session = getAuthSessionVersion()
    const request = new AbortController()
    pending = request
    try {
      const items = await getTicketMessageSummaries(ids, request.signal)
      if (!request.signal.aborted && session === getAuthSessionVersion()) {
        summaries.value = Object.fromEntries(items.map((item) => [item.ticketId, item]))
      }
    } catch {
      if (!request.signal.aborted && session === getAuthSessionVersion()) summaries.value = {}
    }
  }

  onScopeDispose(clear)
  return { summaries, loadSummaries: load, clearSummaries: clear }
}
