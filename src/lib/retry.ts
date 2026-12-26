import type { Lang } from './claude'
const explanations: Record<string, [string, string]> = {
  '408': ['请求超时', 'Request timed out'],
  '429': ['请求过于频繁', 'Rate limited'],
  '500': ['服务内部错误', 'Server error'],
  '502': ['网关错误', 'Bad gateway'],
  '503': ['服务暂不可用', 'Service unavailable'],
  '504': ['网关超时', 'Gateway timed out'],
  '529': ['服务过载', 'Service overloaded'],
  '401': ['身份验证失败', 'Authentication failed'],
  '403': ['访问被拒绝', 'Access denied'],
  '400': ['请求无效', 'Invalid request'],
  '402': ['账户余额不足', 'Payment required'],
  '404': ['未找到请求的资源', 'Resource not found'],
  '413': ['请求内容过大', 'Request too large'],
}
export function errorTitle(code: string, raw: string, lang: Lang) {
  const known =
    explanations[code] ??
    (/overloaded/i.test(raw)
      ? explanations['529']
      : /rate.?limit/i.test(raw)
        ? explanations['429']
        : /timed?.?out/i.test(raw)
          ? explanations['408']
          : /authenticat|unauthori[sz]ed|invalid.*api.?key/i.test(raw)
            ? explanations['401']
            : /connection|network|ECONN|fetch failed|ENOTFOUND/i.test(raw)
              ? ['网络连接异常', 'Connection error']
              : /server_error|api_error/i.test(raw)
                ? explanations['500']
                : undefined)
  return known?.[lang === 'zh' ? 0 : 1]
}
export function retryCause(event: any, lang: Lang) {
  const code = String(event.error_status ?? event.status_code ?? event.error?.status ?? '')
  const raw = String(
    event.error?.type || event.error?.code || event.error?.message || event.error || event.reason || '',
  )
  const detail =
    errorTitle(code, raw, lang) ||
    (/^[\w-]{2,36}$/.test(raw) && !/unknown/i.test(raw) ? raw.replaceAll('_', ' ') : '')
  const status = /^\d{3}$/.test(code) ? code : ''
  return [status, detail].filter(Boolean).join(' ')
}
export function retryReason(event: any, lang: Lang) {
  return [lang === 'zh' ? '正在重试' : 'Retrying', event.attempt, retryCause(event, lang)]
    .filter(Boolean)
    .join(' · ')
}
