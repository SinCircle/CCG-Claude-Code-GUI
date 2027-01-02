import { expect, it } from 'vitest'
import { restoreTaskProgress } from '../taskState'
import { continuationText } from '../turnContinuation'
import { Feed, liveGroupFor, type Group } from './feed'
import { timeDividers } from './time'
import { directTools, disclosureKeys, processLabel, type ProcessRow, type TimelineRow } from './turns'

const user = (text: string, steer = false) => ({
  type: 'user',
  uuid: text,
  message: { content: text },
  priority: steer ? 'next' : undefined,
})
const queued = (prompt: string) => ({
  type: 'attachment',
  uuid: 'attachment-' + prompt,
  attachment: { type: 'queued_command', commandMode: 'prompt', source_uuid: prompt, prompt },
})
const say = (content: string) => ({ type: 'assistant', message: { content } })
const reply = (content: string) => ({ type: 'assistant', message: { content, stop_reason: 'end_turn' } })
const stop = (stop_reason: string) => ({
  type: 'stream_event',
  event: { type: 'message_delta', delta: { stop_reason } },
})
const read = (id: string) => ({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: id } }] },
})
const done = (id: string) => ({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: id, content: id + ' done' }] },
})
const result = (result: string, duration_ms = 1000) => ({ type: 'result', result, duration_ms })
// History lacks result envelopes. Give replay fixtures a timestamp per event.
const archived = <T extends object>(event: T, index: number) => ({
  ...event,
  timestamp: new Date(Date.UTC(2026, 10, 10, 9, 0, index)).toISOString(),
})
const summary = (rows: TimelineRow[]) =>
  rows.map((r) => (r.kind === 'group' || r.kind === 'process' ? r.kind : r.text))

const synthetic = (text: string) => ({
  type: 'assistant',
  message: { model: '<synthetic>', content: [{ type: 'text', text }] },
})

const command = '/autocompact 300k'
const receipt = 'Auto-compact window for Sonnet set to 300k tokens'

it('keeps the answer above a local command submitted as a late steer, even before its result', () => {
  const feed = new Feed()
  const events = [
    user('start'),
    say('checking'),
    read('a'),
    done('a'),
    say('answer'),
    user(command, true),
  ].map(archived)
  expect(summary(feed.display(events, true))).toContain('answer')
  const acknowledged = [...events, synthetic(receipt)]
  const completed = [...acknowledged, { ...result(receipt, 400000), num_turns: 0 }]
  for (const rows of [
    feed.display(acknowledged, true),
    feed.display(completed, false),
    new Feed().display(completed, false),
  ]) {
    expect(summary(rows)).toEqual(['start', 'process', 'answer', command, receipt])
    expect(summary((rows[1] as ProcessRow).rows)).toEqual(['checking', 'group'])
    expect(rows[2].kind).toBe('assistant')
    expect(rows[4].kind).toBe('notice')
  }
})

it('resolves a queued local command without borrowing its duration or closing active workers', () => {
  const prior = [
    user('start'),
    read('a'),
    done('a'),
    say('answer'),
    { ...result('answer', 18000), ccgContinues: true },
  ]
  const feed = new Feed()
  const live = feed.display(prior, true)
  const events = [...prior, user(command, true), synthetic(receipt)]
  const end = { ...result(receipt, 40), num_turns: 0 }
  feed.display(events, true)
  const rows = feed.display([...events, end], false)
  expect(summary(rows)).toEqual(['start', 'process', 'answer', command, receipt])
  expect(rows[1]).toMatchObject({ duration: 18000 })
  expect(live[2]).toMatchObject({ pending: 'continuation' })
  expect(summary(feed.display([...events, { ...end, ccgContinues: true }], true))).toEqual([
    'start',
    'group',
    'answer',
    command,
    receipt,
  ])
})

it('shows local output once across stream, zero-turn results and both transcript formats', () => {
  const content = `<local-command-stdout>${receipt}</local-command-stdout>`
  for (const events of [
    [synthetic(receipt), result(receipt)],
    [{ ...result(receipt), num_turns: 0 }],
    [{ type: 'system', subtype: 'local_command', content }],
    [{ type: 'system', subtype: 'local_command', content }, synthetic(receipt), result(receipt)],
    [user(content), result(receipt)],
  ]) {
    const rows = new Feed().display(
      [user(command), ...events, user('next'), say(receipt), result(receipt)],
      false,
    )
    expect(summary(rows)).toEqual([command, receipt, 'next', receipt])
    expect(rows.map((row) => row.kind)).toEqual(['user', 'notice', 'user', 'assistant'])
  }
})

it('never promotes a system receipt over model prose or consumes a real slash skill reply', () => {
  const rows = new Feed().display(
    [user('/review'), say('answer'), synthetic(receipt), result('answer')],
    false,
  )
  expect(summary(rows)).toEqual(['/review', 'answer', receipt])
  expect(rows.at(-1)?.kind).toBe('notice')
  expect(new Feed().display([user('/review'), result(receipt)], false).at(-1)?.kind).toBe('assistant')
  const child = { ...synthetic(receipt), parent_tool_use_id: 'tool' }
  expect(summary(new Feed().display([user(command), child], false))).toEqual([command])
})

it('moves only the CLI goal receipt to the footer, outside the work fold', () => {
  const feed = new Feed()
  const events: any[] = [user('/goal 完善世界观'), synthetic('Goal set: 完善世界观')]
  expect(summary(feed.display(events, true))).toEqual(['/goal 完善世界观'])
  expect(feed.goal).toBe('完善世界观')
  const end = { terminal_reason: 'completed', stop_reason: 'end_turn' }
  events.push(read('a'), done('a'), say('进展'), { ...result('进展'), ...end, ccgContinues: true })
  feed.display(events, false)
  expect(feed.goal).toBe('完善世界观')
  events.push(say('完成'), { ...result('完成'), ...end })
  const final = feed.display(events, false)
  expect(summary(final)).toEqual(['/goal 完善世界观', 'process', '完成'])
  expect(summary((final[1] as ProcessRow).rows)).toEqual(['group', '进展'])
  expect(feed.goal).toBe('')
})

it('restores, replaces and clears the current goal across history changes', () => {
  const feed = new Feed()
  const active = (condition: string) => ({ type: 'active_goal', value: { condition } })
  const original = [active('first'), user('/goal first')]
  const next = [...original, active('second'), { ...active('child'), agent_id: 'agent' }]
  expect(summary(feed.display(next, true))).toEqual(['/goal first'])
  expect(feed.goal).toBe('second')
  feed.update([...next, { type: 'active_goal', value: null }])
  expect(feed.goal).toBe('')
  feed.update(original)
  expect(feed.goal).toBe('first')
  feed.update([...original, synthetic('Goal cleared: first')])
  expect(feed.goal).toBe('')
  feed.update(next)
  feed.update([])
  expect(feed.goal).toBe('')
})

it('keeps user and model text and ignores a duplicated goal receipt in the result', () => {
  const feed = new Feed()
  const text = 'Goal set: Example'
  expect(summary(feed.display([user(text), say(text)], true))).toEqual([text, text])
  expect(feed.goal).toBe('')
  const receipt = synthetic(text)
  expect(summary(feed.display([user('/goal Example'), receipt, result(text)], false))).toEqual([
    '/goal Example',
  ])
  expect(summary(new Feed(true).display([receipt], true))).toEqual([text])
})

it('stacks consumed steers when reporting starts and preserves their order on completion', () => {
  const f = new Feed()
  const events: any[] = [user('start'), say('looking'), read('a'), user('steer1', true)].map(archived)
  const live = f.display(events, true)
  expect(summary(live)).toEqual(['start', 'looking', 'group', 'steer1'])
  expect(liveGroupFor(live, true)).toBe(live[2])
  events.push(
    done('a'),
    say('found'),
    read('b'),
    user('steer2', true),
    done('b'),
    archived(reply('answer'), 9),
  )
  const reporting = f.display(events, true)
  expect(summary(reporting)).toEqual(['start', 'steer1', 'steer2', 'process', 'answer'])
  expect(reporting[3]).toMatchObject({ duration: 9000 })
  events.push(result('answer', 461000))
  const final = f.display(events, false)
  expect(final.at(-1)?.key).toBe(reporting.at(-1)?.key)
  expect(disclosureKeys(final)).toEqual(disclosureKeys(reporting))
  expect(summary(final)).toEqual(['start', 'steer1', 'steer2', 'process', 'answer'])
  expect(final.slice(0, 3)).toMatchObject([{ uuid: 'start' }, { uuid: 'steer1' }, { uuid: 'steer2' }])
  const work = final[3] as ProcessRow
  expect(work.duration).toBe(461000)
  expect(summary(work.rows)).toEqual(['looking', 'group', 'found', 'group'])
  expect(work.rows[1].key).not.toBe(live[2].key)
  expect(disclosureKeys(final)).toEqual([work.key, work.rows[1].key, work.rows[3].key])
  expect(work.key).toBeLessThan(0)
  expect((live[2] as Group).actions[0].done).toBeUndefined()
  expect((work.rows[1] as Group).actions[0].output).toBe('a done')
})

it('keeps a split steer receipt live, hides its interim reply, and never uses only the last duration', () => {
  const f = new Feed()
  const events: any[] = [
    { ...user('one'), timestamp: '2026-11-10T11:00:00Z' },
    read('a'),
    done('a'),
    user('adjust', true),
    say('interim'),
    { ...result('interim', 4000), ccgContinues: true },
  ]
  expect(summary(f.display(events, true))).toEqual(['one', 'group', 'adjust', 'interim'])
  events.push(say('revised'), { ...result('revised', 3000), timestamp: '2026-11-10T11:00:08Z' })
  const final = f.display(events, false)
  expect(summary(final)).toEqual(['one', 'adjust', 'process', 'revised'])
  expect(final[2]).toMatchObject({ duration: 8000 })
  expect(summary((final[2] as ProcessRow).rows)).toEqual(['group', 'interim'])
})

it('does not merge a manually queued turn, even if the busy flag never goes low', () => {
  const f = new Feed()
  const events: any[] = [
    user('first'),
    say('checking'),
    read('a'),
    done('a'),
    result('first answer'),
    user('second'),
    say('working'),
    read('b'),
  ]
  const live = f.display(events, true)
  expect(summary(live)).toEqual(['first', 'process', 'first answer', 'second', 'working', 'group'])
  expect(liveGroupFor(live, true)).toBe(live.at(-1))
  events.push(done('b'), result('second answer'))
  const completed = f.display(events, false)
  expect(summary(completed)).toEqual([
    'first',
    'process',
    'first answer',
    'second',
    'process',
    'second answer',
  ])
  expect(completed[1]).toBe(live[1])
  expect(summary(f.display(events.slice(0, 5), false))).toEqual(['first', 'process', 'first answer'])
})

it('preserves pending work across an idle gap, a late receipt and an independent user turn', () => {
  const feed = new Feed()
  const pending = [
    user('start'),
    read('a'),
    done('a'),
    user('adjust', true),
    { ...result('working'), ccgContinues: true },
  ]
  const live = ['start', 'group', 'adjust', 'working']
  expect(summary(feed.display(pending, false))).toEqual(live)
  const resumed = [...pending, notification('worker')]
  expect(summary(feed.display(resumed, false))).toEqual([...live, 'group'])
  const history = [...resumed, user('next'), read('b'), done('b'), result('answer')]
  const expected = [...live, 'group', 'next', 'process', 'answer']
  expect(summary(feed.display(history, false))).toEqual(expected)
  expect(summary(new Feed().display(history, false))).toEqual(expected)
  const stopped = [...pending, { type: 'ccg_notice', text: 'Interrupted' }]
  expect(summary(feed.display(stopped, false))).toEqual([...live, 'Interrupted'])
})

it('replays staggered worker receipts without a Worked for divider between progress reports', () => {
  const launch = (id: string) => ({
    ...done(id),
    agentId: id,
    tool_use_result: { isAsync: true, status: 'async_launched' },
  })
  const note = (id: string) =>
    '<task-notification><task-id>' + id + '</task-id><status>completed</status></task-notification>'
  const reply = (id: string) => ({
    type: 'assistant',
    message: { id, stop_reason: 'end_turn', content: id },
  })
  const first = {
    type: 'attachment',
    attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: note('a') },
  }
  const events = [
    user('start'),
    read('tool'),
    done('tool'),
    say('checking'),
    ...['a', 'b', 'c', 'd', 'e', 'f'].map(launch),
    first,
    reply('one'),
    user('also consider this'),
    read('followup'),
    done('followup'),
    reply('adjusted'),
    user(note('b')),
    reply('two'),
    user(note('c')),
    reply('three'),
    user(note('d')),
    reply('four'),
    user(note('e')),
    reply('five'),
  ].map(archived)
  const feed = new Feed()
  const rows = feed.display(restoreTaskProgress(events), false)
  expect(rows.some((row) => row.kind === 'process')).toBe(false)
  expect(summary(rows)).toEqual([
    'start',
    'group',
    'checking',
    'group',
    'one',
    'also consider this',
    'group',
    'adjusted',
    'group',
    'two',
    'group',
    'three',
    'group',
    'four',
    'group',
    'five',
  ])
  const final = restoreTaskProgress([
    ...events,
    archived(user(note('f')), events.length),
    archived(reply('final'), events.length + 1),
  ])
  const finished = feed.display(final, false)
  expect(finished.filter((row) => row.kind === 'process')).toHaveLength(1)
  expect(summary(finished).slice(-2)).toEqual(['process', 'final'])
  expect(new Feed().display(final, false)).toEqual(finished)
})

it('replays historical turns with queued commands, deduplicating canonical user rows in either order', () => {
  for (const steer of [[queued('s')], [queued('s'), user('s')], [user('s'), queued('s')]]) {
    const events = [
      user('first'),
      say('start'),
      read('x'),
      done('x'),
      ...steer,
      say('more'),
      read('y'),
      done('y'),
      say('answer'),
      user('new'),
      say('next answer'),
    ].map(archived)
    const f = new Feed()
    const rows = f.display(events, false)
    expect(summary(rows)).toEqual(['first', 's', 'process', 'answer', 'new', 'next answer'])
    expect(rows[1]).toMatchObject({ kind: 'user', steer: true })
    if (steer.length === 2) expect(rows[1]).toMatchObject({ uuid: 's' })
    else expect(rows[1]).not.toHaveProperty('uuid')
    expect(summary((rows[2] as ProcessRow).rows)).toEqual(['start', 'group', 'more', 'group'])
    expect(summary(f.display(events, true))).toEqual(summary(rows))
  }
})

it('revises a provisional boundary if a queued-command marker arrives late', () => {
  const f = new Feed()
  const events = [
    user('first'),
    read('x'),
    done('x'),
    user('extra'),
    say('working'),
    read('y'),
    say('ok'),
  ].map(archived)
  const before = f.display(events, false)
  const after = f.display([...events, queued('extra')], false)
  expect(summary(before)).toEqual(['first', 'group', 'extra', 'process', 'ok'])
  expect(summary(after)).toEqual(['first', 'extra', 'process', 'ok'])
  expect(after[1]).toMatchObject({ uuid: 'extra', steer: true })
})

it('streams text in place until end_turn and keeps the disclosure through the receipt', () => {
  const feed = new Feed()
  const delta = (text: string) => ({
    type: 'stream_event',
    written_at: '2026-11-10T11:00:04Z',
    event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
  })
  const events: any[] = [
    { ...user('one'), timestamp: '2026-11-10T11:00:00Z' },
    read('a'),
    done('a'),
    {
      type: 'stream_event',
      event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    },
    delta(' '),
  ]
  const before = feed.display(events, true)
  expect(summary(before)).toEqual(['one', 'group'])
  events.push(delta('A'))
  const first = feed.display(events, true)
  expect(summary(first)).toEqual(['one', 'group', ' A'])
  expect(first[1]).toBe(before[1])
  events.push({ ...delta('B'), written_at: '2026-11-10T11:00:05Z' })
  const streaming = feed.display(events, true)
  expect(disclosureKeys(streaming)).toEqual(disclosureKeys(first))
  expect(streaming[1]).toBe(first[1])
  events.push(say(' AB'))
  expect(summary(feed.display(events, true))).toEqual(['one', 'group', ' AB'])
  events.push(stop('end_turn'))
  const reporting = feed.display(events, true)
  expect(summary(reporting)).toEqual(['one', 'process', ' AB'])
  expect(reporting[1]).toMatchObject({ duration: 4000, rows: [{ kind: 'group' }] })
  expect((reporting[1] as ProcessRow).rows[0]).toMatchObject({ actions: (before[1] as Group).actions })
  expect(reporting[2]).not.toHaveProperty('completion')
  expect(reporting[2].key).toBe(first[2].key)
  expect(new Feed().display(events, true)).toEqual(reporting)
  events.push(result(' AB', 6000))
  const final = feed.display(events, false)
  expect(summary(final)).toEqual(['one', 'process', ' AB'])
  expect(final[2].key).toBe(reporting[2].key)
  expect(final[1]).toMatchObject({ key: reporting[1].key, duration: 6000 })
})

it('keeps progress and subsequent tools open until a confirmed reply, including on remount', () => {
  const feed = new Feed()
  const progress = '接下来我会确认两点'
  const events: any[] = [user('one'), read('a'), done('a')].map(archived)
  events.push(archived(say(progress), 54))
  const first = feed.display(events, true)
  expect(summary(first)).toEqual(['one', 'group', progress])
  events.push(archived(read('b'), 55))
  const live = feed.display(events, true)
  expect(summary(live)).toEqual(['one', 'group', progress, 'group'])
  expect(live[1]).toBe(first[1])
  expect(liveGroupFor(live, true)).toBe(live.at(-1))
  expect(new Feed().display(events, true)).toEqual(live)
  events.push(archived(done('b'), 65), archived(say('answer'), 66))
  expect(summary(feed.display(events, true))).toEqual([...summary(live), 'answer'])
  events.push(archived(reply('table'), 67))
  const final = feed.display(events, true)
  expect(summary(final)).toEqual(['one', 'process', 'answer', 'table'])
  expect(final[1]).toMatchObject({ duration: 66000 })
  expect(summary((final[1] as ProcessRow).rows)).toEqual(['group', progress, 'group'])
  expect(new Feed().display(events, true)).toEqual(final)
})

it('waits for outstanding calls, pending workers and known tool preambles before folding', () => {
  const feed = new Feed()
  const events: any[] = [user('one'), read('a'), reply('still reading')].map(archived)
  expect(summary(feed.display(events, true))).toEqual(['one', 'group', 'still reading'])
  events.push(
    archived(done('a'), 3),
    archived({ ...reply('waiting'), ccgPendingWork: 'continuation' }, 4),
  )
  expect(summary(feed.display(events, true))).not.toContain('process')
  events.push(
    archived({ type: 'assistant', message: { content: 'checking', stop_reason: 'tool_use' } }, 5),
  )
  expect(summary(feed.display(events, true))).not.toContain('process')
  events.push(archived(read('b'), 6), archived(done('b'), 7), archived(reply('done'), 8))
  expect(summary(feed.display(events, true))).toEqual(['one', 'process', 'done'])
})

const streamText = (text: string) => ({
  type: 'stream_event',
  event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text } },
})

it.each(['tool_use', 'max_tokens', 'pause_turn'])(
  'keeps text provisional after %s and ignores end_turn from a child or an unrelated stream',
  (reason) => {
    const feed = new Feed()
    const events: any[] = [user('one'), read('a'), done('a'), streamText('Done')].map(archived)
    const expected = ['one', 'group', 'Done']
    events.push({ ...stop('end_turn'), parent_tool_use_id: 'worker' })
    expect(summary(feed.display(events, true))).toEqual(expected)
    events.push(stop(reason))
    expect(summary(feed.display(events, true))).toEqual(expected)
    events.push({ type: 'stream_event', event: { type: 'message_start' } }, stop('end_turn'))
    expect(summary(feed.display(events, true))).toEqual(expected)
    events.push(result('Done', 4000))
    expect(summary(feed.display(events, false))).toEqual(['one', 'process', 'Done'])
  },
)

it('retains pending work discovered before or at end_turn through an idle gap', () => {
  for (const atEnd of [false, true]) {
    const feed = new Feed()
    const events: any[] = [user('one'), read('a'), done('a'), streamText('checking')].map(archived)
    events.push(say('checking'), stop('end_turn'))
    events[atEnd ? 5 : 3].ccgPendingWork = 'continuation'
    const expected = ['one', 'group', 'checking']
    expect(summary(feed.display(events, true))).toEqual(expected)
    events.push({ ...result('checking'), ccgContinues: true })
    expect(summary(feed.display(events, false))).toEqual(expected)
    events.push(archived(reply('answer'), 9))
    expect(summary(feed.display(events, true))).toEqual(['one', 'process', 'answer'])
  }
})

it('honors a canonical tool_use that arrives after streamed text', () => {
  const feed = new Feed()
  const events: any[] = [user('one'), read('a'), done('a'), streamText('checking')].map(archived)
  const first = feed.display(events, true)
  events.push({ type: 'assistant', message: { content: 'checking', stop_reason: 'tool_use' } })
  expect(summary(feed.display(events, false))).toEqual(['one', 'group', 'checking'])
  expect(first.at(-1)).not.toHaveProperty('pending')
})

it.each([undefined, 0, -100, NaN, Infinity])(
  'keeps untimed work and steers in chronological order with duration %s',
  (duration_ms) => {
    const events = [
      user('start'),
      say('looking'),
      read('a'),
      done('a'),
      user('adjust', true),
      say('answer'),
      { type: 'result', result: 'answer', duration_ms },
    ]
    const expected = ['start', 'looking', 'group', 'adjust', 'answer']
    const feed = new Feed()
    expect(summary(feed.display(events.slice(0, -1), true))).toEqual(expected)
    expect(summary(feed.display(events, false))).toEqual(expected)
    expect(summary(new Feed().display(events.slice(0, -1), false))).toEqual(expected)
  },
)

it('keeps tool-bound prose in place through the next live report', () => {
  const feed = new Feed()
  const events = [
    user('one'),
    say('starting'),
    read('a'),
    done('a'),
    user('adjust', true),
    { type: 'assistant', message: { content: 'adjusting', stop_reason: 'tool_use' } },
    read('b'),
  ]
  const live = feed.display(events, true)
  expect(summary(live)).toEqual(['one', 'starting', 'group', 'adjust', 'adjusting', 'group'])
  const partial = events.slice(0, -1).map(archived)
  expect(summary(new Feed().display(partial, false))).toEqual(summary(live).slice(0, -1))
  expect(liveGroupFor(live, true)).toBe(live.at(-1))
  const answer = feed.display([...events, done('b'), say('verified')], true)
  expect(summary(answer)).toEqual([...summary(live), 'verified'])
})

it('keeps undated reports and their tool groups inline when tools resume', () => {
  const feed = new Feed()
  const events: any[] = [user('one'), read('a'), done('a'), say('checking')]
  const reporting = feed.display(events, true)
  expect(summary(reporting)).toEqual(['one', 'group', 'checking'])
  events.push(read('b'))
  const live = feed.display(events, true)
  expect(summary(live)).toEqual(['one', 'group', 'checking', 'group'])
  expect(live.slice(0, -1)).toEqual(reporting)
  expect(disclosureKeys(live)[0]).toBe(disclosureKeys(reporting)[0])
  expect(liveGroupFor(live, true)).toBe(live.at(-1))
  expect(new Feed().display(events, true)).toEqual(live)
  events.push(done('b'), say('answer'))
  const interim = feed.display(events, true)
  expect(summary(interim)).toEqual(['one', 'group', 'checking', 'group', 'answer'])
  expect(disclosureKeys(interim)).toEqual(disclosureKeys(live))
  const answer = feed.display([...events, result('answer', 5000)], false)
  expect(summary(answer)).toEqual(['one', 'process', 'answer'])
  expect(answer[1]).toMatchObject({ duration: 5000 })
  expect(summary((answer[1] as ProcessRow).rows)).toEqual(['group', 'checking', 'group'])
})

it('uses one disclosure and the full turn duration for a single completed tool group', () => {
  const history = [user('one'), read('a'), done('a'), read('b'), done('b'), say('answer')]
  const feed = new Feed()
  expect(summary(feed.display(history, true))).toEqual(['one', 'group', 'answer'])
  const rows = feed.display([...history, result('answer', 12345)], false)
  expect(summary(rows)).toEqual(['one', 'process', 'answer'])
  const process = rows[1] as ProcessRow
  expect(processLabel(process.duration, 'en')).toBe('Worked for 12s')
  expect(disclosureKeys(rows)).toEqual([process.key])
  expect(directTools(process)?.map((tool) => tool.toolUseId)).toEqual(['a', 'b'])
})

it('keeps running commands on the original tool and turn across progress, folding and new replies', () => {
  const feed = new Feed()
  const launch = (id: string) => ({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { description: 'Build' } }] },
  })
  const started = { type: 'system', subtype: 'task_started', task_id: 'job-a', tool_use_id: 'a' }
  const events = [user('one'), launch('a'), started, done('a'), say('Checking'), launch('b'), done('b')]
  const jobs = [
    { id: 'job-a', background: true },
    { id: 'job-b', toolUseId: 'b', background: true },
    { id: 'unrelated', background: true },
  ]
  const live = feed.display(events, true)
  const links = feed.commandLinks(jobs)
  expect(summary(live)).toEqual(['one', 'group', 'Checking', 'group'])
  expect(links.get((live[1] as Group).actions[0])).toBe(jobs[0])
  expect(links.get((live[3] as Group).actions[0])).toBe(jobs[1])
  const rows = feed.display(
    [
      ...events,
      result('Started', 5000),
      user('two'),
      launch('c'),
      done('c'),
      result('Done', 2000),
      { type: 'system', subtype: 'task_progress', task_id: 'job-a', description: 'Building' },
    ],
    false,
  )
  const [first, second] = rows.filter((row) => row.kind === 'process')
  const running = feed.commandLinks(jobs)
  expect(running.get((first.rows[0] as Group).actions[0])).toBe(jobs[0])
  const mixed = feed.commandLinks([{ ...jobs[0], background: false }, jobs[1]])
  expect(mixed.get((first.rows[0] as Group).actions[0])?.background).toBe(false)
  expect(processLabel(first.duration, 'en')).toBe('Worked for 5s')
  expect(processLabel(second.duration, 'en')).toBe('Worked for 2s')
  expect(processLabel(first.duration, 'zh')).toBe('用时 5秒')
  expect(feed.commandLinks([]).size).toBe(0)
})

it('leaves plain replies and all final paragraphs directly readable', () => {
  const history = [
    user('one'),
    say('first paragraph'),
    say('second paragraph'),
    user('two'),
    read('a'),
    done('a'),
    user('steer', true),
    say('part A'),
    say('part B'),
    user('three'),
    say('before'),
    read('b'),
    done('b'),
    say('part C'),
    say('part D'),
  ].map(archived)
  const rows = new Feed().display(history, false)
  expect(summary(rows)).toEqual([
    'one',
    'first paragraph',
    'second paragraph',
    'two',
    'steer',
    'process',
    'part A',
    'part B',
    'three',
    'process',
    'part C',
    'part D',
  ])
  expect(disclosureKeys(rows)).toHaveLength(3)
})

it('folds resumed work on a confirmed dated reply and excludes the pause from its duration', () => {
  const feed = new Feed()
  const events = [
    user('one'),
    say('checking'),
    read('a'),
    { type: 'ccg_notice', text: 'Interrupted', ccgInterrupted: true },
  ].map(archived)
  const stopped = ['one', 'checking', 'group', 'Interrupted']
  expect(summary(feed.display(events, false))).toEqual(stopped)
  expect(summary(feed.display(events, true))).toEqual(stopped)
  const resumed = [...events, archived(read('b'), 3595), archived(done('b'), 3596)]
  expect(summary(feed.display(resumed, true))).toEqual([...stopped, 'group'])
  resumed.push(archived(reply('answer'), 3598))
  const reporting = feed.display(resumed, true)
  expect(summary(reporting)).toEqual(['one', 'process', 'answer'])
  expect(reporting[1]).toMatchObject({ duration: 6000 })
  const final = [...resumed, archived(result('answer', 5000), 3600)]
  const rows = feed.display(final, false)
  expect(summary(rows)).toEqual(['one', 'process', 'answer'])
  expect(summary((rows[1] as ProcessRow).rows)).toEqual([...stopped.slice(1), 'group'])
  expect(rows[1]).toMatchObject({ duration: 8000 })
  expect(summary(feed.display([...final, user('two')], true))).toEqual([
    'one',
    'process',
    'answer',
    'two',
  ])
})

it('replays repeated stops and hidden continuations without counting the idle breaks', () => {
  const resume = { ...user(continuationText), uuid: undefined, isMeta: true }
  const history = [
    archived(user('one'), 0),
    archived(say('partial'), 1),
    archived(user('[Request interrupted by user]'), 2),
    archived(synthetic('No response requested.'), 599),
    archived(resume, 600),
    archived(read('a'), 603),
    archived(user('[Request interrupted by user for tool use]'), 604),
    archived(resume, 3600),
    archived(say('checking'), 3602),
    archived(read('b'), 3603),
    archived(done('b'), 3604),
    archived(say('answer'), 3606),
  ]
  const rows = new Feed().display(history, false)
  expect(summary(rows)).toEqual(['one', 'process', 'answer'])
  expect(rows[1]).toMatchObject({ duration: 12000 })
  expect(summary((rows[1] as ProcessRow).rows)).toEqual([
    'partial',
    'Interrupted',
    'group',
    'Interrupted',
    'checking',
    'group',
  ])
  expect(summary(new Feed(true).display(history, false))).not.toContain('process')
})

it('keeps real replies and unrelated command notices that match the CLI resume placeholder', () => {
  const text = 'No response requested.'
  const events = [user('one'), say('partial'), user('[Request interrupted by user]')]
  expect(summary(new Feed().display([...events, say(text), result(text)], false))).toEqual([
    'one',
    'process',
    text,
  ])
  expect(summary(new Feed().display([user('/command'), synthetic(text)], false))).toEqual([
    '/command',
    text,
  ])
})

it('keeps a forced stop visible until a resume and treats a typed continuation as a new turn', () => {
  const feed = new Feed()
  const stopped = [
    user('one'),
    read('a'),
    { type: 'ccg_notice', text: 'Process stopped.', ccgInterrupted: true },
    result(''),
  ].map(archived)
  const before = ['one', 'group', 'Process stopped.']
  expect(summary(feed.display(stopped, false))).toEqual(before)
  const reply = [read('b'), done('b'), say('answer'), result('answer')]
  expect(summary(feed.display([...stopped, ...reply], false))).toEqual(['one', 'process', 'answer'])
  const separate = feed.display([...stopped, user(continuationText), ...reply], false)
  expect(summary(separate)).toEqual([...before, continuationText, 'process', 'answer'])
})

it('folds background reports without crossing interruptions or changing embedded agent timelines', () => {
  const history = [
    user('one'),
    say('working'),
    read('a'),
    { type: 'ccg_notice', text: 'Interrupted' },
    user('two'),
    say('watching'),
    read('b'),
    done('b'),
    say('ready'),
    user('<task-notification><summary>update</summary></task-notification>'),
    say('update received'),
  ].map(archived)
  const rows = new Feed().display(history, false)
  expect(summary(rows)).toEqual([
    'one',
    'working',
    'group',
    'Interrupted',
    'two',
    'process',
    'update received',
  ])
  expect(summary((rows[5] as ProcessRow).rows)).toEqual(['watching', 'group', 'ready', 'group'])
  expect(summary(new Feed(true).display(history, false))).toContain('watching')
})

it('merges automatic wakeups under one prompt, keeping the entire report after the last tool', () => {
  const feed = new Feed()
  const events: any[] = [
    user('continue'),
    read('a'),
    done('a'),
    say('started'),
    result('started', 12000),
  ]
  const previous = feed.display(events, false)[1] as ProcessRow
  events.push({ type: 'system', subtype: 'task_notification', tool_use_id: 'a', status: 'completed' })
  expect(summary(feed.display(events, true))).toEqual(['continue', 'process', 'started'])
  events.push(say('first report'), result('first report', 5000))
  const first = feed.display(events, false)
  expect(summary(first)).toEqual(['continue', 'process', 'started', 'first report'])
  expect(first[1]).toMatchObject({ key: previous.key, duration: 17000 })
  events.push(read('check'))
  const live = feed.display(events, true)
  expect(summary(live)).toEqual(['continue', 'group', 'started', 'first report', 'group'])
  expect(liveGroupFor(live, true)).toBe(live.at(-1))
  events.push(
    done('check'),
    say('second report'),
    result('second report', 3000),
    say('answer'),
    say('table'),
    result('table', 2000),
  )
  const final = feed.display(events, false)
  expect(summary(final)).toEqual(['continue', 'process', 'second report', 'answer', 'table'])
  expect(final[1]).toMatchObject({ key: previous.key, duration: 22000 })
  expect(new Set(final.map((row) => row.key)).size).toBe(final.length)
  expect(summary((final[1] as ProcessRow).rows)).toEqual(['group', 'started', 'first report', 'group'])
  expect(summary(previous.rows)).toEqual(['group'])
  expect(new Feed().display(events, false)).toEqual(final)
})

const notification = (id: string) =>
  user(
    '<task-notification><tool-use-id>' +
      id +
      '</tool-use-id><summary>completed</summary></task-notification>',
  )

it('ignores child task receipts during replay without finalizing the main reply', () => {
  const history = [
    user('q'),
    { ...read('sub'), parent_tool_use_id: 'agent' },
    { ...done('sub'), parent_tool_use_id: 'agent', tool_use_result: { taskId: 'job' } },
    say('still working'),
  ]
  const feed = new Feed()
  const prior = feed.update(history)
  const rows = feed.update([
    ...history,
    notification('sub'),
    user('<task-notification><task-id>job</task-id><summary>done</summary></task-notification>'),
  ])
  expect(rows).toEqual(prior)
  expect(rows.at(-1)).not.toHaveProperty('completion')
})

it('replays consecutive reports with hidden reasoning and keeps later user turns independent', () => {
  const feed = new Feed()
  const events = [
    user('continue'),
    read('a'),
    done('a'),
    say('waiting'),
    ...['one', 'two', 'three'].flatMap((id) => [
      notification(id),
      { type: 'assistant', message: { content: [{ type: 'thinking' }] } },
      say(id),
    ]),
    say('details'),
    user('new'),
    say('new answer'),
  ].map(archived)
  const rows = feed.display(events, false)
  expect(summary(rows)).toEqual(['continue', 'process', 'three', 'details', 'new', 'new answer'])
  expect(summary((rows[1] as ProcessRow).rows)).toEqual([
    'group',
    'waiting',
    'group',
    'one',
    'group',
    'two',
    'group',
  ])
  expect(summary(feed.update(events))).toContain('two')
})

it('folds an archived workflow launch even when its saved status has already been updated', () => {
  const tool = {
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id: 'w', name: 'Workflow' }] },
  }
  const launch = {
    ...done('w'),
    tool_use_result: { taskId: 'wf', taskType: 'local_workflow', isAsync: true, status: 'completed' },
  }
  const feed = new Feed()
  const events = restoreTaskProgress(
    [user('start'), tool, launch, say('started'), notification('w'), say('resolved')].map(archived),
  )
  expect(summary(feed.display(events.slice(0, -1), false))).toEqual(['start', 'group', 'started'])
  const answer = feed.display(events, false)
  expect(summary(answer)).toEqual(['start', 'process', 'resolved'])
  expect(summary((answer[1] as ProcessRow).rows)).toEqual(['group', 'started'])
})

it('replays command progress, monitor output and a final multi-block answer as one task', () => {
  const notice = (id: string, body: string) =>
    user('<task-notification><task-id>' + id + '</task-id>' + body + '</task-notification>')
  const closed = '<status>completed</status>'
  const tool = (name: string) => ({ type: 'tool_use', name, id: name })
  const events = [
    user('cleanup'),
    { type: 'assistant', message: { content: [tool('PowerShell'), tool('Monitor')] } },
    { ...done('PowerShell'), tool_use_result: { backgroundTaskId: 'shell' } },
    { ...done('Monitor'), tool_use_result: { taskId: 'watch' } },
    say('18/54'),
    notice('shell', closed),
    notice('watch', '<event>84/84 <status>completed</status></event>'),
    say('cleanup complete'),
    say('table'),
    notice('watch', closed),
    say('monitor ended'),
    user('next'),
    say('unrelated'),
  ].map(archived)
  const feed = new Feed()
  const replay = restoreTaskProgress(events)
  expect(feed.display(replay.slice(0, 9), false).some((r) => r.kind === 'process')).toBe(false)
  const rows = feed.display(replay, false)
  expect(summary(rows)).toEqual([
    'cleanup',
    'process',
    'cleanup complete',
    'table',
    'monitor ended',
    'next',
    'unrelated',
  ])
  expect(summary((rows[1] as ProcessRow).rows)).toEqual(['group', '18/54', 'group'])
  expect(rows[1]).toMatchObject({ duration: 10000 })
  expect(new Feed().display(replay, false)).toEqual(rows)
})

it('keeps archived prose together across message IDs and paragraphs', () => {
  const sayId = (id: string, content: string) => ({
    type: 'assistant',
    message: { id, stop_reason: 'end_turn', content },
  })
  const rows = new Feed().display(
    [user('q'), sayId('a', 'intro'), sayId('b', 'text'), sayId('b', 'table')],
    false,
  )
  expect(summary(rows)).toEqual(['q', 'intro', 'text', 'table'])
})

it('preserves a completed reply across late notifications and user interventions', () => {
  const events = [user('q'), say('old'), result('old'), notification('a')]
  for (const steer of [false, true]) {
    const rows = new Feed().display(
      [...events, user('redirect', steer), say('new'), result('new')],
      false,
    )
    expect(summary(rows)).toEqual(['q', 'old', 'group', 'redirect', 'new'])
  }
  expect(summary(new Feed().display([...events, result('')], false))).toEqual(['q', 'old', 'group'])
  expect(
    summary(new Feed().display([...events, { type: 'ccg_notice', text: 'Interrupted' }], false)),
  ).toEqual(['q', 'old', 'group', 'Interrupted'])
})

it('keeps late subagent messages out of the original process and preserves prior snapshots', () => {
  const f = new Feed()
  const history = [user('q'), say('opening'), read('z'), say('ok'), result('ok'), user('next')]
  const prior = f.display(history, true)[1] as ProcessRow
  const rows = f.display([...history, { ...say('agent'), parent_tool_use_id: 'z' }, done('z')], true)
  expect(summary(rows)).toEqual(['q', 'process', 'ok', 'next'])
  expect((prior.rows[1] as Group).actions).toHaveLength(1)
  expect((rows[1] as ProcessRow).rows[1]).toMatchObject({
    actions: [{ done: true, output: 'z done' }],
  })
})

it('leaves the previous answer visible across manual compaction in live and archived turns', () => {
  for (const key of ['compact_metadata', 'compactMetadata']) {
    const feed = new Feed()
    const events = [
      user('old question'),
      say('looking'),
      read('a'),
      done('a'),
      say('old answer'),
      { type: 'system', subtype: 'compact_boundary', [key]: { trigger: 'manual' } },
      { ...user('private summary'), isCompactSummary: true },
    ].map(archived)
    const before = ['old question', 'process', 'old answer', 'compact_boundary']
    expect(summary(feed.display(events, true))).toEqual(before)
    const replay = [...events, user('follow-up'), say('new answer')]
    expect(summary(feed.display([...events, result('')], false))).toEqual(before)
    expect(summary(new Feed().display(replay, false))).toEqual([...before, 'follow-up', 'new answer'])
  }
})

it.each(['thinking', 'redacted_thinking'])('uses untimed %s only as live status', (type) => {
  const start = {
    type: 'stream_event',
    event: { type: 'content_block_start', index: 0, content_block: { type } },
  }
  for (const embedded of [false, true]) {
    const feed = new Feed(embedded)
    const events = [user('q'), start]
    const live = feed.display(events, true)
    expect(liveGroupFor(live, true)?.actions[0].role).toBe('thought')
    const stop = { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } }
    expect(summary(new Feed(embedded).display([...events, stop], true))).toEqual(['q'])
    // A missing block_stop must not leave an empty record once text arrives.
    const reply = [...events, say('answer')]
    expect(summary(feed.display(reply, true))).toEqual(['q', 'answer'])
    expect(summary(feed.display([...reply, result('answer')], false))).toEqual(['q', 'answer'])
    expect(summary(new Feed(embedded).display(events, false))).toEqual(['q'])
  }
  const tail = [user('q'), say('answer'), start, result('answer')]
  expect(summary(new Feed().display(tail, false))).toEqual(['q', 'answer'])
})

it('keeps thinking and automatic compaction inside the same turn, even with a steer', () => {
  const f = new Feed()
  const events = [
    user('begin'),
    { type: 'assistant', thinkingDurationMs: 2600, message: { content: [{ type: 'thinking' }] } },
    say('step'),
    { type: 'system', subtype: 'compact_boundary' },
    user('focus', true),
    read('file'),
    done('file'),
    say('complete'),
  ]
  expect(summary(f.display(events, true))).toEqual([
    'begin',
    'group',
    'step',
    'compact_boundary',
    'focus',
    'group',
    'complete',
  ])
  const rows = f.display([...events, result('complete', 6000)], false)
  expect(summary(rows)).toEqual(['begin', 'focus', 'process', 'complete'])
  const work = rows[2] as ProcessRow
  expect(summary(work.rows)).toEqual(['group', 'step', 'compact_boundary', 'group'])
  expect(disclosureKeys(rows)).toEqual([work.key, work.rows[3].key])
})

it('folds interim prose between steers even if no tool was called', () => {
  const rows = new Feed().display(
    [
      user('start'),
      say('first plan'),
      user('adjust', true),
      say('revised plan'),
      user('clarify', true),
      say('final answer'),
      result('final answer'),
    ],
    false,
  )
  expect(summary(rows)).toEqual(['start', 'adjust', 'clarify', 'process', 'final answer'])
  expect(summary((rows[3] as ProcessRow).rows)).toEqual(['first plan', 'revised plan'])
})

it('does not swallow or duplicate the answer if a steer crosses the final receipt', () => {
  const rows = new Feed().display(
    [
      user('q'),
      say('looking'),
      read('a'),
      done('a'),
      say('answer'),
      user('late', true),
      result('answer'),
    ],
    false,
  )
  expect(summary(rows)).toEqual(['q', 'late', 'process', 'answer'])
  expect(summary((rows[2] as ProcessRow).rows)).toEqual(['looking', 'group'])
})

it.each([false, true])(
  'retires only inspected live disclosures after completion (nested: %s)',
  (nested) => {
    const f = new Feed()
    const events = [
      user('prior'),
      read('prior'),
      done('prior'),
      result('old'),
      user('current'),
      ...(nested ? [say('checking')] : []),
      read('active'),
    ]
    const opened = new Set(disclosureKeys(f.display(events, true)))
    expect(opened.size).toBe(2)
    const answered = [...events, done('active')]
    const during = f.display(answered, true)
    expect(disclosureKeys(during).every((key) => opened.has(key))).toBe(true)
    const finished = f.display([...answered, result('answer')], false)
    const keys = disclosureKeys(finished)
    expect(keys).toHaveLength(nested ? 3 : 2)
    expect(keys.filter((key) => opened.has(key))).toEqual([finished[1].key])
  },
)

it('reuses earlier processes in a long archive when the latest turn is streaming', () => {
  const f = new Feed()
  const history = Array.from({ length: 1000 }, (_, n) => [
    user('query ' + n),
    say('looking'),
    read('read-' + n),
    done('read-' + n),
    say('done'),
  ])
    .flat()
    .map(archived)
  const before = f.display(history, false)
  const current = [...history, user('new'), say('streaming'), read('new-tool')]
  const after = f.display(current, true)
  expect(before).toHaveLength(3000)
  expect(after[1]).toBe(before[1])
  expect(after[2902]).toBe(before[2902])
  expect(liveGroupFor(after, true)).toMatchObject({ actions: [{ toolUseId: 'new-tool' }] })
  expect(summary(f.display([user('replacement'), say('clean')], false))).toEqual([
    'replacement',
    'clean',
  ])
})

it('uses real times across historical and steered turns without extra separators', () => {
  const at = (event: any, clock: string) => ({ ...event, timestamp: '2026-11-10T' + clock + 'Z' })
  const rows = new Feed().display(
    [
      at(user('project'), '09:00:00'),
      at(say('starting'), '09:01:00'),
      at(read('a'), '09:02:00'),
      at(queued('adjust'), '09:40:00'),
      at(done('a'), '09:41:00'),
      at(say('finished'), '09:42:00'),
      at(user('another'), '10:13:00'),
    ],
    false,
  )
  expect(rows[2]).toMatchObject({ kind: 'process', duration: 42 * 60000 })
  expect([...timeDividers(rows).keys()]).toEqual([rows[0].key, rows[4].key])
  expect(processLabel(461000, 'zh')).toBe('用时 7分 41秒')
  expect(processLabel(461000, 'en')).toBe('Worked for 7m 41s')
  expect(processLabel(250, 'en')).toBe('Worked for <1s')
})
