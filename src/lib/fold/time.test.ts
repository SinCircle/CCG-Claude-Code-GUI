import { expect, it } from 'vitest'
import { Feed, liveGroupFor } from './feed'
import { eventTime, timeDividers, timeLabel } from './time'

const local = (day: number, hour: number, minute: number, second = 0) =>
  new Date(2026, 11, day, hour, minute, second).toISOString()
const user = (timestamp?: string) => ({ type: 'user', timestamp, message: { content: 'hello' } })
const reply = (timestamp?: string) => ({ type: 'assistant', timestamp, message: { content: 'answer' } })
const tool = (id: string, timestamp: string) => ({
  type: 'assistant',
  timestamp,
  message: { content: [{ type: 'tool_use', name: 'Read', id, input: {} }] },
})
const done = (id: string, timestamp: string) => ({
  type: 'user',
  timestamp,
  message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
})

it('reads real top-level ISO times, including offsets, without guessing for undated rows', () => {
  expect(eventTime('2026-12-19T09:12:00.500+08:00')).toBe(Date.parse('2026-12-19T01:12:00.500Z'))
  for (const value of [undefined, null, 0, '0', '2026-02-30T09:00:00Z', '2026-12-19', 'not a time']) {
    expect(eventTime(value)).toBeUndefined()
  }
  const rows = new Feed().update([
    {
      type: 'ccg_notice',
      text: 'History preview · skipped incomplete or oversized records',
      timestamp: local(1, 8, 0),
    },
    { type: 'user', message: { content: 'untimed', timestamp: local(1, 8, 1) } },
    { ...user(local(1, 8, 5)), isMeta: true },
    reply('bad timestamp'),
    user(local(1, 9, 12)),
  ])
  expect(rows.map((r) => r.kind)).toEqual(['notice', 'user', 'assistant', 'user'])
  expect(timeDividers(rows).size).toBe(0)
})

it('marks the opening prompt and subsequent prompts after half an hour of inactivity', () => {
  const rows = new Feed().update([
    user(local(19, 9, 12)),
    reply(local(19, 10, 12)),
    user(local(19, 10, 41, 59)),
    reply(local(19, 10, 42)),
    user(local(19, 11, 12)),
    reply(local(19, 11, 13)),
    user(local(19, 11, 16)),
  ])
  const expected = [[rows[4].key, Date.parse(local(19, 11, 12))]]
  expect([...timeDividers(rows)]).toEqual([[rows[0].key, Date.parse(local(19, 9, 12))], ...expected])
  // A visible page can start at the actual break or anywhere within a turn.
  expect([...timeDividers(rows, 4)]).toEqual(expected)
  expect([...timeDividers(rows, 2)]).toEqual(expected)
  expect(timeDividers(rows, 5).size).toBe(0)
  expect([...timeDividers(rows.slice(4))]).toEqual(expected)
})

it('hides even the opening prompt and long pauses when time markers are off', () => {
  const rows = new Feed().update([user(local(19, 9, 0)), reply(local(19, 9, 1)), user(local(19, 10, 0))])
  expect(timeDividers(rows, 0, 'auto').size).toBe(2)
  expect(timeDividers(rows, 0, 'off').size).toBe(0)
})

it('marks each dated turn on the visible page without marking steers or undated prompts', () => {
  const rows = new Feed().update([
    user(local(19, 9, 0)),
    tool('read', local(19, 9, 1)),
    { ...user(local(19, 9, 2)), priority: 'next' },
    done('read', local(19, 9, 3)),
    reply(local(19, 9, 4)),
    user(),
    reply(local(19, 9, 5)),
    user(local(19, 9, 6)),
  ])
  const last = [rows.at(-1)!.key, Date.parse(local(19, 9, 6))]
  expect([...timeDividers(rows, 0, 'turn')]).toEqual([[rows[0].key, Date.parse(local(19, 9, 0))], last])
  expect([...timeDividers(rows, 1, 'turn')]).toEqual([last])
  expect([...timeDividers(rows, rows.length - 1, 'turn')]).toEqual([last])
})

it('uses actual idle time across month and year boundaries without splitting at midnight', () => {
  const rows = new Feed().update([
    user(local(31, 23, 59, 59)),
    reply(local(32, 0, 0)),
    user(local(32, 0, 4)),
    reply(local(32, 0, 5)),
    user(local(33, 0, 2)),
  ])
  expect([...timeDividers(rows).keys()]).toEqual([rows[0].key, rows[4].key])
})

it('formats local 12-hour English and 24-hour Chinese labels, including day rollover', () => {
  const today = new Date(2027, 0, 1, 9, 15)
  const stamp = new Date(2027, 0, 1, 9, 12).getTime()
  expect(timeLabel(stamp, 'zh', today)).toMatchObject({ day: '今天', clock: '09:12' })
  expect(timeLabel(stamp, 'en', today)).toMatchObject({ day: 'Today', clock: '9:12 AM' })
  expect(timeLabel(new Date(2027, 0, 1).getTime(), 'en', today).clock).toBe('12:00 AM')
  expect(timeLabel(new Date(2027, 0, 1, 12, 5).getTime(), 'en', today).clock).toBe('12:05 PM')
  const yesterday = new Date(2026, 11, 31, 23, 59).getTime()
  expect(timeLabel(yesterday, 'en', today)).toMatchObject({ day: 'Yesterday', clock: '11:59 PM' })
  expect(timeLabel(yesterday, 'zh', today)).toMatchObject({ day: '昨天', clock: '23:59' })
  expect(timeLabel(stamp, 'zh', new Date(2027, 0, 3)).day).toBe('1月1日')
  expect(timeLabel(stamp, 'en', new Date(2028, 0, 1)).day).toBe('Jan 1, 2027')
  expect(timeLabel(stamp, 'zh', new Date(2028, 0, 1)).day).toBe('2027年1月1日')
})

it('keeps one fold across long tool activity and ignores late and nested results', () => {
  const feed = new Feed()
  const events: any[] = [
    user(local(19, 9, 0)),
    tool('first', local(19, 9, 1)),
    tool('second', local(19, 9, 45)),
    done('second', local(19, 10, 1)),
  ]
  const groups = feed.update(events)
  expect(liveGroupFor(groups, true)?.actions).toHaveLength(2)
  expect(groups).toHaveLength(2)
  expect([...timeDividers(groups).keys()]).toEqual([groups[0].key])
  events.push(
    reply(local(19, 10, 2)),
    done('first', local(19, 11, 40)),
    { ...reply(local(19, 12, 0)), parent_tool_use_id: 'first' },
    user(local(19, 10, 35)),
  )
  const rows = feed.update(events)
  expect(rows.map((r) => r.kind)).toEqual(['user', 'group', 'assistant', 'user'])
  expect([...timeDividers(rows).keys()]).toEqual([rows[0].key, rows[3].key])
  expect([...timeDividers(rows, 1).keys()]).toEqual([rows[3].key])
})

it('keeps continuous work together when a tool spans midnight', () => {
  const rows = new Feed().update([
    user(local(19, 23, 58)),
    tool('read', local(19, 23, 59)),
    done('read', local(20, 0, 0)),
    reply(local(20, 0, 1)),
    user(local(20, 0, 2)),
  ])
  expect([...timeDividers(rows).keys()]).toEqual([rows[0].key])
})

it('does not let a final answer move the timestamp of the preceding group', () => {
  const rows = new Feed().update([
    tool('read', local(19, 9, 0)),
    done('read', local(19, 9, 1)),
    { type: 'result', result: 'Ready', timestamp: local(19, 9, 31) },
  ])
  expect(rows[0].through).toBe(Date.parse(local(19, 9, 1)))
  expect(timeDividers(rows).size).toBe(0)
})

it('measures a long stream from its result, not its initial text or the first prompt', () => {
  const rows = new Feed().display(
    [
      user(local(19, 9, 0)),
      reply(local(19, 9, 1)),
      { type: 'result', result: 'answer', timestamp: local(19, 10, 0) },
      user(local(19, 10, 1)),
    ],
    false,
  )
  expect(rows[1].timestamp).toBe(Date.parse(local(19, 9, 1)))
  expect(rows[1].through).toBe(Date.parse(local(19, 10, 0)))
  expect([...timeDividers(rows).keys()]).toEqual([rows[0].key])
})

it('uses completion of a folded turn without a separate final message', () => {
  const rows = new Feed().display(
    [
      user(local(19, 9, 0)),
      reply(local(19, 9, 1)),
      tool('read', local(19, 9, 2)),
      done('read', local(19, 9, 5)),
      { type: 'result', timestamp: local(19, 10, 0) },
      user(local(19, 10, 1)),
    ],
    false,
  )
  expect(rows[1]).toMatchObject({ kind: 'process', through: Date.parse(local(19, 10, 0)) })
  expect([...timeDividers(rows).keys()]).toEqual([rows[0].key])
})

it('starts the idle period when an ongoing request is interrupted', () => {
  const rows = new Feed().display(
    [
      user(local(19, 9, 0)),
      tool('read', local(19, 9, 1)),
      {
        type: 'user',
        timestamp: local(19, 10, 0),
        message: { content: '[Request interrupted by user]' },
      },
      user(local(19, 10, 1)),
    ],
    false,
  )
  expect([...timeDividers(rows).keys()]).toEqual([rows[0].key])
})

it('keeps a late steer beside its initial prompt in live and collapsed turns', () => {
  const feed = new Feed()
  const events = [
    user(local(19, 9, 0)),
    tool('read', local(19, 9, 1)),
    { ...user(local(19, 9, 55)), priority: 'next' },
  ]
  expect(timeDividers(feed.display(events, true)).size).toBe(1)
  const rows = feed.display(
    [...events, done('read', local(19, 10, 1)), reply(local(19, 10, 2)), user(local(19, 10, 31))],
    false,
  )
  expect([...timeDividers(rows).keys()]).toEqual([rows[0].key])
})

it('times a tool-only archive from the result after a steer', () => {
  const rows = new Feed().display(
    [
      user(local(19, 9, 0)),
      tool('read', local(19, 9, 1)),
      { ...user(local(19, 9, 10)), priority: 'next' },
      done('read', local(19, 10, 1)),
      user(local(19, 10, 2)),
    ],
    false,
  )
  expect([...timeDividers(rows).keys()]).toEqual([rows[0].key])
})

it('backfills an untimed streamed reply from a matching canonical event or final result only', () => {
  const f = new Feed()
  const events: any[] = [
    {
      type: 'stream_event',
      event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'answer' } },
    },
  ]
  const before = f.update(events)
  events.push(reply(local(19, 10, 12)), {
    type: 'result',
    result: 'answer',
    timestamp: local(19, 10, 14),
  })
  const after = f.update(events)
  expect(before[0].timestamp).toBeUndefined()
  expect(after).toHaveLength(1)
  expect(after[0].timestamp).toBe(Date.parse(local(19, 10, 12)))
  const resultOnly = f.update([
    reply(),
    { type: 'result', result: 'answer', timestamp: local(19, 10, 15) },
  ])
  expect(resultOnly[0].timestamp).toBe(Date.parse(local(19, 10, 15)))
})

it('marks the first real prompt after notices but never an arbitrary page start', () => {
  const rows = new Feed().update([
    { type: 'ccg_notice', text: 'Notice' },
    user(local(19, 9, 12)),
    reply(local(19, 9, 14)),
    user(local(19, 9, 15)),
  ])
  expect([...timeDividers(rows, 1)]).toEqual([[rows[1].key, Date.parse(local(19, 9, 12))]])
  expect(timeDividers(rows, 3).size).toBe(0)
})
