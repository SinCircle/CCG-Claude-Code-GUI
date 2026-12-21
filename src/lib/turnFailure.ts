import type { Lang } from './claude'

// The SDK can mark a result as an error even when its subtype is "success".
// Tool failures belong to their own call, not the enclosing turn.
export function turnFailed(event: any): boolean {
  if (event.type === 'assistant') return !!(event.isApiErrorMessage || event.error)
  return event.type === 'result' && (!!event.is_error || /^error_/.test(event.subtype))
}

// Pick only user-facing fields. Provider error envelopes can also contain
// request bodies, headers and debug metadata, which should never be printed.
function detail(value: any, depth = 0): string {
  if (!value || depth > 6) return ''
  const next = (item: unknown) => detail(item, depth + 1)
  if (Array.isArray(value)) return [...new Set(value.map(next).filter(Boolean))].join('\n')
  if (typeof value === 'object')
    return next(value.message) || next(value.text) || next(value.error) || next(value.detail)
  if (typeof value !== 'string') return ''
  const text = value.replace(/\x1b\[[0-9;]*m/g, '').trim()
  if (/^(?:success|error|failed|unknown|error_during_execution)[.!]?$/i.test(text)) return ''
  const envelope = text.match(/^(?:(?:API Error|HTTP):?\s*)?(\d{3})?\s*(\{[\s\S]*\})$/i)
  if (!envelope)
    return text
      .replace(
        /\b((?:authorization|x-api-key|api[_-]?key)["']?\s*[:=]\s*["']?(?:Bearer\s+)?|Bearer\s+)[^\s,;"']+/gi,
        '$1•••',
      )
      .replace(/\bsk-(?:ant-)?[\w-]{12,}/g, '•••')
  let reason = ''
  try {
    reason = next(JSON.parse(envelope[2]))
  } catch {
    // A truncated response can still have a useful HTTP status.
  }
  return [envelope[1] && 'HTTP ' + envelope[1], reason].filter(Boolean).join(' · ')
}

export function failureDetail(event: any): string {
  const blocks = event.message?.content
  const content = Array.isArray(blocks) ? blocks.filter((b) => b?.type === 'text') : blocks
  return (
    detail(content) ||
    detail(event.errors) ||
    detail(event.result) ||
    detail(event.error) ||
    event.ccgRetryCause ||
    ''
  )
}

const fallback: Record<string, [string, string]> = {
  error_max_turns: ['已达到本次请求的轮次上限。', 'The turn limit was reached.'],
  error_max_budget_usd: ['已达到本次请求的预算上限。', 'The budget limit was reached.'],
  error_max_structured_output_retries: [
    '多次尝试后仍未得到符合格式要求的输出。',
    'The structured output retry limit was reached.',
  ],
  ccg_exit: ['Claude Code 意外退出，未返回原因。', 'Claude Code exited without an explanation.'],
}

export function failureLabel(kind: string, lang: Lang): string {
  return (
    fallback[kind]?.[lang === 'zh' ? 0 : 1] ||
    (lang === 'zh'
      ? 'Claude Code 执行出错，未返回具体原因。'
      : 'Claude Code did not provide an error message.')
  )
}
