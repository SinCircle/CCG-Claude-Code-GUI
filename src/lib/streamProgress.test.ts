import { describe, expect, it } from 'vitest'
import { StreamProgress } from './streamProgress'
import { TokenMotion } from './tokenMotion'

it('walks small batches one by one and catches up on bursts without overshooting or drifting', () => {
  const counter = new TokenMotion()
  let calls = 0
  const stop = counter.subscribe(() => calls++)
  counter.set(9, 0)
  const shown = new Set(Array.from({ length: 40 }, (_, i) => counter.sample(i * 10).value))
  expect([...shown]).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
  counter.set(1200, 500)
  const half = counter.sample(700).value
  expect(half).toBeGreaterThan(9)
  expect(half).toBeLessThan(1200)
  counter.set(2500, 700)
  expect(counter.sample(700).value).toBe(half)
  expect(counter.sample(700, true)).toEqual({ value: 2500, moving: false })
  expect(counter.sample(1200)).toEqual({ value: 2500, moving: false })
  expect(counter.sample(36000).value).toBe(2500)
  stop()
  counter.reset()
  expect(counter.sample(36000).value).toBe(0)
  expect(calls).toBe(3)
})

it('signals a fresh turn even while the previous counter is still moving', () => {
  const counter = new TokenMotion()
  const resets: boolean[] = []
  const stop = counter.subscribe((reset) => resets.push(reset))
  counter.set(500, 0)
  expect(counter.sample(10).moving).toBe(true)
  counter.reset()
  expect(counter.sample(11)).toEqual({ value: 0, moving: false })
  counter.set(1, 12)
  stop()
  expect(resets).toEqual([false, true, false])
})

const stream = (type: string, fields = {}) => ({ type: 'stream_event', event: { type, ...fields } })
const start = (id: string) => stream('message_start', { message: { id, usage: { output_tokens: 1 } } })
const delta = (delta: object) => stream('content_block_delta', { delta })
const usage = (output_tokens: number) => stream('message_delta', { usage: { output_tokens } })
const assistant = (id: string, output_tokens: number) => ({
  type: 'assistant',
  message: { id, usage: { output_tokens } },
})
const thinking = (estimated_tokens: number, estimated_tokens_delta: number) => ({
  type: 'system',
  subtype: 'thinking_tokens',
  estimated_tokens,
  estimated_tokens_delta,
})

describe('StreamProgress', () => {
  it('keeps the same clock fields between ticks and across minute boundaries', () => {
    const p = new StreamProgress()
    for (const offset of [0, 1, 300, 499, 500, 999, 1000, 1750, 45000]) {
      p.reset(1000)
      const last = 1000 + offset
      p.heartbeat(last)
      for (const ms of [9999, 10000, 10100, 10600, 17600, 59999, 60000, 61000]) {
        const duration = Math.floor((offset + ms) / 1000)
        expect(p.timing(last + ms)).toEqual({
          elapsed: duration,
          quiet: Math.floor(ms / 1000),
          phase: ms >= 10000 ? 'waiting' : '',
        })
      }
    }
  })

  it('shows even a short thought immediately and holds it until the next action', () => {
    const p = new StreamProgress()
    p.reset(100)
    const begin = stream('content_block_start', { content_block: { type: 'thinking' } })
    p.consume(begin, 7000)
    expect(p.timing(7000).phase).toBe('thinking')
    p.consume(stream('content_block_stop'), 9000)
    expect(p.timing(9000).phase).toBe('thinking')
    p.consume(begin, 13000)
    p.consume(thinking(20, 20), 15000)
    expect(p.timing(15000).phase).toBe('thinking')
    p.consume(stream('content_block_stop'), 16100)
    expect(p.timing(16101).phase).toBe('thinking')
    p.consume(stream('content_block_start', { content_block: { type: 'tool_use' } }), 16200)
    expect(p.timing(16200).phase).toBe('')
  })

  it('prioritizes silence over stalled thinking and resumes on genuine model output', () => {
    for (const signal of [
      thinking(20, 20),
      delta({ type: 'thinking_delta', thinking: 'x' }),
      stream('content_block_start', { content_block: { type: 'redacted_thinking' } }),
    ]) {
      const p = new StreamProgress()
      p.reset(100)
      p.consume(signal, 3000)
      expect(p.timing(3000).phase).toBe('thinking')
      p.consume({ ...thinking(140, 120), parent_tool_use_id: 'nested' }, 12200)
      expect(p.timing(12999).phase).toBe('thinking')
      expect(p.timing(13000).phase).toBe('waiting')
      p.consume(thinking(80, 60), 14000)
      expect(p.timing(14000).phase).toBe('thinking')
      p.consume({ type: 'system', subtype: 'status', status: 'compacting' }, 14100)
      expect(p.timing(14100).phase).toBe('')
      p.reset(15000)
      expect(p.timing(15000).phase).toBe('')
    }
  })

  it('corrects each answered steer without dropping earlier output or duplicating receipts', () => {
    const p = new StreamProgress()
    p.reset(100)
    let total = 0
    for (const tokens of [1200, 100, 220]) {
      p.consume(start('msg' + tokens), 101)
      p.consume(usage(tokens + 5), 102)
      const receipt = { type: 'result', uuid: 'r' + tokens, usage: { output_tokens: tokens } }
      p.consume(receipt, 103)
      p.consume(receipt, 104)
      total += tokens
      expect(p.snapshot()).toMatchObject({ tokens: total, estimated: false })
    }
    p.reset(200)
    p.consume(delta({ type: 'text_delta', text: 'abcd' }), 201)
    p.consume({ type: 'result' }, 202)
    p.consume({ type: 'result', usage: { output_tokens: 7 } }, 203)
    expect(p.snapshot()).toMatchObject({ tokens: 8, estimated: true })
  })

  it('animates only this compaction’s cumulative output, separately from the reply', () => {
    const p = new StreamProgress()
    const status = { type: 'system', subtype: 'status', status: 'compacting' }
    const count = () => p.compactCounter.sample(performance.now(), true).value
    p.reset(1000)
    p.consume(assistant('before', 50), 2000)
    p.consume(status, 3000)
    expect(count()).toBe(0)
    p.consume({ ...status, compact_output_chars: 8687 }, 33000)
    p.consume({ ...status, compact_output_chars: 8687 }, 33001)
    p.consume({ ...status, compact_output_chars: 1, parent_tool_use_id: 'child' }, 33002)
    p.consume({ ...status, compact_output_chars: 1, isReplay: true }, 33003)
    p.consume({ ...status, compact_output_chars: -1 }, 33004)
    expect(count()).toBe(2172)
    p.consume({ ...status, compact_output_chars: 17493 }, 63000)
    expect(count()).toBe(4374)
    expect(p.snapshot()).toMatchObject({ tokens: 50, lastOutput: 2000 })
    for (const end of [
      { ...status, status: null, compact_result: 'failed' },
      { type: 'system', subtype: 'compact_boundary' },
      { type: 'result' },
    ]) {
      p.consume(end, 64000)
      expect(count()).toBe(0)
      p.consume({ ...status, compact_output_chars: 100 }, 65000)
    }
    p.reset(66000)
    expect(count()).toBe(0)
  })

  it('starts a fresh idle interval after compaction and foreground tools without adding tokens', () => {
    const p = new StreamProgress()
    p.reset(1000)
    p.consume(assistant('one', 50), 2000)
    expect(p.timing(12000).quiet).toBe(10)
    const status = { type: 'system', subtype: 'status' }
    p.consume({ ...status, status: 'compacting' }, 13000)
    p.consume({ ...status, status: null }, 80000)
    expect(p.timing(80000).quiet).toBe(0)
    p.consume({ type: 'system', subtype: 'compact_boundary' }, 82000)
    expect(p.timing(91999).quiet).toBe(9)
    p.consume({ type: 'user', message: { content: [{ type: 'tool_result' }] } }, 180000)
    expect(p.timing(180001).quiet).toBe(0)
    expect(p.timing(190000).quiet).toBe(10)
    expect(p.snapshot()).toMatchObject({ started: 1000, lastOutput: 2000, tokens: 50 })
  })

  it('tracks tool heartbeats separately from output and clears state between turns', () => {
    const p = new StreamProgress()
    expect(p.snapshot().started).toBe(0)
    p.reset(10)
    p.consume(start('one'), 11)
    p.consume({ type: 'tool_progress', heartbeat: true, elapsed_time_seconds: 3 }, 12)
    expect(p.snapshot()).toEqual({
      started: 10,
      lastOutput: 10,
      tokens: 0,
      estimated: false,
      lastHeartbeat: 12,
    })
    p.consume(delta({ type: 'text_delta', text: 'abc' }), 13)
    p.reset(20)
    expect(p.snapshot()).toEqual({
      started: 20,
      lastOutput: 20,
      tokens: 0,
      estimated: false,
      lastHeartbeat: 0,
    })
  })

  it.each([
    { type: 'user', message: { content: [{ type: 'mcp_tool_result', tool_use_id: 'call' }] } },
    {
      type: 'assistant',
      message: { content: [{ type: 'web_search_tool_result', tool_use_id: 'call' }] },
    },
    stream('content_block_start', {
      content_block: { type: 'web_fetch_tool_result', tool_use_id: 'call' },
    }),
    { type: 'system', subtype: 'task_notification', tool_use_id: 'call' },
    { type: 'ccg_tool_decision', tool_use_id: 'call', allow: false },
  ])('starts the idle interval at a $type tool receipt during streaming', (receipt) => {
    const p = new StreamProgress()
    p.reset(100)
    p.consume(start('one'), 200)
    p.consume(stream('content_block_start', { content_block: { type: 'thinking' } }), 300)
    expect(p.timing(3300).phase).toBe('thinking')
    const block = { type: 'server_tool_use', id: 'call' }
    p.consume({ type: 'assistant', message: { content: [block] } }, 3500)
    expect(p.timing(3500).phase).toBe('')
    const signal = { type: 'tool_progress', tool_use_id: 'call' }
    p.consume(signal, 6500)
    expect(p.snapshot().lastHeartbeat).toBe(6500)
    p.consume(receipt, 20000)
    expect(p.timing(20000)).toMatchObject({ phase: '', quiet: 0 })
    p.consume(signal, 24000)
    p.consume({ type: 'system', subtype: 'task_notification', tool_use_id: 'call' }, 26000)
    expect(p.timing(29999).phase).toBe('')
    expect(p.timing(30000)).toMatchObject({ phase: 'waiting', quiet: 10 })
    expect(p.snapshot().tokens).toBe(0)
  })

  it('recognizes post-tool thinking without a second message_start', () => {
    const p = new StreamProgress()
    p.reset(100)
    p.consume(start('first'), 200)
    p.consume(usage(12), 300)
    p.consume(stream('message_stop'), 400)
    p.consume({ type: 'user', message: { content: [{ type: 'tool_result' }] } }, 13000)
    p.consume(stream('content_block_start', { content_block: { type: 'thinking' } }), 14000)
    expect(p.timing(14000).phase).toBe('thinking')
    p.consume(delta({ type: 'thinking_delta', estimated_tokens: 2 }), 15000)
    expect(p.timing(15000).phase).toBe('thinking')
    expect(p.snapshot().tokens).toBe(14)
  })

  it('distinguishes the first post-tool thought from late usage and child events', () => {
    for (const signal of [
      thinking(2, 2),
      delta({ type: 'thinking_delta', estimated_tokens: 2 }),
      { type: 'assistant', message: { content: [{ type: 'thinking' }] } },
    ]) {
      const p = new StreamProgress()
      p.reset(100)
      p.consume(start('previous'), 200)
      p.consume(usage(12), 300)
      p.consume(stream('message_stop'), 400)
      p.consume({ type: 'user', message: { content: [{ type: 'tool_result' }] } }, 500)
      p.consume(usage(12), 510)
      p.consume({ ...signal, parent_tool_use_id: 'child' }, 520)
      expect(p.timing(520).phase).toBe('')
      expect(p.snapshot().tokens).toBe(12)
      p.consume(signal, 530)
      expect(p.timing(530).phase).toBe('thinking')
      p.consume({ type: 'result' }, 540)
      expect(p.timing(540).phase).toBe('')
    }
  })

  it('combines paired thinking notifications only once, in either order', () => {
    const p = new StreamProgress()
    p.reset(1)
    p.consume(start('one'), 2)
    p.consume(stream('content_block_start'), 3)
    p.consume(thinking(25, 25), 4)
    p.consume(delta({ type: 'thinking_delta', estimated_tokens: 25, thinking: '' }), 5)
    expect(p.snapshot()).toMatchObject({ tokens: 25, estimated: true, lastOutput: 4 })
    p.consume(delta({ type: 'thinking_delta', estimated_tokens: 55 }), 6)
    p.consume(thinking(80, 55), 7)
    p.consume(delta({ type: 'signature_delta', signature: 'ignore this' }), 8)
    expect(p.snapshot()).toMatchObject({ tokens: 80, lastOutput: 6 })
    p.consume(stream('content_block_start'), 9)
    p.consume(thinking(8, 8), 10)
    p.consume(delta({ type: 'thinking_delta', estimated_tokens: 8 }), 11)
    expect(p.snapshot()).toMatchObject({ tokens: 88, lastOutput: 10 })
  })

  it('estimates visible text, thinking and tool JSON incrementally, ignoring duplicate packets', () => {
    const p = new StreamProgress()
    p.reset(1)
    p.consume(start('one'), 2)
    p.consume(delta({ type: 'thinking_delta', thinking: '分析' }), 3)
    p.consume(delta({ type: 'text_delta', text: 'a' }), 4)
    p.consume(start('one'), 5)
    p.consume(delta({ type: 'text_delta', text: 'bcd' }), 6)
    const packet = { ...delta({ type: 'input_json_delta', partial_json: '{"id":1}' }), uuid: 'packet' }
    p.consume(packet, 7)
    p.consume(packet, 8)
    p.consume(assistant('one', 1), 9)
    expect(p.snapshot()).toMatchObject({ tokens: 5, lastOutput: 7, estimated: true })
  })

  it('corrects each request with final usage and accumulates requests across a tool loop', () => {
    const p = new StreamProgress()
    p.reset(1)
    p.consume(start('one'), 2)
    p.consume(thinking(479, 479), 3)
    p.consume(usage(405), 4)
    p.consume(usage(405), 5)
    p.consume(stream('message_stop'), 6)
    p.consume(assistant('one', 405), 7)
    expect(p.snapshot()).toMatchObject({ tokens: 405, estimated: false })
    p.consume(start('two'), 8)
    p.consume(delta({ type: 'text_delta', text: '完成' }), 9)
    expect(p.snapshot()).toMatchObject({ tokens: 407, estimated: true })
    p.consume(usage(6), 10)
    p.consume(stream('message_stop'), 11)
    expect(p.snapshot()).toMatchObject({ tokens: 411, estimated: false })
    p.consume(
      { type: 'result', usage: { output_tokens: 413 }, modelUsage: { main: { outputTokens: 5000 } } },
      12,
    )
    expect(p.snapshot()).toMatchObject({ tokens: 413, estimated: false })
  })

  it('preserves partial estimates if usage is missing and counts non-streamed responses once', () => {
    const p = new StreamProgress()
    p.reset(1)
    p.consume(start('one'), 2)
    p.consume(delta({ type: 'text_delta', text: 'abc' }), 3)
    p.consume(stream('message_stop'), 4)
    p.consume(assistant('two', 5), 5)
    p.consume(assistant('two', 5), 6)
    p.consume({ type: 'result', is_error: true }, 7)
    expect(p.snapshot()).toMatchObject({ tokens: 6, estimated: true, lastOutput: 5 })
  })

  it('excludes agents, replay and connection activity from main output', () => {
    const p = new StreamProgress()
    p.reset(1)
    p.consume({ ...assistant('other', 100), isSidechain: true }, 2)
    p.consume({ ...assistant('old', 100), isReplay: true }, 3)
    p.consume({ ...usage(100), parent_tool_use_id: 'sub' }, 4)
    p.consume({ ...thinking(10, 10), agent_id: 'sub' }, 5)
    p.consume({ type: 'tool_progress', parent_tool_use_id: 'sub' }, 6)
    p.consume({ type: 'system', subtype: 'api_retry' }, 7)
    p.consume({ type: 'keep_alive' }, 8)
    expect(p.snapshot()).toEqual({
      started: 1,
      lastOutput: 1,
      tokens: 0,
      estimated: false,
      lastHeartbeat: 0,
    })
  })
})
