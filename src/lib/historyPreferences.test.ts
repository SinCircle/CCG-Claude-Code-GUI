import { describe, expect, it } from 'vitest'
import { readHistory } from './historyPreferences'
import { historyPage, historyRows } from './historyRows'

describe('history sidebar', () => {
  it('folds idle chats and whole projects only after three full days', () => {
    const now = Date.UTC(2026, 11, 19)
    const cutoff = now - 72 * 3600000
    const row = (id: string, cwd: string, updated: number) => ({ id, cwd, title: id, updated })
    const entries = [
      row('new', 'C:/A', now),
      row('boundary', 'C:/B', cutoff),
      row('old', 'c:\\a', cutoff - 1),
      row('other', 'D:/D', cutoff - 500),
      row('active', 'D:/E', cutoff - 600),
    ]
    const dates = historyRows(entries, now, (id) => id === 'active')
    expect(dates.recent.map((g) => g.key)).toEqual(['c:/a', 'c:/b', 'd:/e'])
    expect(dates.recent[0].older.map((s) => s.id)).toEqual(['old'])
    expect(dates.older.map((g) => g.key)).toEqual(['d:/d'])
    expect(dates.all.older.map((s) => s.id)).toEqual(['old', 'other'])
    const search = historyRows(entries, now, () => false, true)
    expect(search.all.recent).toEqual(entries)
    expect(search.older).toEqual([])
  })

  it('merges overflow and archived entries and keeps active rows visible exactly once', () => {
    const page = (limit: number) =>
      historyPage([1, 2, 3, 4, 5, 6], [7, 8, 9], 2, (id) => id === 4, limit)
    expect(page(0)).toEqual({ visible: [1, 2, 4], extra: [], count: 6 })
    expect(page(4).extra).toEqual([3, 5, 6, 7])
    expect(page(30).extra).toEqual([3, 5, 6, 7, 8, 9])
    expect(historyPage([], [1, 2], 6, () => false, 0).visible).toEqual([])
    expect(historyPage([1, 2], [], 6, () => false, 0).count).toBe(0)
  })

  it('defaults to expanded projects for missing or damaged preferences', () => {
    for (const value of [null, '{', 'null', '{"mode":"unknown","collapsed":1}']) {
      expect(readHistory(value)).toEqual({ mode: 'projects', collapsed: new Set() })
    }
  })

  it('keeps separate project paths and deduplicates Windows path variants', () => {
    const value = readHistory(
      JSON.stringify({
        mode: 'recents',
        collapsed: ['D:\\Test\\Demo', 'd:/test/demo/', 'D:/work/demo', '', null, 5],
      }),
    )
    expect(value.mode).toBe('recents')
    expect([...value.collapsed]).toEqual(['d:/test/demo', 'd:/work/demo'])
  })
})
