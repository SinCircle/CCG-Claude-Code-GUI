import { describe, expect, it } from 'vitest'
import { editablePrompt, messageFor } from './claude'
import { Feed } from './fold/feed'
import { imageRef, orderImages } from './inlineImages'
import { fileMention, iconSpace, mentions, promptLabel } from './mentions'

const left = { name: 'clipboard.png', data: 'data:image/png;base64,AQID' }
const right = { name: 'clipboard.png', data: 'data:image/png;base64,BAUG' }
const prompt = {
  text: '先比较' + imageRef(1) + '和' + imageRef(2) + '再看' + fileMention('src/main.ts'),
  files: [left, right],
}

describe('inline images', () => {
  it('interleaves real image blocks and preserves their position in playback and editing', () => {
    const event = messageFor(prompt, 'id', 'session')
    expect(event.message.content.map((block) => block.text ?? block.source.data)).toEqual([
      '先比较',
      'AQID',
      '和',
      'BAUG',
      '再看@"src/main.ts"',
    ])
    expect(new Feed().update([event])[0]).toMatchObject({
      kind: 'user',
      text: prompt.text,
      images: [left.data, right.data],
    })
    const edit = editablePrompt(event, 'zh')
    expect(edit.text).toBe(prompt.text)
    expect(messageFor(edit, 'new', 'session').message.content).toEqual(event.message.content)
    expect(mentions(edit.text, false, 2).value).toBe(
      '先比较 \u2007\u2007image-1 和 \u2007\u2007image-2 再看 \u2007\u2007main.ts',
    )
    expect(mentions(edit.text, true, 2).value).toBe('先比较 image-1 和 image-2 再看 main.ts')
  })

  it('renumbers the remaining pictures after deleting a reference with the keyboard or ×', () => {
    const view = mentions(prompt.text, false, 2)
    const ref = view.files[0]
    const click = view.replace(ref.start, ref.end, '')
    const backspace = view.edit(
      view.value.slice(0, ref.end - 1) + view.value.slice(ref.end),
      ref.end - 1,
    )
    expect(backspace).toEqual(click)
    const deleted = orderImages(click.text, prompt.files)
    expect(deleted.files).toEqual([right])
    expect(mentions(deleted.text, false, 1).value).toBe(
      '先比较和 \u2007\u2007image-1 再看 \u2007\u2007main.ts',
    )
    const inserted = mentions(deleted.text, false, 2).replace(3, 3, imageRef(2))
    expect(orderImages(inserted.text, [right, left])).toEqual(prompt)
    expect(orderImages('', prompt.files)).toEqual({ text: '', files: [] })
  })

  it('separates adjacent references without changing paths or inserting text into the prompt', () => {
    const file = fileMention('C:\\资料\\test notes.md')
    const raw = '看' + file + imageRef(1) + imageRef(2) + '。'
    const view = mentions(raw, false, 2)
    expect(view.value).toBe('看 \u2007\u2007test notes.md \u2007\u2007image-1 \u2007\u2007image-2。')
    expect(view.parts.map((p) => p.raw).join('')).toBe(raw)
    for (const part of view.files) {
      expect(raw.slice(view.offset(part.start), view.offset(part.end))).toBe(part.raw)
      expect(view.value.slice(part.start, part.end)).toBe(iconSpace + part.label)
    }
    expect(view.replace(view.files[0].end, view.files[2].start, '还有').text).toBe(
      '看' + file + '还有' + imageRef(2) + '。',
    )
    expect(mentions('保留  ' + file + '\n（' + imageRef(1) + '）', false, 1).value).toBe(
      '保留  \u2007\u2007test notes.md\n（\u2007\u2007image-1）',
    )
  })

  it('moves the caret across automatic spaces without corrupting neighboring text', () => {
    const raw = '甲' + imageRef(1) + '乙'
    const view = mentions(raw, false, 1)
    const token = iconSpace + 'image-1'
    const end = 2 + token.length
    expect(view.value).toBe('甲 ' + token + ' 乙')
    expect(view.edit('甲' + token + ' 乙', 1)).toEqual({ text: raw, caret: 1 })
    expect(view.edit('甲' + token + ' 乙', 1, true)).toEqual({ text: raw, caret: 2 })
    expect(view.edit('甲 ' + token + '乙', end)).toEqual({ text: raw, caret: end })
    expect(view.edit('甲 ' + token + '乙', end, true)).toEqual({ text: raw, caret: end + 1 })
    expect(view.edit('甲 ' + token.slice(1) + ' 乙', 2, true)).toEqual({ text: '甲乙', caret: 1 })
    expect(view.replace(2, end, '')).toEqual({ text: '甲乙', caret: 1 })
    expect(mentions('甲乙', false, 1).replace(1, 1, imageRef(1))).toEqual({ text: raw, caret: end })
    expect(view.edit('甲 ' + token + '丙 乙', end + 1)).toEqual({
      text: '甲' + imageRef(1) + '丙乙',
      caret: end + 2,
    })
  })

  it('reserves a display-only typing position after a final image', () => {
    const raw = imageRef(1)
    const view = mentions(raw, false, 1)
    const end = view.value.length
    expect(view.value).toBe(iconSpace + 'image-1 ')
    expect(view.offset(end)).toBe(raw.length)
    expect(mentions('', false, 1).replace(0, 0, raw)).toEqual({ text: raw, caret: end })
    expect(view.edit(view.value + '看', end + 1)).toEqual({ text: raw + '看', caret: end + 1 })
    expect(view.edit(view.value + '。', end + 1)).toEqual({ text: raw + '。', caret: end })
    expect(mentions('。', false, 1).replace(0, 0, raw).caret).toBe(end - 1)
    expect(mentions(raw, true, 1).value).toBe('image-1')
    expect(view.replace(0, end, '')).toEqual({ text: '', caret: 0 })
  })

  it('uses a real basename for a dropped image and keeps pasted images numbered', () => {
    const files = [{ ...left, path: 'C:/folder/封面 1.png' }, right]
    expect(promptLabel(prompt.text, files)).toBe('先比较 封面 1.png 和 image-2 再看 main.ts')
    const view = mentions(prompt.text, false, 2, ['封面 1.png', undefined])
    const pos = view.files[0].end
    expect(view.replace(pos, pos, '。').caret).toBe(pos + 1)
    expect(messageFor({ ...prompt, files }, 'a', 's').message.content).toEqual(
      messageFor(prompt, 'b', 's').message.content,
    )
  })

  it('supports an image-only prompt and keeps similarly named files intact', () => {
    const path = fileMention('D:/notes/[Image #1].md')
    expect(orderImages(path + imageRef(2), [left, right])).toEqual({
      text: path + imageRef(1),
      files: [right],
    })
    const content = messageFor({ text: imageRef(1), files: [left] }, 'id', 'session').message.content
    expect(content).toHaveLength(1)
    expect(content[0].type).toBe('image')
    expect(mentions('literal [Image #1]')).toMatchObject({ files: [], value: 'literal [Image #1]' })
  })
})
