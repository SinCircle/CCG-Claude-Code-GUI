import { describe, expect, it } from 'vitest'
import { messageFor, type Prompt } from './claude'
import { PromptRecall, plainEscape } from './composer-keys'

const prompt = (text = ''): Prompt => ({ text, files: [] })
const user = (content: unknown) => ({ type: 'user', message: { content } })

describe('composer history', () => {
  it('recalls complete prompts in reverse, then restores the unsent draft and its files', () => {
    const history = new PromptRecall({})
    const long = 'first line\n' + '中文'.repeat(100)
    const events = [user(long), messageFor(prompt('follow up'), 'next', 'session', true)]
    const draft = { text: 'unsent', files: [{ name: 'local.png', data: 'image data' }] }
    expect(history.move('down', draft, events)).toBeUndefined()
    const newest = history.move('up', draft, events)!
    expect(newest).toEqual(prompt('follow up'))
    const first = history.move('up', newest, events)!
    expect(first).toEqual(prompt(long))
    expect(history.move('up', first, events)).toBeUndefined()
    expect(history.move('down', first, events)).toEqual(newest)
    expect(history.move('down', newest, events)).toEqual(draft)
    expect(history.active).toBe(false)
  })

  it('keeps a cleared draft across remounts within the same workspace only', () => {
    const workspace = {}
    const cleared = { text: '', files: [{ name: 'x.png', data: 'image data' }] }
    new PromptRecall(workspace).remember(cleared)
    expect(new PromptRecall({}).move('up', prompt(), [])).toBeUndefined()
    const remounted = new PromptRecall(workspace)
    expect(remounted.move('up', prompt('rewind prefill'), [])).toEqual(cleared)
    expect(remounted.move('down', cleared, [])).toEqual(prompt('rewind prefill'))
    remounted.reset(true)
    expect(new PromptRecall(workspace).move('up', prompt(), [])).toBeUndefined()
  })

  it('skips tool results, internal events, repeats and subagent messages', () => {
    const history = new PromptRecall({})
    const events = [
      user(
        '<command-message>foo</command-message>\n<command-name>/foo</command-name><command-args>hello</command-args>',
      ),
      { ...user('# Workflow authoring reference'), isSynthetic: true },
      { ...user('steer'), uuid: 'abc' },
      user('next'),
      {
        type: 'attachment',
        attachment: {
          type: 'queued_command',
          commandMode: 'prompt',
          source_uuid: 'abc',
          prompt: 'steer',
        },
      },
      user('[Request interrupted by user for tool use]'),
      user('<local-command-stdout>done</local-command-stdout>'),
      user('<task-notification>done</task-notification>'),
      user([{ type: 'tool_result', content: 'shell output' }]),
      { ...user('summary'), isCompactSummary: true },
      { ...user('internal'), isMeta: true },
      { ...user('echo'), isReplay: true },
      { ...user('worker'), parent_tool_use_id: 'agent' },
      user([
        { type: 'text', text: 'first' },
        { type: 'text', text: 'second' },
      ]),
    ]
    expect(history.move('up', prompt(), events)).toEqual(prompt('first\nsecond'))
    expect(history.move('up', prompt(), events)).toEqual(prompt('steer'))
    expect(history.move('up', prompt(), events)).toEqual(prompt('next'))
    expect(history.move('up', prompt(), events)).toEqual(prompt('/foo hello'))
    expect(history.move('up', prompt(), events)).toBeUndefined()
  })

  it('resets history after an edit and picks up newly submitted prompts', () => {
    const history = new PromptRecall({})
    const events = [user('old')]
    history.move('up', prompt(), events)
    history.reset()
    events.push(user('new'))
    expect(history.move('down', prompt('edited'), events)).toBeUndefined()
    expect(history.move('up', prompt('edited'), events)).toEqual(prompt('new'))
    expect(history.move('down', prompt('new'), events)).toEqual(prompt('edited'))
  })
})

it('reserves only unmodified Escape for the composer', () => {
  const plain = { key: 'Escape', shiftKey: false, ctrlKey: false, altKey: false, metaKey: false }
  expect(plainEscape(plain)).toBe(true)
  for (const key of ['shiftKey', 'ctrlKey', 'altKey', 'metaKey']) {
    expect(plainEscape({ ...plain, [key]: true })).toBe(false)
  }
})
