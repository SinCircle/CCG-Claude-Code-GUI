import { describe, expect, it, vi } from 'vitest'
import {
  axisLimit,
  boundaries,
  durationLimit,
  summarize,
  usageDuration,
  usageReader,
  type UsageDay,
} from './usage'

const dates = boundaries(new Date(2026, 0, 2, 23, 59))
const empty = (): UsageDay => ({ sessions: [], messages: {}, tools: 0, durationMs: 0, models: [] })

describe('Claude usage', () => {
  it('shows the latest chart immediately during one shared background refresh', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
    try {
      const scan = vi.fn(async () => ({ days: Array.from({ length: 90 }, empty), partial: false }))
      const read = usageReader(scan)
      const first = await read(dates)
      clock.mockReturnValue(30_001)
      const refresh = read(dates)
      expect(read.peek(dates)).toBe(first)
      expect(read(dates)).toBe(refresh)
      expect(read(dates, true)).toBe(refresh)
      const next = await refresh
      expect(next).not.toBe(first)
      expect(read.peek(dates)).toBe(next)
      expect(scan).toHaveBeenCalledTimes(2)
    } finally {
      clock.mockRestore()
    }
  })
  it('shares in-flight reads, retries failures and invalidates on refresh or a changed midnight', async () => {
    let calls = 0
    const read = usageReader(async () => {
      if (++calls === 2) throw Error('offline')
      return { days: Array.from({ length: 90 }, empty), partial: false }
    })
    const first = read(dates)
    expect(read([...dates], true)).toBe(first)
    const snapshot = await first
    expect(read.peek(dates)).toBe(snapshot)
    expect(read(dates)).toBe(first)
    const refresh = read(dates, true)
    expect(read.peek(dates)).toBe(snapshot)
    await expect(refresh).rejects.toThrow('offline')
    expect(read.peek(dates)).toBe(snapshot)
    await read(dates)
    const tomorrow = boundaries(new Date(2026, 0, 3))
    expect(read.peek(tomorrow)).toBeUndefined()
    await read(tomorrow)
    expect(read.peek(dates)).toBeUndefined()
    expect(calls).toBe(4)
  })
  it('covers 90 local dates including today across a year boundary', () => {
    expect(dates).toHaveLength(91)
    expect(dates[89]).toBe(new Date(2026, 0, 2).getTime())
    expect(dates[90]).toBe(new Date(2026, 0, 3).getTime())
    expect(dates[83]).toBe(new Date(2025, 11, 27).getTime())
    expect(dates.every((time, i) => !i || time > dates[i - 1])).toBe(true)
  })

  it('deduplicates sessions across days and keeps cache counts separate', () => {
    const days = Array.from({ length: 90 }, empty)
    const model = { model: 'chat', input: 44, output: 11, cacheWrite: 9, cacheRead: 100 }
    days[82] = { ...empty(), messages: { [dates[82]]: 12 }, sessions: [55] }
    days[83] = {
      sessions: [0, 1],
      messages: { [dates[83]]: 2 },
      tools: 5,
      durationMs: 30000,
      models: [model],
    }
    days[89] = {
      sessions: [0, 8],
      messages: { [new Date(2026, 0, 2, 22, 30).getTime()]: 1 },
      tools: 1,
      durationMs: 60000,
      models: [model, { ...model, model: 'other' }],
    }
    const week = summarize(days, dates, 7)
    expect(week.trend).toHaveLength(7)
    expect(week.trend[0]).toEqual({
      date: dates[83],
      messages: 2,
      sessions: 2,
      tools: 5,
      tokens: 164,
      durationMs: 30000,
    })
    expect(week.active).toBe(2)
    expect(week.hours[4][22]).toBe(1)
    expect(week.hours[5][0]).toBe(2)
    expect(week.hours.flat().reduce((sum, n) => sum + n, 0)).toBe(3)
    expect(week.totals).toEqual({ messages: 3, sessions: 3, tools: 6, tokens: 492, durationMs: 90000 })
    expect(week.tokens).toEqual({ input: 132, output: 33, cacheWrite: 27, cacheRead: 300 })
    expect(week.models.map((m) => [m.model, m.total])).toEqual([
      ['chat', 328],
      ['other', 164],
    ])
    expect(summarize(days, dates, 30).totals.messages).toBe(15)
    expect(summarize(days, dates, 90).totals.sessions).toBe(4)
  })

  it('keeps time across the selected dates, with compact and precise values', () => {
    const days = Array.from({ length: 90 }, empty)
    days[82].durationMs = 3600000
    days[89].durationMs = 62001
    expect(summarize(days, dates, 7).totals.durationMs).toBe(62001)
    expect(summarize(days, dates, 30).totals.durationMs).toBe(3662001)
    expect(usageDuration(3662001, true)).toBe('1h 1m 2s')
    expect(usageDuration(5400000)).toBe('1.5h')
    expect(usageDuration(610)).toBe('<1s')
    expect(usageDuration(0)).toBe('0s')
    for (const ms of [0, 999, 111000, 6300000, 92000000]) {
      expect(durationLimit(ms)).toBeGreaterThanOrEqual(Math.max(1, ms))
    }
  })

  it('keeps empty ranges and tools without model usage legible', () => {
    const days = Array.from({ length: 90 }, empty)
    expect(summarize(days, dates, 30).active).toBe(0)
    days[89].tools = 2
    expect(summarize(days, dates, 7)).toMatchObject({
      active: 1,
      models: [],
      totals: { tokens: 0, tools: 2 },
    })
    for (const n of [0, 1, 5, 11, 1000, 5012345678]) {
      expect(axisLimit(n)).toBeGreaterThanOrEqual(Math.max(1, n))
      expect(axisLimit(n) % 2).toBe(0)
    }
  })
})
