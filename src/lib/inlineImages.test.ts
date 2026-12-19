import { describe, expect, it } from 'vitest'
import { editablePrompt, messageFor } from './claude'
import { Feed } from './fold/feed'
import { imageRef, orderImages } from './inlineImages'
import { fileMention, mentions } from './mentions'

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
    expect(mentions(edit.text, false, 2, 'zh').value).toBe('先比较@图1和@图2再看@main.ts')
    expect(mentions(edit.text, true, 2, 'en').value).toBe('先比较@Image1和@Image2再看@main.ts')
  })

  it('renumbers the remaining pictures after deleting a reference with the keyboard or ×', () => {
    const view = mentions(prompt.text, false, 2, 'zh')
    const ref = view.files[0]
    const click = view.replace(ref.start, ref.end, '')
    const backspace = view.edit(view.value.replace('@图1', '@图'), ref.end - 1)
    expect(backspace).toEqual(click)
    const deleted = orderImages(click.text, prompt.files)
    expect(deleted.files).toEqual([right])
    expect(mentions(deleted.text, false, 1, 'zh').value).toBe('先比较和@图1再看@main.ts')
    const inserted = mentions(deleted.text, false, 2, 'zh').replace(3, 3, imageRef(2))
    expect(orderImages(inserted.text, [right, left])).toEqual(prompt)
    expect(orderImages('', prompt.files)).toEqual({ text: '', files: [] })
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
