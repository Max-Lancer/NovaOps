import { HttpResponse } from 'msw'
import type { AgentSseEvent } from '@/types/agent'

export type MockSseWriter = {
  send: (name: AgentSseEvent, data: Record<string, unknown>) => void
  close: () => void
}

export const mockSseResponse = (connect: (writer: MockSseWriter) => () => void) => {
  const encoder = new TextEncoder()
  let cleanup: (() => void) | undefined
  let closed = false
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      cleanup = connect({
        send(name, data) {
          if (!closed) controller.enqueue(encoder.encode(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`))
        },
        close() {
          if (closed) return
          closed = true
          cleanup?.()
          controller.close()
        },
      })
    },
    cancel() {
      closed = true
      cleanup?.()
    },
  })
  return new HttpResponse(body, {
    headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
  })
}
