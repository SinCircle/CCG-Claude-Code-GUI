import { quoteMention } from './referenceTokens'
import { pasteReference } from './quotePaste'
import { orderImages } from './inlineImages'
import { expect, it } from 'vitest'
import { mentions, fileMention, mentionQuery, promptLabel, iconSpace, sessionMention } from './mentions'
import { messageFor, editablePrompt } from './claude'

it('quotes 500 Unicode characters or ten pasted lines without nesting or attaching content', () => {
  expect(pasteReference('🐳'.repeat(499))).toBeUndefined()
  expect(pasteReference('a\r\n'.repeat(8) + 'b')).toBeUndefined()
  expect(pasteReference(' '.repeat(600))).toBeUndefined()
  for (const text of ['🐳'.repeat(500), 'a\r\n'.repeat(9) + '@"demo.ts" [Image #1]']) {
    const pasted = pasteReference(text)!
    expect(pasteReference(pasted)).toBe(pasted)
    const view = mentions(pasted, false, 1)
    expect(view.files).toHaveLength(1)
    expect(view.files[0].quote?.text).toBe(text.replaceAll('\r\n', '\n'))
    expect(mentions('@"demo.ts" ' + pasted).files.map((f) => f.path)).toEqual(['demo.ts', undefined])
  }
})
import { commandHints } from './commandHints'

it('renders compact filenames between words while Claude receives the full paths in order', () => {
  const path = 'C:\\资料\\示例 - 项目说明.html'
  const a = fileMention(path)
  const b = fileMention('src/main.ts')
  const raw = '先读 ' + a + ' 然后改 ' + b + '。'
  const view = mentions(raw)
  expect(view.value).toBe('先读 ' + iconSpace + '示例 - 项目说明.html 然后改 ' + iconSpace + 'main.ts。')
  expect(view.files.map((f) => f.path)).toEqual([path, 'src/main.ts'])
  const event = messageFor({ text: raw, files: [] }, 'x', 's')
  expect(event.message.content[0].text).toBe(raw)
  expect(mentions(editablePrompt(event, 'zh').text).value).toBe(view.value)
  expect(promptLabel(a + '\n看一下')).toBe('示例 - 项目说明.html\n看一下')
})

it('edits and removes mentions atomically, even across identical filenames', () => {
  const a = fileMention('src/a.ts'),
    b = fileMention('lib/a.ts')
  const view = mentions(a + ' ' + b)
  const label = iconSpace + 'a.ts'
  const [first, second] = view.files
  expect(view.replace(second.start, second.start, '还有 ').text).toBe(a + ' 还有 ' + b)
  expect(view.edit(label.slice(0, -1) + ' ' + label, first.end - 1).text).toBe(' ' + b)
  expect(view.edit(label + ' ' + label.slice(0, -1), second.end - 1).text).toBe(a + ' ')
  expect(view.edit('先读 ' + view.value, 3).text).toBe('先读 ' + a + ' ' + b)
  expect(view.edit(label + ' 和 ' + label, second.start + 2).text).toBe(a + ' 和 ' + b)
  expect(view.edit(view.value + '!', second.end + 1).text).toBe(a + ' ' + b + '!')
  // Typing at the very start or deleting the gap must not expose a drive path.
  const joined = view.edit('Review' + view.value, 6)
  expect(mentions(joined.text).files.map((file) => file.path)).toEqual(['src/a.ts', 'lib/a.ts'])
  expect(mentions(view.edit(label + label, first.end).text).value).toBe(view.value)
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

it('retains a single local session link across editing, sending and restoring', () => {
  const id = 'ee05dd47-88ee-4f08-8930-c69e11133311'
  const title = 'Review [Image #1] / A & B'
  const path = 'D:/资料 1/work/' + id + '.jsonl'
  const link = sessionMention(title, path)
  const text = '参考' + link + '。'
  const view = mentions(text)
  expect(view.value).toBe('参考 ' + iconSpace + title + '。')
  expect(view.files[0]).toMatchObject({ path, sessionId: id, label: title })
  expect(view.replace(view.files[0].start, view.files[0].end, '').text).toBe('参考。')
  const event = messageFor({ text, files: [] }, 'x', 's')
  expect(event.message.content[0].text).toBe(text)
  expect(promptLabel(editablePrompt(event, 'zh').text)).toBe('参考 ' + title + '。')
})

it('keeps the selection and its source through sending, editing, and atomic deletion', () => {
  const text = 'matio\\\n第二行 👩‍💻 [Image #1] @"src/index.ts"\n[/quote]\n保留完整文本'
  const source = 'Main chat · assistant reply · after user request “Test” · paragraph 3'
  const raw = quoteMention({ source, text })
  const other = quoteMention({ source: 'Side chat · assistant reply', text })
  const view = mentions(raw + ' ' + other)
  expect(view.files).toHaveLength(2)
  expect(view.files[0].quote).toEqual({ source, text })
  expect(view.value).toMatch(/matio\\ 第二行 👩‍💻.*…/)
  expect(view.value).not.toMatch(/\n|Quoted from|src\/index|保留完整文本/)
  expect(view.files[0].label).toBe(view.files[1].label)
  const end = view.files[0].end
  expect(view.edit(view.value.slice(0, end - 1) + view.value.slice(end), end - 1).text).toBe(' ' + other)
  expect(view.replace(end, end, ' 解释一下').text).toBe(raw + ' 解释一下 ' + other)
  const event = messageFor({ text: raw, files: [] }, 'x', 's')
  expect(event.message.content[0].text).toBe(
    '[Quoted from ' + source + ']\n> ' + text.split('\n').join('\n> ') + '\n[/quote]',
  )
  expect(mentions(editablePrompt(event, 'zh').text, true).files[0].quote).toEqual({ source, text })
  expect(promptLabel(raw)).toEqual(view.files[0].label)
  expect(mentions('> ordinary Markdown\n> still text').files).toHaveLength(0)
})

it('never treats quoted file names or image placeholders as attachments', () => {
  const quote = quoteMention({ source: 'Main chat · tool output', text: '[Image #1]\n@"x.md"' })
  const files = [
    { name: 'A', data: 'data:image/png;base64,AQID' },
    { name: 'B', data: 'data:image/png;base64,BAUG' },
  ]
  const draft = orderImages(quote + ' [Image #2]', files)
  expect(draft).toEqual({ text: quote + ' [Image #1]', files: [files[1]] })
  expect(messageFor(draft, 'x', 's').message.content.map((b) => b.text ?? b.source.data)).toEqual([
    quote + ' ',
    'BAUG',
  ])
  expect(mentions(draft.text, false, 1).files).toHaveLength(2)
})
