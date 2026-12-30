import { describe, it, expect } from 'vitest'
import { globalBypassConfirmed, projectPermission, rememberPermission, readToolbar } from './preferences'
import { retryReason } from './retry'
describe('last selected permission', () => {
  function storage(seed: Record<string, string> = {}) {
    const cache = new Map(Object.entries(seed))
    const read = (key: string) => cache.get(key) ?? ''
    const set = (cwd: string, mode: string) => rememberPermission(mode, cwd, (k, v) => cache.set(k, v))
    return { read, set }
  }
  it('applies the last explicit choice across folders, including stale project preferences', () => {
    const { read, set } = storage({
      lastPermission: 'plan',
      'permission:d:/one': 'bypass:d:/one',
      'permission:d:/two': 'default',
    })
    set('D:/three', 'bypassPermissions')
    expect(globalBypassConfirmed(read)).toBe(true)
    for (const cwd of ['D:/one', 'D:/two', 'D:/three/child', 'E:/other'])
      expect(projectPermission(cwd, read)).toBe('bypassPermissions')
    for (const mode of ['auto', 'plan', 'acceptEdits', 'dontAsk', 'default']) {
      set('E:/other', mode)
      expect(globalBypassConfirmed(read)).toBe(false)
      expect(projectPermission('D:/one', read)).toBe(mode)
      expect(projectPermission('D:/two', read)).toBe(mode)
      expect(projectPermission('D:/three', read)).toBe(mode)
    }
  })
  it('prefers the last ordinary selection over older per-project choices during migration', () => {
    const { read } = storage({ lastPermission: 'auto', 'permission:d:/one': 'plan' })
    expect(projectPermission('D:/one', read)).toBe('auto')
    expect(projectPermission('D:/other', read)).toBe('auto')
    const local = storage({ 'permission:d:/one': 'plan' })
    expect(projectPermission('D:/one', local.read)).toBe('plan')
    expect(projectPermission('D:/other', local.read)).toBe('')
  })
  it.each([
    ['lastPermission', ''],
    ['permission:d:/one', 'auto'],
  ])(
    'keeps legacy %s bypass consent scoped to the exact directory until a manual choice',
    (key, fallback) => {
      const { read, set } = storage({ lastPermission: fallback, [key]: 'bypass:d:/one' })
      expect(projectPermission('D:/ONE/', read)).toBe('bypassPermissions')
      expect(projectPermission('D:\\One\\', read)).toBe('bypassPermissions')
      expect(projectPermission('D:/one/child', read)).toBe(fallback)
      expect(projectPermission('D:/other', read)).toBe(fallback)
      expect(globalBypassConfirmed(read)).toBe(false)
      set('D:/two', 'plan')
      expect(projectPermission('D:/one', read)).toBe('plan')
    },
  )
  it('ignores unknown values, unscoped legacy bypass and writes from outside projects', () => {
    const { read, set } = storage({
      lastPermission: 'bypassPermissions',
      'permission:d:/one': 'bypassPermissions',
    })
    set('', 'bypassPermissions')
    set('D:/one', 'unknown')
    expect(projectPermission('D:/one', read)).toBe('')
    expect(globalBypassConfirmed(read)).toBe(false)
    set('D:/one', 'auto')
    set('D:/one', '')
    expect(projectPermission('D:/two', read)).toBe('auto')
    expect(projectPermission('', read)).toBe('')
  })
  it('never promotes a display snapshot to a launch option', () => {
    const raw = JSON.stringify({ model: 'A', effort: 'high', permission: 'bypassPermissions' })
    const read = (key: string) => (key === 'toolbar:d:/one' ? raw : '')
    expect(readToolbar('D:/one', read)).toEqual({ model: 'A', effort: 'high', permission: '' })
    expect(projectPermission('D:/one', read)).toBe('')
    expect(readToolbar('D:/two', read)).toBeUndefined()
    expect(readToolbar('D:/one', () => '{bad')).toBeUndefined()
  })
  it('does not let a temporary mode in the toolbar replace the last manual choice', () => {
    const { read, set } = storage({
      'toolbar:d:/one': JSON.stringify({ model: 'A', effort: 'high', permission: 'plan' }),
    })
    set('D:/two', 'acceptEdits')
    expect(readToolbar('D:/one', read)?.permission).toBe('plan')
    expect(projectPermission('D:/one', read)).toBe('acceptEdits')
  })
})
describe('retry reason', () => {
  it('explains CLI error statuses and connection failures', () => {
    expect(retryReason({ attempt: 2, error_status: 529, error: 'api_error' }, 'zh')).toBe(
      '正在重试 2 529 服务过载',
    )
    expect(retryReason({ attempt: 2, error_status: 502 }, 'en')).toBe('Retrying 2 502 Bad gateway')
    expect(retryReason({ attempt: 1, error: 'rate_limit' }, 'en')).toBe('Retrying 1 Rate limited')
    expect(retryReason({ error: 'ECONNRESET' }, 'zh')).toBe('正在重试 网络连接异常')
  })
  it('does not show a fabricated cause or sensitive free-form diagnostics', () => {
    expect(retryReason({ attempt: 3, error: 'unknown' }, 'en')).toBe('Retrying 3')
    expect(retryReason({ attempt: 3, error: { message: 'Detailed message: secret' } }, 'en')).toBe(
      'Retrying 3',
    )
  })
})
