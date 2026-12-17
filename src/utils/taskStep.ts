//任务步骤 observationJson 的解析与耗时格式化：实时 SSE 与历史回放共用

export interface ParsedObservation {
  /** 引擎事件时间戳（毫秒 epoch）；旧格式记录无此字段 */
  at?: number
  observation: string
}

/**
 * 兼容两种落库格式：
 * - 新格式：{"at":123,"observation":{...}}（T8 起工具/总结步骤）
 * - 旧格式：裸 JSON 或任意文本
 */
export const parseStepObservation = (json: string | null | undefined): ParsedObservation => {
  if (!json) return { observation: '' }
  try {
    const parsed = JSON.parse(json) as Record<string, unknown>
    if (parsed && typeof parsed === 'object' && 'at' in parsed && 'observation' in parsed) {
      const observation = typeof parsed.observation === 'string'
        ? parsed.observation
        : JSON.stringify(parsed.observation)
      const at = typeof parsed.at === 'number' || (typeof parsed.at === 'string' && parsed.at.trim())
        ? Number(parsed.at) : NaN
      return { at: Number.isSafeInteger(at) && at >= 0 ? at : undefined, observation }
    }
  } catch {
    // 非 JSON 的历史文本按原样展示
  }
  return { observation: json }
}

export const formatDuration = (ms: number): string =>
  ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`

/**
 * 任务总耗时文本：优先用 plan→result 事件时间差（实时流），
 * 否则退化为首尾步骤的时间差（历史回放）。无可用时间戳返回 null。
 */
export const stepSpanText = (
  stepAts: Array<number | undefined>,
  planAt?: number,
  resultAt?: number,
): string | null => {
  if (planAt != null && resultAt != null && resultAt >= planAt) {
    return formatDuration(resultAt - planAt)
  }
  const valid = stepAts.filter((at): at is number => at != null && Number.isFinite(at))
  if (valid.length >= 2 && valid[valid.length - 1]! > valid[0]!) {
    return formatDuration(valid[valid.length - 1]! - valid[0]!)
  }
  return null
}

// 观察结果可能包含截断的 JSON、自由文本和凭证。仅提取已知统计字段。
export const observationSummary = (value: string, status: string): string => {
  if (status === 'PENDING') return '计划中的步骤，尚未执行。'
  if (status === 'FAILED') return '此步骤失败，请核对任务提示与审计记录。'
  if (!value) return '没有记录观察结果。'
  if (value.startsWith('执行成功但没有结果')) return '执行成功，未找到结果。'
  try {
    const data = JSON.parse(value)
    if (Array.isArray(data)) return `返回 ${data.length} 条记录。`
    for (const key of ['total', 'hits', 'count', 'items', 'records', 'chunks']) {
      const field = data?.[key]
      const count = Array.isArray(field) ? field.length : field
      if (Number.isSafeInteger(count) && count >= 0) {
        return key === 'chunks' ? `检索到 ${count} 个知识片段。` : `结果共 ${count} 条。`
      }
    }
  } catch { /* 旧版文本与截断结果不展示原文。 */ }
  return '已记录观察结果，摘要中隐藏原文。'
}
