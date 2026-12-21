import { describe, expect, it, vi } from 'vitest'
import { pinGroup, pinnedSessions, readHistory, readPins, setPinned } from './historyPreferences'
import { historyPage, historyRows } from './historyRows'
import { search } from './claude'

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

  it('keeps pins across modes, search and the three-day cutoff without changing recency', () => {
    const now = Date.UTC(2026, 11, 20)
    const entries = ['pinned', 'other', 'regular', 'archive'].map((id, i) => ({
      id,
      title: 'Title ' + id,
      cwd: ['C:/A', 'C:/B', 'c:/a', 'C:/C'][i],
      updated: now - (i === 3 ? 96 : i) * 3600000,
    }))
    const before = structuredClone(entries)
    const pins = new Set(['pinned', 'missing', 'archive'])
    const groups = historyRows(entries, now, (id) => id === 'pinned', false, pins)
    expect(groups.pinned.map((s) => s.id)).toEqual(['archive', 'pinned'])
    expect(groups.all.recent.map((s) => s.id)).toEqual(['other', 'regular'])
    expect(groups.recent.map((g) => g.key)).toEqual(['c:/a', 'c:/b'])
    // The active pin belongs to the pinned header only, never the project summary.
    expect(groups.recent[0].recent.map((s) => s.id)).toEqual(['regular'])
    expect(groups.recent.flatMap((g) => g.recent)).toEqual([entries[2], entries[1]])
    expect(groups.older).toEqual([])
    expect(groups.all.older).toEqual([])

    const results = historyRows(search(entries, 'archive'), now, () => false, true, pins)
    expect(results.pinned).toEqual([entries[3]])
    expect(results.recent).toEqual([])
    expect([...pins]).toEqual(['pinned', 'missing', 'archive'])
    expect(entries).toEqual(before)
    pins.delete('archive')
    expect(historyRows(entries, now, () => false, false, pins).all.older).toEqual([entries[3]])
  })

  it('persists stable IDs in pin order and keeps the pinned disclosure independent of folders', () => {
    for (const raw of [null, '{', 'null', '123', '{}']) expect(readPins(raw)).toEqual([])
    expect(readPins('["", "draft:1", 3, null, "s1"]')).toEqual(['s1'])
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', { setItem: (k: string, v: string) => store.set(k, v) })
    try {
      setPinned('draft:1', true)
      expect(store.size).toBe(0)
      setPinned('s1', true)
      setPinned('s2', true)
      setPinned('s1', true)
      expect(readPins(store.get('cf:pinnedSessions')!)).toEqual(['s1', 's2'])
      setPinned('s1', false)
      expect(readPins(store.get('cf:pinnedSessions')!)).toEqual(['s2'])
      const { collapsed } = readHistory(JSON.stringify({ collapsed: [pinGroup, 'C:/Pinned'] }))
      expect([...collapsed]).toEqual([pinGroup, 'c:/pinned'])
    } finally {
      pinnedSessions.clear()
      vi.unstubAllGlobals()
    }
  })
})
