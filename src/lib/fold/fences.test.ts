import { expect, it } from 'vitest'
import { createParser } from './markdown'
import { repairFences } from './fences'

const parser = createParser(true)
const render = (s: string) => parser.parse(s, { async: false })

it('keeps the explanation and following numbered point out of a misplaced closing fence', () => {
  const raw = '1. **数据**：```\n217.6 → 141.2 → 59.4 min\n```\n所以 **应修改**。\n\n2. **图表**：复核。'
  const html = render(raw)
  expect(html).not.toContain('```')
  expect(html).not.toContain('class="snippet"')
  expect(html).toContain('<code>217.6 → 141.2 → 59.4 min</code>')
  expect(html).toContain('所以 <strong>应修改</strong>。')
  expect(html.match(/<ol/g)).toHaveLength(1)
  expect(html.match(/<li>/g)).toHaveLength(2)
  expect(html).toContain('<strong>图表</strong>')
  expect(render(raw.replaceAll('\n', '\r\n'))).toBe(html)
  for (let end = raw.indexOf('所以'); end <= raw.length; end++)
    expect(render(raw.slice(0, end))).not.toContain('class="snippet"')
})

it('repairs a language fence inside a list without dropping the next paragraph', () => {
  const html = render('10. 例子: ```ts\nconst x = 1\n  f(x)\n```\n然后检查。\n\n11. 完成。')
  expect(html.match(/class="snippet"/g)).toHaveLength(1)
  expect(html).toContain('<span>ts</span>')
  expect(html).toContain('const x = 1\n  f(x)')
  expect(html).toMatch(/然后检查。[\s\S]*<\/li>[\s\S]*<li>/)
  expect(html).toContain('<ol start="10">')
})

it('preserves existing fences, examples, partial streams and inline delimiters', () => {
  for (const raw of [
    '标题：```\n尚在输入',
    '1. **输出**：```行内代码```',
    '````md\n原文：```\nabc\n```\n````',
    '~~~markdown\n标题：```ts\nx\n```\n~~~',
    '    example：```\n    a\n    ```',
    '示例：\n```ts\nconst value = 42\n```',
    '代码如下：```ts\nfoo()\n```js\nbar()\n```',
  ])
    expect(repairFences(raw)).toBe(raw)
})
