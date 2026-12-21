import { expect, it } from 'vitest'
import { mentions, fileMention, mentionQuery, promptLabel } from './mentions'
import { messageFor, editablePrompt } from './claude'
import { commandHints } from './commandHints'

it('renders compact filenames between words while Claude receives the full paths in order', () => {
  const path = 'C:\\资料\\示例 - 项目说明.html'
  const a = fileMention(path)
  const b = fileMention('src/main.ts')
  const raw = '先读 ' + a + ' 然后改 ' + b + '。'
  const view = mentions(raw)
  expect(view.value).toBe('先读 @示例 - 项目说明.html 然后改 @main.ts。')
  expect(view.files.map((f) => f.path)).toEqual([path, 'src/main.ts'])
  const event = messageFor({ text: raw, files: [] }, 'x', 's')
  expect(event.message.content[0].text).toBe(raw)
  expect(mentions(editablePrompt(event, 'zh').text).value).toBe(view.value)
  expect(promptLabel(a + '\n看一下')).toBe('@示例 - 项目说明.html\n看一下')
})

it('edits and removes mentions atomically, even across identical filenames', () => {
  const a = fileMention('src/a.ts'),
    b = fileMention('lib/a.ts')
  const view = mentions(a + ' ' + b)
  expect(view.replace(6, 6, '还有 ').text).toBe(a + ' 还有 ' + b)
  expect(view.edit('@a.t @a.ts', 4).text).toBe(' ' + b)
  expect(view.edit('@a.ts @a.t', 10).text).toBe(a + ' ')
  expect(view.edit('先读 @a.ts @a.ts', 3).text).toBe('先读 ' + a + ' ' + b)
  expect(view.edit('@a.ts 和 @a.ts', 8).text).toBe(a + ' 和 ' + b)
  expect(view.edit('@a.ts @a.ts!', 12).text).toBe(a + ' ' + b + '!')
  // Typing at the very start or deleting the gap must not expose a drive path.
  const joined = view.edit('Review@a.ts @a.ts', 6)
  expect(mentions(joined.text).files.map((file) => file.path)).toEqual(['src/a.ts', 'lib/a.ts'])
  expect(mentions(view.edit('@a.ts@a.ts', 5).text).value).toBe('@a.ts @a.ts')
  expect(view.edit('', 0).text).toBe('')
})

it('keeps typing after Chinese text, emails and ordinary @ names separate', () => {
  expect(mentionQuery('先打开@src/')).toBe('@src/')
  expect(mentionQuery('user@example.net')).toBe('')
  expect(mentionQuery('看看 @a.ts 后面的')).toBe('')
  expect(mentions('给 user@example.net 和 @bob 看 @lib/a.ts', true).files.map((f) => f.path)).toEqual([
    'lib/a.ts',
  ])
  expect(mentions('看 @lib/a.ts').value).toBe('看 @lib/a.ts')
})

it('keeps local labels, native argument hints and parameter examples', () => {
  const hints = commandHints(
    [{ name: 'compact', description: '压缩' }],
    [
      { name: 'compact', argumentHint: '[instructions]' },
      { name: 'autocompact', argumentHint: '[auto|<tokens>]' },
      { name: 'custom', argumentHint: '[on|off]' },
    ],
    true,
  )
  expect(hints[0]).toMatchObject({ desc: '压缩', hint: '[instructions]' })
  expect(hints[1]).toMatchObject({ label: '/autocompact', options: ['auto', '500k'] })
  expect(hints[2].options).toEqual(['on', 'off'])
})
