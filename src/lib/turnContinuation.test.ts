import { expect, it } from 'vitest'
import { unfinishedTurn } from './turnContinuation'

const request = { type: 'user', uuid: 'request', message: { content: 'Read all the files' } }
const answer = { type: 'assistant', message: { content: [{ type: 'text', text: 'Final answer' }] } }
const read = { type: 'tool_use', name: 'Read', id: 'a' }

it('distinguishes a finished report from an unfinished main turn without a live receipt', () => {
  expect(unfinishedTurn([])).toBe(false)
  expect(unfinishedTurn([request])).toBe(true)
  for (const block of [read, { type: 'thinking', thinking: '...' }, { type: 'redacted_thinking' }])
    expect(unfinishedTurn([request, { type: 'assistant', message: { content: [block] } }])).toBe(true)
  expect(
    unfinishedTurn([
      request,
      { type: 'assistant', message: { content: [...answer.message.content, read] } },
    ]),
  ).toBe(true)
  expect(
    unfinishedTurn([
      request,
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a' }] } },
    ]),
  ).toBe(true)
  expect(unfinishedTurn([request, answer])).toBe(false)
  expect(
    unfinishedTurn([
      request,
      answer,
      { type: 'user', message: { content: '[Request interrupted by user for tool use]' } },
      { type: 'assistant', message: { model: '<synthetic>', content: 'No response requested.' } },
    ]),
  ).toBe(true)
  expect(
    unfinishedTurn([
      request,
      { type: 'assistant', message: { content: 'Cut short', stop_reason: 'max_tokens' } },
    ]),
  ).toBe(true)
})

it('ignores side activity, replays, system messages and metadata after a reply', () => {
  for (const m of [
    { ...request, parent_tool_use_id: 'subagent' },
    { ...request, isSidechain: true },
    { ...request, isReplay: true },
    { ...request, isCompactSummary: true },
    { ...request, isMeta: true },
    { type: 'system', subtype: 'task_notification' },
    { type: 'user', message: { content: '<task-notification>done</task-notification>' } },
    { type: 'ccg_notice', text: 'Updated settings' },
  ])
    expect(unfinishedTurn([request, answer, m])).toBe(false)
  expect(unfinishedTurn([request, { ...answer, parent_tool_use_id: 'subagent' }])).toBe(true)
  expect(unfinishedTurn([request, { type: 'result', result: 'Everything passed' }])).toBe(false)
  expect(unfinishedTurn([request, { type: 'result', result: '', num_turns: 0 }])).toBe(false)
})
