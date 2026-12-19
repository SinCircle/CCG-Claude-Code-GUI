import { describe, expect, it } from 'vitest'
import { contextUsage } from './context'

const assistant = (model = 'main', input_tokens = 1_000) => ({
  type: 'assistant',
  message: {
    model,
    usage: {
      input_tokens,
      cache_creation_input_tokens: 2_000,
      cache_read_input_tokens: 39_000,
      output_tokens: 11_000,
    },
  },
})
const result = {
  usage: { input_tokens: 900_000 },
  modelUsage: { worker: { contextWindow: 100_000 }, main: { contextWindow: 258_000 } },
}
const summary = { model: 'main', totalTokens: 21_000, maxTokens: 200_000, apiUsage: null }

describe('live context', () => {
  it('uses the latest main input with both cache components and no output or cumulative cost', () => {
    const rows = [
      assistant('main', 4_000),
      assistant(),
      { ...assistant('worker'), parent_tool_use_id: 'task' },
      { ...assistant('worker'), isSidechain: true },
      { ...assistant('worker'), error: 'interrupted' },
      assistant('<synthetic>'),
    ]
    expect(contextUsage(rows, result)).toEqual({
      model: 'main',
      used: 42_000,
      max: 258_000,
      ratio: 42_000 / 258_000,
      percent: 16,
      left: 84,
      estimated: false,
    })
  })

  it('reports an offline summary estimate at startup and actual usage while streaming', () => {
    const rows = [
      { type: 'stream_event', event: { type: 'message_start', message: assistant().message } },
      { type: 'stream_event', event: { type: 'message_delta', usage: { output_tokens: 3 } } },
    ]
    expect(contextUsage([], null, summary)).toMatchObject({
      used: 21_000,
      max: 200_000,
      estimated: true,
    })
    expect(contextUsage(rows, result, summary)).toMatchObject({
      used: 42_000,
      max: 200_000,
      percent: 21,
      estimated: false,
    })
    expect(contextUsage([], result, { ...summary, apiUsage: assistant().message.usage }).used).toBe(
      42_000,
    )
  })

  it('replaces the previous usage snapshot after a live or replayed compaction', () => {
    expect(contextUsage([assistant(), { type: 'user', isCompactSummary: true }], result).used).toBeNull()
    for (const fields of [
      { compactMetadata: { postTokens: 90 } },
      { compact_metadata: { post_tokens: 90 } },
    ]) {
      const rows = [
        assistant(),
        { type: 'system', subtype: 'compact_boundary', ...fields },
        { type: 'user', isCompactSummary: true },
      ]
      expect(contextUsage(rows, result)).toMatchObject({ used: 90, estimated: true })
      expect(contextUsage([...rows, assistant('main', 200)], result)).toMatchObject({
        used: 41_200,
        estimated: false,
      })
    }
  })

  it('does not invent a capacity or borrow it from another model after switching', () => {
    expect(contextUsage([], result)).toMatchObject({ used: null, max: null, percent: null, left: null })
    expect(contextUsage([assistant('custom')], result)).toMatchObject({ used: 42_000, max: null })
    expect(contextUsage([assistant()], result, summary, 'other')).toMatchObject({
      model: 'other',
      max: null,
      estimated: true,
    })
    expect(contextUsage([assistant()], result, { ...summary, maxTokens: 1 })).toMatchObject({
      ratio: 1,
      percent: 100,
      left: 0,
    })
  })

  it('marks history-only capacity hints as estimates until a CLI snapshot arrives', () => {
    const rows = [{ ...assistant('custom'), requestedModel: 'custom[1m]' }]
    expect(contextUsage(rows)).toMatchObject({ used: 42_000, max: 1_000_000, estimated: true })
    expect(contextUsage([{ ...assistant('custom'), estimatedContextWindow: 1234 }])).toMatchObject({
      max: 1234,
      estimated: true,
    })
    expect(contextUsage(rows, null, { ...summary, model: 'custom' })).toMatchObject({
      used: 42_000,
      max: 200_000,
      estimated: false,
    })
  })

  it('matches the extended-window setting even when the API strips its suffix', () => {
    const rows = [assistant('provider--custom')]
    const model = 'provider--custom[1m]'
    const usage = { modelUsage: { [model]: { contextWindow: 1_000_000 } } }
    expect(contextUsage(rows, usage)).toMatchObject({ model, max: 1_000_000, estimated: false })
    expect(contextUsage(rows, usage, { ...summary, model }, model)).toMatchObject({
      used: 42_000,
      max: 200_000,
      estimated: false,
    })
  })
})
