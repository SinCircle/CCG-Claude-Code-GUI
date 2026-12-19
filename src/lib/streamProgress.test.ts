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
