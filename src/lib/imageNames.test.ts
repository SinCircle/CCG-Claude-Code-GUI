import { afterEach, expect, it, vi } from 'vitest'
import { editablePrompt, messageFor } from './claude'
import { Feed } from './fold/feed'
import { forgetImageNames, imageNames, rememberImageNames, restoredImageNames } from './imageNames'
import { imageRef, orderImages } from './inlineImages'

function storage(value = '') {
  vi.stubGlobal('localStorage', {
    getItem: () => value,
    setItem: (_: string, text: string) => (value = text),
    removeItem: () => (value = ''),
  })
  return () => value
}

afterEach(() => {
  vi.unstubAllGlobals()
})

it('restores names by message and image position without altering native blocks', () => {
  const saved = storage()
  const files = [
    { name: 'image.png', data: 'data:image/png;base64,AQID' },
    { name: '原 图.png', path: 'D:\\private\\原 图.png', data: 'data:image/png;base64,BAUG' },
    { name: 'image.png', path: 'D:/private/image.png', data: 'data:image/png;base64,BwgJ' },
  ]
  const prompt = { text: imageRef(1) + '对比' + imageRef(2) + imageRef(3), files }
  const sent = messageFor(prompt, 'msg', 'chat')
  const names = [undefined, '原 图.png', 'image.png']
  expect(imageNames(files)).toEqual(names)
  expect(JSON.stringify(sent)).not.toMatch(/private|\.png|ccgImageNames/)
  rememberImageNames('chat', sent.uuid, imageNames(files))
  expect(saved()).not.toMatch(/private|base64|AQID|BAUG|BwgJ|对比/)
  const history = { ...sent, sessionId: 'chat' }
  const queued = {
    type: 'attachment',
    uuid: 'queue',
    attachment: {
      type: 'queued_command',
      commandMode: 'prompt',
      source_uuid: sent.uuid,
      prompt: sent.message.content,
    },
  }
  expect(new Feed().update([queued, history])).toMatchObject([
    { kind: 'user', uuid: 'msg', imageNames: names, text: prompt.text },
  ])
  const edit = editablePrompt(history, 'en')
  expect(imageNames(edit.files)).toEqual(names)
  expect(edit.files[1]).not.toHaveProperty('path')
  expect(messageFor(edit, 'next', 'chat').message).toEqual(sent.message)
  const reduced = orderImages(imageRef(3) + imageRef(1), edit.files)
  expect(imageNames(reduced.files)).toEqual(['image.png', undefined])
  expect(restoredImageNames(history, 2)).toBeUndefined()
  expect(restoredImageNames({ ...history, sessionId: 'other' }, 3)).toBeUndefined()
})

it('limits retained records and removes only a deleted session’s basenames', () => {
  const saved = storage()
  for (let i = 0; i <= 256; i++) rememberImageNames('older', String(i), ['a.png'])
  expect(restoredImageNames({ uuid: '0' }, 1)).toBeUndefined()
  expect(restoredImageNames({ uuid: '256' }, 1)).toEqual(['a.png'])
  rememberImageNames('new', 'new', ['C:/private/b.png'])
  forgetImageNames(new Set(['older']))
  expect(saved()).not.toMatch(/private|older|a\.png/)
  expect(restoredImageNames({ uuid: 'new' }, 1)).toEqual(['b.png'])
  forgetImageNames(new Set(['new']))
  expect(saved()).toBe('')
})

it('keeps anonymous images anonymous when local names are missing or damaged', () => {
  const saved = storage('{')
  const files = [{ name: 'image-1', data: 'data:image/png;base64,AA==' }]
  const event = messageFor({ text: imageRef(1), files }, 'unknown', 'chat')
  expect(imageNames(editablePrompt(event, 'zh').files)).toEqual([undefined])
  rememberImageNames('chat', 'unknown', imageNames(files))
  expect(saved()).toBe('{')
  vi.stubGlobal('localStorage', {
    getItem: () => null,
    setItem: () => {
      throw Error('quota')
    },
  })
  expect(() => rememberImageNames('chat', 'msg', ['real.png'])).not.toThrow()
})
