import { describe, expect, it } from 'vitest'
import {
  editablePrompt,
  messageFor,
  modelName,
  modelLabels,
  respond,
  search,
  normalize,
  takeAnswered,
} from './claude'

describe('CLI inputs', () => {
  it('uses short model names unless they hide different providers or versions', () => {
    const labels = modelLabels(
      new Map([
        ['claude-opus-4-6[1m]', ''],
        ['gateway/claude-sonnet-4-6', ''],
        ['claude-sonnet-4-6-20260101', ''],
        ['id', 'Custom model'],
      ]),
    )
    expect([...labels.values()]).toEqual([
      'Opus 4.6 1M',
      'gateway/claude-sonnet-4-6',
      'claude-sonnet-4-6-20260101',
      'Custom model',
    ])
  })
  it('shortens only model labels and keeps the provider suffix', () => {
    expect(modelName('gateway/vendor/example-v4.1-flash （Provider）')).toBe(
      'example-v4.1-flash （Provider）',
    )
    expect(modelName('Claude Sonnet 5.5')).toBe('Claude Sonnet 5.5')
  })
  it('keeps the original text when editing historical and multi-block prompts', () => {
    expect(editablePrompt({ message: { content: '  continue\n' } }, 'en')).toEqual({
      text: '  continue\n',
      files: [],
    })
    const msg = {
      message: {
        content: [
          { type: 'text', text: '第一段' },
          { type: 'tool_result', content: 'hidden output' },
          { type: 'text', text: '第二段' },
        ],
      },
    }
    expect(editablePrompt(msg, 'zh')).toEqual({ text: '第一段\n第二段', files: [] })
  })
  it('round-trips image and file references during a message edit', () => {
    const data = 'data:image/png;base64,cG5n'
    const msg = messageFor(
      {
        text: 'Hello',
        files: [
          { name: 'pic.png', data },
          { name: 'a.md', path: 'a.md' },
        ],
      },
      'id',
      's',
    )
    const draft = editablePrompt(msg, 'en')
    expect(draft.files).toEqual([{ name: 'Image 1', data }])
    expect(messageFor(draft, 'new', 's').message).toEqual(msg.message)
  })
  it('steers at the next tool boundary and reconciles split and merged CLI receipts', () => {
    const prompt = { text: 'continue', files: [] }
    expect(messageFor(prompt, 'x', 'session')).not.toHaveProperty('priority')
    expect(messageFor(prompt, 'x', 'session', true)).toMatchObject({ priority: 'next', uuid: 'x' })
    const pending = new Map(['a', 'b', 'c'].map((id) => [id, { ...prompt, text: id }]))
    expect(takeAnswered(pending, { user_message_uuid: 'foreign' })).toEqual([])
    expect(takeAnswered(pending, { user_message_uuids: ['a'], queued_turn_count: 0 })).toHaveLength(1)
    expect([...pending.keys()]).toEqual(['b', 'c'])
    expect(
      takeAnswered(pending, { user_message_uuids: ['b', 'c'], user_message_uuid: 'c' }),
    ).toHaveLength(2)
    expect(pending.size).toBe(0)
    pending.set('x', prompt)
    expect(takeAnswered(pending, {})).toEqual([prompt])
  })
  it('keeps file paths, image data and text as distinct payloads', () => {
    const m = messageFor(
      {
        text: '解释图片',
        files: [
          { path: 'D:\\A B\\文档.md', name: '文档.md' },
          { name: 'img.png', data: 'data:image/png;base64,cG5n' },
        ],
      },
      'id',
      'session',
    )
    expect(m.message.content).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'cG5n' } },
      { type: 'text', text: '@"D:\\A B\\文档.md"\n解释图片' },
    ])
  })
  const a = {
    request_id: '1',
    request: {
      input: { questions: [{ question: 'Q?' }] },
      permission_suggestions: [
        { type: 'addRules', destination: 'userSettings', behavior: 'allow' },
        { type: 'addRules', destination: 'session', behavior: 'allow' },
      ],
    },
  }
  it('returns selected answers without altering original input', () => {
    expect(respond(a, true, { 'Q?': 'yes' }).response.response).toEqual({
      behavior: 'allow',
      updatedInput: { questions: [{ question: 'Q?' }], answers: { 'Q?': 'yes' } },
    })
    expect(a.request.input).not.toHaveProperty('answers')
  })
  it('never commits a persistent permission rule', () => {
    expect(respond(a, true, undefined, undefined, true).response.response).toMatchObject({
      updatedPermissions: [a.request.permission_suggestions[1]],
    })
    expect(respond(a, false, undefined, 'no').response.response).toEqual({
      behavior: 'deny',
      message: 'no',
    })
  })
  it('filters projects and branches with case-insensitive words', () => {
    const rows = [
      { id: '123', cwd: 'D:\\Book', updated: 99, title: 'March notes', branch: 'main' },
      { id: '124', cwd: 'D:\\Book', updated: 9, title: 'Notes', branch: 'test' },
    ]
    expect(search(rows, 'book NOtes mai')).toEqual([rows[0]])
    expect(normalize('D:\\book\\')).toEqual(normalize('d:/Book'))
  })
})
