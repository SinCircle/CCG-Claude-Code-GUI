import { expect, it } from 'vitest'
import { createParser } from './markdown'

it('links only explicit inline web links and keeps adjacent prose out of the destination', () => {
  const parser = createParser(true)
  const render = (text: string) => parser.parse(text, { async: false })
  const url = 'https://example.org/notice/2/840/view'
  const note = `(${url})，同页还有 2023、2024 级版本可下。`
  expect(render(note)).toBe(`<p>${note}</p>\n`)
  for (const source of [
    `<${url}>`,
    'www.example.org',
    'www.example.md',
    'https://example.org/path/report.pdf?name=local.jpg',
    '[来源][1]\n\n[1]: https://example.org',
    `[来源](${url}`,
  ]) {
    expect(render(source), source).not.toMatch(/<a |<button /)
  }
  const mixed = render(`${url}，见[**通知公告**](${url}?a=1&b=2)，同页还有其他版本。`)
  expect(mixed).toContain(`${url}，见<a href="${url}?a=1&amp;b=2"`)
  expect(mixed).toContain('<strong>通知公告</strong></a>，同页还有其他版本。')
})

it.each([true, false])('parses CJK emphasis in either interface language (zh=%s)', (zh) => {
  const parser = createParser(zh)
  const render = (text: string) => parser.parse(text, { async: false })
  const title = 'Example Studio（示例工作室，现名 Example Media）'
  const line = '找到了：**' + title + '**的短片。'
  for (let i = 0; i < line.length; i++) render(line.slice(0, i))
  expect(render(line)).toContain('找到了：<strong>' + title + '</strong>的短片。')
  expect(render('这是**“测试”**的结果')).toContain('这是<strong>“测试”</strong>的结果')
  expect(render('中文**[标题](https://example.org/)**链接')).toContain('</a></strong>链接')
  expect(render('\\*\\*原样\\*\\*')).toContain('**原样**')
  expect(render('`**a**`')).toContain('<code>**a**</code>')
  expect(render('~~~text\n**a**\n~~~')).toContain('**a**</code>')
  expect(render('$a**b$')).toContain('<span class="tex-inline">a**b</span>')
  expect(render('中文**未完成')).toContain('中文**未完成')
  expect(render('user_account_id')).toContain('user_account_id')
})
