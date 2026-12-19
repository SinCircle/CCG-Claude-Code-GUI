import { expect, it } from 'vitest'
import { addedProse } from './proseMotion'

it('limits the reveal to the incoming text, including Markdown paragraph separators', () => {
  expect(addedProse('', '新段落\n')).toBe('新段落\n'.length)
  expect(addedProse('原文\n', '原文追加\n')).toBe('追加\n'.length)
  expect(addedProse('原文\n', '原文\n下一段\n')).toBe('\n下一段\n'.length)
  expect(addedProse('原文', '原文 👩‍💻')).toBe(' 👩‍💻'.length)
})

it('skips whitespace-only updates, canonical repeats and Markdown rewrites', () => {
  expect(addedProse('标题', '标题  \n')).toBe(0)
  expect(addedProse('标题\n', '标题\n')).toBe(0)
  expect(addedProse('**标题', '标题\n')).toBe(0)
  expect(addedProse('[文档](https:/', '文档\n')).toBe(0)
  expect(addedProse('原文待续', '原文')).toBe(0)
})
