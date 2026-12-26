import type { Lang } from './claude'
import { errorTitle } from './retry'

// Live stream-json uses snake_case, saved conversations use camelCase.
function apiStatus(event: any) {
  const value =
    event.api_error_status ?? event.apiErrorStatus ?? event.error_status ?? event.error?.status
  return /^[45]\d{2}$/.test(String(value)) ? String(value) : ''
}

// The SDK can mark a result as an error even when its subtype is "success".
// Tool failures belong to their own call, not the enclosing turn.
export function turnFailed(event: any): boolean {
  if (event?.type === 'assistant')
    return !!(event.isApiErrorMessage || event.is_api_error_message || event.error || apiStatus(event))
  return (
    event?.type === 'result' && (!!event.is_error || /^error_/.test(event.subtype) || !!apiStatus(event))
  )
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
  if (/^(?:success|error|failed|unknown|error_during_execution|\[object Object\])[.!]?$/i.test(text))
    return ''
  const prefix = text.match(/^(?:(?:API Error|HTTP):?\s*)?([45]\d{2})(?=\s|$|[{:·-])[\s:·-]*/i)
  const body = text
    .slice(prefix?.[0].length ?? 0)
    .replace(/^API Error:\s*/i, '')
    .trim()
  let reason = ''
  if (/^(?:\[\s*)?\{/.test(body)) {
    try {
      // Some gateways append a request id after the JSON response.
      const end = body.lastIndexOf(body.startsWith('[') ? ']' : '}')
      reason = next(JSON.parse(body.slice(0, end + 1)))
    } catch {
      // A truncated provider envelope can contain request headers or payloads.
    }
  } else if (!/^<(?:!doctype|html|head|body|title|h1)\b/i.test(body)) {
    reason = body
      .replace(
        /\b((?:authorization|x-api-key|api[_-]?key|access[_-]?token)["']?\s*[:=]\s*["']?(?:Bearer\s+)?|Bearer\s+)[^\s,;"']+/gi,
        '$1•••',
      )
      .replace(/\bsk-(?:ant-)?[\w-]{12,}/g, '•••')
  }
  return [prefix && 'HTTP ' + prefix[1], reason].filter(Boolean).join(' · ')
}

export function failureDetail(event: any): string {
  const blocks = event.message?.content
  const content = Array.isArray(blocks) ? blocks.filter((b) => b?.type === 'text') : blocks
  const status = apiStatus(event)
  const reason = detail(content) || detail(event.errors) || detail(event.result) || detail(event.error)
  if (status && !/^HTTP \d{3}\b/.test(reason))
    return ['HTTP ' + status, reason].filter(Boolean).join(' · ')
  return reason || event.ccgRetryCause || ''
}

// The title stays short in narrow side panels. The original, sanitized
// provider explanation remains selectable and available to Copy.
export function failureSummary(text: string, kind: string, lang: Lang) {
  const code = /^(?:HTTP )?([45]\d{2})\b[\s·:]*/.exec(text)
  const status = code?.[1] ?? ''
  const message = text.slice(code?.[0].length ?? 0).trim()
  const title = errorTitle(status, message, lang) || (lang === 'zh' ? '请求失败' : 'Request failed')
  const reason = message || (status ? '' : failureLabel(kind, lang))
  // Keep the original in Copy, but don't repeat a stock status in two languages.
  const label = reason
    .toLowerCase()
    .replace(/[.。]$/, '')
    .replaceAll('_', ' ')
  const redundant =
    label === title.toLowerCase() || label === errorTitle(status, message, 'en')?.toLowerCase()
  return {
    status,
    title,
    detail: redundant ? '' : reason,
  }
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
