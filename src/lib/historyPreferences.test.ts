import { describe, expect, it, vi } from 'vitest'
import {
  addProjects,
  archiveGroup,
  archivedSessions,
  forgetSystemPrompt,
  historySize,
  moveProject,
  pinGroup,
  pinnedSessions,
  readHistory,
  readProjectOrder,
  readSessionIds,
  readSystemPrompts,
  rememberHistory,
  saveSystemPrompts,
  setArchived,
  setPinned,
} from './historyPreferences'
import { historyPage, historyRows, projectChats, projectPage, recentProjects } from './historyRows'
import { search } from './claude'

describe('history sidebar', () => {
  it('seeds project order once and prepends only genuinely new directories', () => {
    expect(readProjectOrder('{')).toEqual([])
    const order = readProjectOrder(JSON.stringify(['C:\\One', 'C:/ONE/', null, '', 'D:/One', 4]))
    expect(order).toEqual(['c:/one', 'd:/one'])
    expect(addProjects(order, ['d:/One', 'C:/One/'])).toBe(order)
    expect(addProjects(order, ['d:/One'])).toBe(order)
    expect(addProjects(order, ['E:/三', 'D:/One', 'C:/Four', 'e:/三/'])).toEqual([
      'e:/三',
      'c:/four',
      ...order,
    ])
  })

  it('moves exactly one project across a filtered list and ignores invalid drops', () => {
    const order = ['a', 'hidden', 'b', 'c']
    expect(moveProject(order, 'a', 'b', true)).toEqual(['hidden', 'b', 'a', 'c'])
    expect(moveProject(order, 'c', 'a', false)).toEqual(['c', 'a', 'hidden', 'b'])
    expect(moveProject(order, 'b', 'c', false)).toBe(order)
    expect(moveProject(order, 'c', 'c', false)).toBe(order)
    expect(moveProject(order, 'a', 'gone', false)).toBe(order)
    expect(moveProject(order, 'gone', 'b', true)).toBe(order)
  })

  it('keeps the saved order through age cutoffs, activity and paging, and dates within a folder', () => {
    const now = Date.now()
    const order = Array.from({ length: 35 }, (_, i) => 'd:/' + i)
    const rows = order.map((cwd, i) => ({ id: String(i), title: cwd, cwd, updated: now - i }))
    const keep = (id: string) => id === '34' || id === 'active'
    const before = projectPage(historyRows(rows, now, keep), order, [], keep, 0)
    expect(before.visible.map((g) => g.key)).toEqual([...order.slice(0, 30), 'd:/34'])
    const old = now - 96 * 3600000
    rows[0].updated = old
    rows[32].updated = now + 500
    rows.push({ ...rows[0], id: 'active', updated: old - 1000 })
    const dates = historyRows(
      rows.sort((a, b) => b.updated - a.updated),
      now,
      keep,
    )
    const page = projectPage(dates, order, [], keep, 30)
    expect([...page.visible, ...page.extra].map((g) => g.key)).toEqual(order)
    const chats = projectChats(page.visible[0], 6, keep, 30)
    expect([...chats.visible, ...chats.extra].map((s) => s.id)).toEqual(['0', 'active'])
    expect(dates.all.recent[0].id).toBe('32')
  })

  it('expands for results, keeps the chat usable and restores separate saved widths', () => {
    expect(historySize(1024, false, 0, false, 0).width).toBe(256)
    expect(historySize(1024, false, 0, true, 0).width).toBe(369)
    expect(historySize(1024, false, 285, true, 423).width).toBe(423)
    expect(historySize(1024, false, 285, false, 423).width).toBe(285)
    expect(historySize(800, false, 498, true, 510).width).toBe(340)
    expect(historySize(500, true, 270, true, 546).width).toBe(452)
    expect(historySize(1920, false, 580, true, 0).width).toBe(640)
  })
  it('keeps the ordinary divider aligned with settings while search can fill the drawer', () => {
    expect(historySize(1200, false, 390, true, 512)).toMatchObject({ base: 390, width: 512 })
    expect(historySize(740, true, 540, true, 500)).toMatchObject({ base: 340, width: 500 })
    expect(historySize(740, true, 540, false, 500)).toMatchObject({ base: 340, width: 340 })
    expect(historySize(500, true, 378, false, 500).width).toBe(378)
  })
  it('offers the five newest distinct other projects with non-archived sessions', () => {
    const rows = ['D:/A', 'D:/B', 'D:/X', 'd:\\b', 'D:/C', 'D:/D', 'D:/E', 'D:/F', 'D:/G'].map(
      (cwd, i) => ({ id: String(i), cwd, title: cwd, updated: 10 - i }),
    )
    expect(recentProjects(rows, 'd:\\a', new Set(['2']))).toEqual([
      'D:/B',
      'D:/C',
      'D:/D',
      'D:/E',
      'D:/F',
    ])
  })

  it('detaches a deleted preset from closed chats without disturbing other preferences', () => {
    const store: Record<string, string> = { 'cf:systemPrompts:bad': '{', 'cf:theme': 'dark' }
    vi.stubGlobal(
      'localStorage',
      Object.assign(store, {
        getItem: (k: string) => store[k],
        setItem: (k: string, value: string) => (store[k] = value),
        removeItem: (k: string) => delete store[k],
      }),
    )
    try {
      const key = 'user/审查.md'
      saveSystemPrompts('one', [key])
      saveSystemPrompts('two', ['user/Z.txt', key, 'user/A.txt'])
      saveSystemPrompts('three', ['user/审查.md.txt'])
      forgetSystemPrompt(key)
      expect(store['cf:systemPrompts:one']).toBeUndefined()
      expect(readSystemPrompts('two')).toEqual(['user/Z.txt', 'user/A.txt'])
      expect(readSystemPrompts('three')).toEqual(['user/审查.md.txt'])
      expect(store['cf:systemPrompts:bad']).toBe('{')
      expect(store['cf:theme']).toBe('dark')
    } finally {
      vi.unstubAllGlobals()
    }
  })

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
      expect(readHistory(value)).toEqual({ mode: 'projects', collapsed: new Set([archiveGroup]) })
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
    expect([...value.collapsed]).toEqual([archiveGroup, 'd:/test/demo', 'd:/work/demo'])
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
    for (const raw of [null, '{', 'null', '123', '{}']) expect(readSessionIds(raw)).toEqual([])
    expect(readSessionIds('["", "draft:1", 3, null, "s1"]')).toEqual(['s1'])
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', { setItem: (k: string, v: string) => store.set(k, v) })
    try {
      setPinned('draft:1', true)
      expect(store.size).toBe(0)
      setPinned('s1', true)
      setPinned('s2', true)
      setPinned('s1', true)
      expect(readSessionIds(store.get('cf:pinnedSessions')!)).toEqual(['s1', 's2'])
      setPinned('s1', false)
      expect(readSessionIds(store.get('cf:pinnedSessions')!)).toEqual(['s2'])
      const { collapsed } = readHistory(JSON.stringify({ collapsed: [pinGroup, 'C:/Pinned'] }))
      expect([...collapsed]).toEqual([archiveGroup, pinGroup, 'c:/pinned'])
    } finally {
      pinnedSessions.clear()
      vi.unstubAllGlobals()
    }
  })

  it('keeps archives independent of pin order and remembers explicit disclosure across modes', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', { setItem: (k: string, v: string) => store.set(k, v) })
    try {
      setArchived('draft:1', true)
      expect(store.size).toBe(0)
      setPinned('s1', true)
      setPinned('s2', true)
      setArchived('s1', true)
      setArchived('s1', true)
      expect(readSessionIds(store.get('cf:archivedSessions')!)).toEqual(['s1'])
      const { collapsed } = readHistory('{"mode":"recents","collapsed":["@pinned"]}')
      expect(collapsed.delete(archiveGroup)).toBe(true)
      rememberHistory('projects', collapsed)
      expect(readHistory(store.get('cf:historyView')!).collapsed).toEqual(new Set([pinGroup]))
      collapsed.add(archiveGroup)
      rememberHistory('recents', collapsed)
      expect(readHistory(store.get('cf:historyView')!).collapsed).toEqual(collapsed)
      setArchived('s1', false)
      expect(archivedSessions.size).toBe(0)
      expect(readSessionIds(store.get('cf:archivedSessions')!)).toEqual([])
      expect([...pinnedSessions]).toEqual(['s1', 's2'])
    } finally {
      archivedSessions.clear()
      pinnedSessions.clear()
      vi.unstubAllGlobals()
    }
  })
})
