import { expect, it } from 'vitest'
import { createParser } from './markdown'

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
