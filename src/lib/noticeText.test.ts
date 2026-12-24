import { describe, expect, it } from 'vitest'
import { noticeText } from './noticeText'

const session = { event: 'done', lang: 'zh', title: '整理报告', cwd: 'D:\\work\\reports' } as const
const action = (tool_name: string, input: unknown, description?: string) =>
  noticeText({ ...session, event: 'action', request: { tool_name, input, description } })

describe('system notification text', () => {
  it('omits titles, paths, questions and previews when only status is requested', () => {
    const request = { tool_name: 'AskUserQuestion', input: { questions: [{ question: '私人问题' }] } }
    expect(noticeText({ ...session, event: 'action', request }, false)).toEqual({
      title: '会话需要操作',
      body: '打开会话查看详情。',
    })
    expect(noticeText({ ...session, title: '', prompt: '私人问题', answer: '私人回复' }, false)).toEqual(
      {
        title: '会话已完成',
        body: '打开会话查看详情。',
      },
    )
  })

  it('keeps the session in the title and previews the response without Markdown or full paths', () => {
    expect(
      noticeText({
        ...session,
        answer:
          '## **已完成**\n\n- [下载报告](https://example.org/a?key=private) 或打开 `D:\\Team Files\\draft\\report.md`。',
      }),
    ).toEqual({ title: '已完成 · 整理报告', body: '已完成 下载报告 或打开 report.md。' })
  })

  it('puts the completion status first and falls back to a safe task or project name', () => {
    const task = { ...session, prompt: '复核第 7 页表格', answer: '核对完毕。' }
    expect(noticeText(task).title).toBe('已完成 · 整理报告')
    for (const title of ['', '  · ', '新会话', 'New chat', '\u200b\ufeff'])
      expect(noticeText({ ...task, title }).title).toBe('已完成 · 复核第 7 页表格')
    expect(noticeText({ ...task, lang: 'en', title: 'Review slides' }).title).toBe(
      'Completed · Review slides',
    )
    expect(noticeText({ ...task, title: '', prompt: '密码是 private' }).title).toBe('已完成 · reports')
    expect(noticeText({ ...task, title: '', cwd: '', prompt: '' }).title).toBe('会话已完成')
  })

  it('does not repeat an existing status in the title', () => {
    expect(noticeText({ ...session, title: '已完成 · 整理报告' }).title).toBe('已完成 · 整理报告')
    expect(noticeText({ ...session, lang: 'en', title: 'Completed' }).title).toBe('Completed')
  })

  it('shows the first question with option labels only', () => {
    const request = {
      tool_name: 'AskUserQuestion',
      input: {
        questions: [
          {
            question: '选择**语言**？',
            options: [{ label: '中文', description: 'private' }, { label: 'English' }],
          },
          { question: 'Another question?' },
        ],
      },
    }
    expect(noticeText({ ...session, event: 'action', request, answer: 'old reply' })).toEqual({
      title: '需要回答 · 整理报告',
      body: '选择语言？（中文 / English）',
    })
  })

  it('uses the plan heading and a short summary rather than the full instructions', () => {
    expect(
      action('ExitPlanMode', {
        plan: '# 更新索引\n- 先验证文件\n- 再执行部署',
        allowedPrompts: [{ tool: 'Bash', prompt: 'private' }],
      }),
    ).toEqual({ title: '需要确认计划 · 整理报告', body: '更新索引 先验证文件' })
  })

  it('describes an approval without passing through commands, prompts, file contents or arguments', () => {
    expect(action('Bash', { description: '检查文档', command: 'echo private' })).toEqual({
      title: '需要授权 · 整理报告',
      body: 'Bash · 检查文档',
    })
    expect(
      action('PowerShell', { description: 'Get-Item private', command: 'Get-Item private' }).body,
    ).toBe('PowerShell')
    expect(
      action('Write', { content: 'private', file_path: '/private/docs/final.pdf' }, '导出报告').body,
    ).toBe('Write · 导出报告 · final.pdf')
    expect(action('Read', { file_path: 'C:\\private\\docs\\README.md' }).body).toBe('Read · README.md')
    expect(action('mcp__internal__review', { prompt: 'private', args: { query: 'private' } }).body).toBe(
      'review',
    )
  })

  it('does not surface credentials, query strings, fenced code or control characters', () => {
    for (const text of [
      'https://user:private@example.org/test?x=private',
      'Authorization: Bearer private',
      '密钥：private',
      '密码是 private',
      'the API key is private',
      'ANTHROPIC_API_KEY="private"',
      'sk-ant-private',
      'ghp_private',
      '```js\nconst msg = "private"\n```',
      '~~~sh\necho private',
      '    const msg = "private"',
      '-----BEGIN PRIVATE KEY-----\nprivate',
      '{"command":"private"}',
    ]) {
      const notice = noticeText({ ...session, title: text, answer: text })
      expect(notice.title + notice.body).not.toContain('private')
    }
    expect(noticeText({ ...session, answer: '\u202e安全\0\n\n下一行' }).body).toBe('安全 下一行')
  })

  it('keeps numeric results but excludes command echoes hidden inside a description', () => {
    expect(noticeText({ ...session, answer: '通过 8/8 项测试。' }).body).toBe('通过 8/8 项测试。')
    expect(action('Bash', { command: 'cat private' }, 'Run cat private now').body).toBe('Bash')
    expect(action('WebFetch', { path: 'https://example.org/private?token=private' }).body).toBe(
      'WebFetch',
    )
  })

  it('limits native UTF-16 length without cutting a joined emoji', () => {
    const symbol = '👩🏽‍💻'
    const notice = noticeText({ ...session, title: symbol.repeat(100), answer: symbol.repeat(100) })
    expect(notice.title.length).toBeLessThanOrEqual(63)
    expect(notice.body.length).toBeLessThanOrEqual(255)
    expect(notice.title.replaceAll(symbol, '')).toBe('已完成 · …')
    expect(notice.body.replaceAll(symbol, '')).toBe('…')
  })

  it('uses English labels and a safe project fallback for missing or malformed payloads', () => {
    expect(noticeText({ ...session, lang: 'en', title: '', answer: 'Ready to publish.' })).toEqual({
      title: 'Completed · reports',
      body: 'Ready to publish.',
    })
    expect(
      noticeText({
        ...session,
        lang: 'en',
        event: 'action',
        request: { tool_name: 'AskUserQuestion', input: { questions: [null] } },
      }),
    ).toEqual({
      title: 'Question for you · 整理报告',
      body: 'reports',
    })
    expect(noticeText({ ...session, lang: 'en', event: 'action', cwd: '', title: '' })).toEqual({
      title: 'Action required · CCG',
      body: 'Open the session for details.',
    })
  })

  it('never reports a failed run as a success or quotes an earlier reply', () => {
    for (const event of ['done', 'action'] as const) {
      const notice = noticeText({
        ...session,
        event,
        lang: 'en',
        error: true,
        answer: 'Previous success',
      })
      expect(notice.title).toBe('Action required · 整理报告')
      expect(notice.body).toContain('error')
      expect(notice.body).not.toContain('Previous success')
    }
  })
})
