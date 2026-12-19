import { describe, it, expect } from 'vitest'
import { storedPermission, launchPermission } from './preferences'
import { retryReason } from './retry'
describe('last selected permission', () => {
  it('keeps the last explicit choice while leaving unknown and uninitialized values to Claude Code', () => {
    for (const mode of ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk']) {
      expect(launchPermission(storedPermission(mode, 'D:/one'), 'D:/two')).toBe(mode)
    }
    for (const mode of ['', 'unknown', 'bypassPermissions'])
      expect(launchPermission(mode, 'D:/one')).toBe('')
  })
  it('only reuses the elevated selection in the exact project', () => {
    const key = storedPermission('bypassPermissions', 'D:\\One\\')
    expect(launchPermission(key, 'd:/one')).toBe('bypassPermissions')
    expect(launchPermission(key, 'd:/one/two')).toBe('')
    expect(launchPermission(key, 'd:/two')).toBe('')
    expect(storedPermission('bypassPermissions', '')).toBe('')
  })
})
describe('retry reason', () => {
  it('explains CLI error statuses and connection failures', () => {
    expect(retryReason({ attempt: 2, error_status: 529, error: 'api_error' }, 'zh')).toBe(
      '正在重试 · 2 · 529 服务过载',
    )
    expect(retryReason({ attempt: 1, error: 'rate_limit' }, 'en')).toBe('Retrying · 1 · Rate limited')
    expect(retryReason({ error: 'ECONNRESET' }, 'zh')).toContain('网络连接异常')
  })
  it('does not show a fabricated cause or sensitive free-form diagnostics', () => {
    expect(retryReason({ attempt: 3, error: 'unknown' }, 'en')).toBe('Retrying · 3')
    expect(retryReason({ attempt: 3, error: { message: 'Detailed message: secret' } }, 'en')).toBe(
      'Retrying · 3',
    )
  })
})
