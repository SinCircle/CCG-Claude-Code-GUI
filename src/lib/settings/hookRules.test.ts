import { expect, it } from 'vitest'
import {
  describe,
  editorValues,
  handlerFor,
  hasMatcher,
  hookKinds,
  hookRows,
  type HookKind,
} from './hookRules'

it('keeps native group and handler indices for multi-action rules', () => {
  const action = { type: 'command', command: 'node lint.js' }
  expect(hookRows({ Stop: [null, { matcher: 'Write', hooks: [null, action] }], Unknown: {} })).toEqual([
    {
      index: { event: 'Stop', group: 1, handler: 1 },
      matcher: 'Write',
      action,
      summary: 'node lint.js',
    },
  ])
  expect(hookRows(undefined)).toEqual([])
  expect(hookRows({ MyEvent: [{ hooks: [{ type: 'future' }] }] })[0].summary).toBe('future')
})

it('uses native event and matcher capabilities', () => {
  expect(hookKinds('Setup')).toEqual(['command'])
  expect(hookKinds('SessionStart')).toEqual(['command', 'mcp_tool'])
  expect(hookKinds('PermissionRequest')).toContain('prompt')
  expect(hookKinds('PermissionRequest')).not.toContain('agent')
  expect(hookKinds('PreToolUse')).toContain('agent')
  expect(hookKinds('Notification')).not.toContain('agent')
  expect(hasMatcher('Stop')).toBe(false)
  expect(hasMatcher('StopFailure')).toBe(true)
  expect(hasMatcher('FileChanged')).toBe(true)
})

it('keeps extra native options in each type of hook when editing', () => {
  for (const h of [
    { type: 'command', command: 'node', args: ['a.js'], async: true, if: 'Bash(git *)', timeout: 20 },
    {
      type: 'http',
      url: 'https://host.test/events',
      headers: { 'X-Key': '$KEY' },
      allowedEnvVars: ['KEY'],
    },
    { type: 'mcp_tool', server: 'issues', tool: 'list', input: { limit: 4 } },
    { type: 'prompt', prompt: 'Check $ARGUMENTS', model: 'fast' },
    { type: 'agent', prompt: 'Check the result', statusMessage: 'Reviewing', extra: { future: true } },
  ])
    expect(handlerFor(h.type as HookKind, editorValues(h))).toEqual(h)
})

it('omits HTTP user info, paths and queries from the list', () => {
  expect(describe({ type: 'http', url: 'https://user:a@demo.test/hook/private?secret=b' })).toBe(
    'https://demo.test',
  )
  expect(describe({ type: 'http', url: 'not a URL' })).toBe('HTTP')
  expect(describe({ type: 'command', command: 'echo demo', statusMessage: 'Check' })).toBe('Check')
})

it('rejects invalid handlers and duplicate editor parameters before writing', () => {
  const form = editorValues({ type: 'command', command: 'echo demo' })
  for (const extra of ['[1]', 'null', '{1'])
    expect(() => handlerFor('command', { ...form, extra })).toThrow('json')
  for (const field of ['command', 'type', 'timeout'])
    expect(() => handlerFor('command', { ...form, extra: JSON.stringify({ [field]: 'x' }) })).toThrow(
      'duplicate',
    )
  expect(() => handlerFor('http', { ...form, value: 'file:///private' })).toThrow('url')
  expect(() => handlerFor('command', { ...form, timeout: -1 })).toThrow('timeout')
  expect(() => handlerFor('mcp_tool', form)).toThrow('required')
  expect(() => handlerFor('prompt', { ...form, value: ' ' })).toThrow('required')
  for (const extra of ['{"async":"yes"}', '{"args":[123]}', '{"headers":{"key":123}}', '{"input":[]}'])
    expect(() => handlerFor('command', { ...form, extra })).toThrow('options')
})
