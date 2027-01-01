import { basename, type Lang } from './claude'
import { writeTool } from './fold/streamPath'

export type NoticeDetails = {
  answer?: string | null
  source?: 'subtask' | 'side'
  error?: boolean
}

type Notice = NoticeDetails & {
  event: 'done' | 'action'
  lang: Lang
  title: string
  cwd: string
  prompt?: string
  request?: unknown
}

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

// The native fallback has room for 63 UTF-16 units in a title. Preserve
// whole graphemes (including emoji with modifiers and joined sequences).
function clip(text: string, limit: number) {
  if (text.length <= limit) return text
  let end = 0
  for (const { index, segment } of new Intl.Segmenter().segment(text)) {
    if (index + segment.length >= limit) break
    end = index + segment.length
  }
  return text.slice(0, end).trimEnd() + '…'
}

// Notification text can appear on the lock screen. Skip questionable lines
// instead of guessing how much of a credential or shell invocation is safe.
const sensitive =
  /(?:api[_ -]?key|token|password|passwd|secret|authorization|密钥|口令|密码|令牌|私钥)[\s"']*(?:[:=：是为]|is\b)|\b(?:bearer\s+|sk-|gh[pousr]_|github_pat_|glpat-|xox[baprs]-|eyJ[\w-]+\.|(?:AKIA|ASIA)\w{16}|AIza[\w-]{35})|[\w-]{40,}/i
const shell =
  /^(?:bash|cd|cmd|curl|echo|git|node|npm|npx|pnpm|powershell|pwsh|python3?|sh|yarn)(?:\.exe)?\s|[|$]|\s--?[a-z]|&&/i

function plain(value: unknown, lines = 1): string {
  if (typeof value !== 'string') return ''
  const source = value
    .slice(0, 4096)
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*/g, '')
  const parts: string[] = []
  for (const line of source.split('\n')) {
    if (/^(?: {4}|\t)|^\s*[{<|]/.test(line)) continue
    const text = line
      .replace(/^\s*(?:[>#*-]+|\d+[.)])\s*/, '')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<[^>]*>|\b\w+:\/\/[^\s，。！？]+/g, '')
      .replace(/(?:[a-z]:[\\/]|\\\\|(?<!\w)(?:~|\.\.?)?\/)[^"`'，。；、<>]*[\\/]/gi, '')
      .replace(/\*\*|__|~~|`/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (!text || sensitive.test(text) || shell.test(text) || /[?&]\S+=|\\|(?<!\d)\/|\/(?!\d)/.test(text))
      continue
    parts.push(text)
    if (parts.length === lines) break
  }
  return parts.join(' ')
}

function question(input: Record<string, unknown>, zh: boolean) {
  if (!Array.isArray(input.questions)) return ''
  for (const item of input.questions.slice(0, 5)) {
    const q = fields(item)
    const prompt = plain(q.question) || plain(q.header)
    if (!prompt) continue
    const options = Array.isArray(q.options)
      ? q.options
          .slice(0, 4)
          .map((option) => plain(fields(option).label))
          .filter(Boolean)
      : []
    if (!options.length) return prompt
    const labels = options.join(' / ')
    return prompt + (zh ? '（' + labels + '）' : ' (' + labels + ')')
  }
  return ''
}

function fileName(value: unknown) {
  return typeof value === 'string' && !/\w+:\/\/|[?#]/.test(value) ? plain(basename(value)) : ''
}

function approval(tool: string, input: Record<string, unknown>, description: unknown) {
  // Never stringify the request. Commands, prompts, file contents and
  // permission rules are only available inside the session.
  const name = /^[\w.-]+$/.test(tool) ? plain(tool.split('__').at(-1)) : ''
  const file = fileName(input.file_path || input.notebook_path || input.path)
  const command = typeof input.command === 'string' ? input.command.trim().split(/\r?\n/, 1)[0] : ''
  const detail = [input.description, description]
    .filter((text) => typeof text === 'string' && (!command || !text.includes(command)))
    .map((text) => plain(text))
    .find(Boolean)
  return [...new Set([name, detail, file].filter(Boolean))].join(' · ')
}

// The taskbar and the desktop notification share the same broad action types.
export type ActionKind = 'action' | 'error' | 'question'
export function actionKind(tool: unknown, error = false): ActionKind {
  if (error) return 'error'
  return tool === 'AskUserQuestion' ? 'question' : 'action'
}

function approvalIcon(tool: string) {
  if (tool === 'Bash' || tool === 'PowerShell' || tool === 'Shell') return 'command'
  if (writeTool(tool)) return 'write'
  if (tool === 'Read') return 'read'
  if (tool === 'WebFetch' || tool === 'WebSearch') return 'web'
  if (tool === 'Workflow') return 'workflow'
  if (tool.startsWith('mcp__')) return 'mcp'
  return 'approval'
}

function subject(value: unknown) {
  const text = plain(value)
    .replace(/[\u200b\u2060\ufeff]/g, '')
    .trim()
  if (!/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(text) || /^(?:new chat|新会话)$/i.test(text))
    return ''
  return text
}

// The taskbar can expose the title of a different chat. Apply the same
// redaction as a desktop notification, without consulting its transcript.
export function noticeTopic(title: string, cwd: string, limit: number) {
  return clip(subject(title) || subject(fileName(cwd)), limit)
}

export function noticeText(
  { event, lang, title, cwd, prompt, request, answer, source, error }: Notice,
  preview = true,
) {
  const zh = lang === 'zh'
  if (!preview) {
    const complete = event === 'done' && !error
    return {
      icon: complete ? 'done' : 'action',
      title: complete
        ? zh
          ? '会话已完成'
          : 'Session complete'
        : zh
          ? '会话需要操作'
          : 'Action required',
      body: zh ? '打开会话查看详情。' : 'Open the session for details.',
    }
  }
  const project = fileName(cwd)
  const topic = subject(title) || (event === 'done' && !error && subject(prompt)) || subject(project)
  const session = topic || 'CCG'
  const req = fields(request)
  const tool = typeof req.tool_name === 'string' ? req.tool_name : ''
  const input = fields(req.input)
  const kind = actionKind(tool, error)
  let label = zh ? '会话需要操作' : 'Action required'
  let body = ''
  let icon = 'action'
  if (kind === 'error') {
    icon = 'error'
    body = zh ? '执行出错，请打开会话查看详情。' : 'An error occurred. Open the session for details.'
  } else if (event === 'done') {
    icon = source ?? 'done'
    label = zh ? '已完成' : 'Completed'
    body = plain(answer, 2)
  } else if (kind === 'question') {
    icon = 'question'
    label = zh ? '需要回答' : 'Question for you'
    body = question(input, zh)
  } else if (tool === 'ExitPlanMode') {
    icon = 'plan'
    label = zh ? '需要确认计划' : 'Plan approval required'
    body = plain(input.title) || plain(input.plan, 2) || plain(input.description)
  } else if (request) {
    icon = approvalIcon(tool)
    label = zh ? '需要授权' : 'Approval required'
    body = approval(tool, input, req.description)
  }
  if (!body && project !== session) body = project
  if (!body) body = zh ? '打开会话查看详情。' : 'Open the session for details.'
  // Keep the status visible even when Windows truncates the session name.
  const prefix = label + ' · '
  let heading = session === label || session.startsWith(prefix) ? session : prefix + session
  if (!topic && event === 'done' && !error) heading = zh ? '会话已完成' : 'Session complete'
  return { icon, title: clip(heading, 63), body: clip(body, zh ? 110 : 170) }
}
