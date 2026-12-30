import { diffLines } from 'diff'
import { destination, writeTool } from './streamPath'
import { imageExtension } from './fileLinks'
import { printable, toolRunning, type Action, type Group, type Lang } from './feed'
import { workflowMeta } from '../workflowMeta'
import { basename } from '../claude'
export { writeTool }

// The text delta can end in the middle of an escape. Parse only complete
// escape sequences and never evaluate source text sent by a tool.
export function toolInput(item: Action): Record<string, any> {
  const raw = item.partial
  if (!raw || item.writeTail) {
    if (item.input == null) return {}
    return typeof item.input === 'object' && !Array.isArray(item.input)
      ? item.input
      : { value: item.input }
  }
  try {
    const value = JSON.parse(raw)
    return value && typeof value === 'object' ? value : {}
  } catch {
    /* incomplete */
  }
  const input: Record<string, string> = Object.create(null)
  const fields =
    /"(file_path|notebook_path|path|content|old_string|new_string|new_source|command|description|query|pattern|url|scriptPath|script|name|skill|subject)"\s*:\s*"/g
  let match: RegExpExecArray | null
  while ((match = fields.exec(raw))) {
    const start = fields.lastIndex
    let end = start
    for (; end < raw.length && raw[end] !== '"'; end++) {
      if (raw[end] !== '\\') continue
      const n = raw[end + 1] === 'u' ? 6 : 2
      if (end + n > raw.length) break
      end += n - 1
    }
    fields.lastIndex = end + 1
    if (match[1] === 'path' && !writeTool(item.name) && item.name !== 'Read') continue
    // Bodies can be previewed incrementally. Names and descriptions are
    // atomic, even when the stream splits inside an escaped quote.
    if (
      raw[end] !== '"' &&
      !/^(content|old_string|new_string|new_source|script|command)$/.test(match[1])
    )
      break
    try {
      input[match[1]] = JSON.parse('"' + raw.slice(start, end) + '"')
    } catch {
      /* invalid fragment */
    }
  }
  return input
}

// A streamed body may omit the destination supplied in the opening block.
function fileDestination(item: Action, input: Record<string, any>) {
  return destination(input) ?? destination(item.input)
}

export function fileTarget(item: Action, input = toolInput(item)) {
  return fileDestination(item, input)?.path ?? ''
}

// This is a presentation choice only. Keep the CLI's Read/Edit/Write name
// for the operation, diff, approvals, receipts and accessible label.
export function toolGlyph(item: Action, input?: Record<string, any>) {
  if (item.name !== 'Read' && !writeTool(item.name)) return item.name
  const path = (destination(input ?? item.input)?.path ?? fileTarget(item, input)).replaceAll('\\', '/')
  if (item.name === 'Read' && imageExtension.test(path)) return 'Image'
  if (/(?:^|\/)MEMORY\.md$/i.test(path)) return 'Memory'
  // Include topic notes and agent memories, without reclassifying unrelated
  // files such as src/memory/allocator.ts or docs/memory/design.md.
  return /(?:^|\/)(?:projects\/[^/]+\/memory|\.claude\/(?:memory|agent-memory(?:-local)?\/[^/]+))\/(?:[^/]+\/)*[^/]+\.md$/i.test(
    path,
  )
    ? 'Memory'
    : item.name
}

export function relativePath(path: string, cwd = '') {
  // Only shorten paths inside the actual project. Never disguise a sibling or
  // a path using ".." as a local change.
  const base = cwd.replaceAll('\\', '/').replace(/\/+$/, '') + '/'
  const normalized = path.replaceAll('\\', '/')
  if (!cwd || normalized.split('/').includes('..')) return path
  const windows = /^[a-z]:\/|^\/\//i.test(base)
  const inside = windows
    ? normalized.toLowerCase().startsWith(base.toLowerCase())
    : normalized.startsWith(base)
  return inside ? normalized.slice(base.length) || '.' : path
}

export function toolName(name: string, lang: Lang): string {
  if (name === 'Workflow') return lang === 'zh' ? '工作流' : 'Workflow'
  if (name === 'Retry') return lang === 'zh' ? '重试' : 'Retry'
  if (name === 'Tool') return lang === 'zh' ? '工具' : 'Tool'
  if (name.startsWith('mcp__')) return name.slice(5).split('__').join(' · ')
  return name
}

function shellCaption(command: string, cwd: string) {
  // Skip the redundant Git Bash directory prefix in a summary only. Expanded
  // details and approval always preserve the complete command.
  const cd = command.match(/^cd\s+(?:"([^"]+)"|'([^']+)'|([^&\s]+))\s*&&\s*(.+)$/)
  if (!cd || !cwd) return command
  const dir = (cd[1] || cd[2] || cd[3]).replace(/^\/([a-z])\//i, '$1:/')
  return relativePath(dir.replace(/[/\\]+$/, '') + '/', cwd) === '.' ? cd[4] : command
}

// Keep the field identity alongside the complete value. A shortened preview
// or a coincidentally equal option (e.g. Grep path and pattern) isn't enough
// to decide which input the expanded heading has already rendered.
type ToolHeading = { field: string; text: string; summary: string }

function inputHeading(a: Action, input: Record<string, any>, cwd: string): ToolHeading {
  if (a.name === 'Workflow') {
    const { name, description } = workflowMeta(input)
    const text = name || description
    return { field: '', text, summary: text.split(/[\r\n]/, 1)[0].slice(0, 160) }
  }
  const file = fileDestination(a, input)
  if (file && (file.key !== 'path' || writeTool(a.name) || a.name === 'Read'))
    return { field: file.key, text: file.path, summary: relativePath(file.path, cwd) }
  for (const field of [
    'questions',
    'description',
    'command',
    'query',
    'pattern',
    'url',
    'path',
    'subject',
    'skill',
    'prompt',
    'task_id',
    'progress',
  ]) {
    const text =
      field === 'questions'
        ? input.questions?.[0]?.question
        : field === 'progress'
          ? a.progress
          : input[field]
    if (typeof text !== 'string' || !text) continue
    const line = text.trim().split(/[\r\n]/, 1)[0]
    const summary = field === 'command' ? shellCaption(line, cwd) : line
    return { field, text, summary: summary.slice(0, 400) }
  }
  return { field: '', text: '', summary: '' }
}

export function target(a: Action, input = toolInput(a), cwd = ''): string {
  return inputHeading(a, input, cwd).summary
}

type Category =
  | 'workflow'
  | 'read'
  | 'edit'
  | 'write'
  | 'run'
  | 'search'
  | 'web'
  | 'agent'
  | 'ask'
  | 'plan'
  | 'task'
  | 'skill'
  | 'mcp'
  | 'other'
const categories = new Map<string, Category>([
  ['Workflow', 'workflow'],
  ['Read', 'read'],
  ['Bash', 'run'],
  ['PowerShell', 'run'],
  ['Grep', 'search'],
  ['Glob', 'search'],
  ['WebSearch', 'web'],
  ['WebFetch', 'web'],
  ['Task', 'agent'],
  ['Agent', 'agent'],
  ['Write', 'write'],
  ['AskUserQuestion', 'ask'],
  ['EnterPlanMode', 'plan'],
  ['ExitPlanMode', 'plan'],
  ['Skill', 'skill'],
  ['ListAgents', 'agent'],
  ['ListPeers', 'agent'],
  ['TodoWrite', 'task'],
])
const zhLabels: Record<Category, (count: number) => string> = {
  workflow: (n) => n + ' 个工作流',
  read: (n) => '读取 ' + n + ' 次',
  edit: (n) => '编辑 ' + n + ' 次',
  write: (n) => '写入 ' + n + ' 次',
  ask: (n) => '提问 ' + n + ' 次',
  plan: (n) => '规划 ' + n + ' 次',
  task: (n) => n + ' 项任务操作',
  skill: (n) => '调用技能 ' + n + ' 次',
  mcp: (n) => n + ' 次 MCP 调用',
  run: (n) => '运行 ' + n + ' 条命令',
  search: (n) => '搜索 ' + n + ' 次',
  web: (n) => '联网 ' + n + ' 次',
  agent: (n) => n + ' 个子代理',
  other: (n) => n + ' 次工具调用',
}
const enLabels: Record<Category, [string, string]> = {
  workflow: ['workflow', 'workflows'],
  read: ['read', 'reads'],
  edit: ['edit', 'edits'],
  write: ['write', 'writes'],
  ask: ['question', 'questions'],
  plan: ['plan action', 'plan actions'],
  task: ['task action', 'task actions'],
  skill: ['skill', 'skills'],
  mcp: ['MCP call', 'MCP calls'],
  run: ['command', 'commands'],
  search: ['search', 'searches'],
  web: ['web request', 'web requests'],
  agent: ['agent', 'agents'],
  other: ['tool call', 'tool calls'],
}

function category(name: string): Category {
  if (categories.has(name)) return categories.get(name)!
  if (writeTool(name)) return 'edit'
  if (/^Task/.test(name)) return 'task'
  if (/^mcp__/.test(name)) return 'mcp'
  return 'other'
}

export function summarize(actions: Action[], lang: Lang) {
  const zh = lang === 'zh'
  const counts = new Map<Category, number>()
  const paths = new Map<Category, Set<string>>()
  const others = new Set<string>()
  let tools = 0,
    thinkingMs = 0
  for (const action of actions) {
    if (action.role === 'thought') thinkingMs += action.duration || 0
    if (action.role !== 'tool') continue
    tools++
    const cat = category(action.name)
    if (cat === 'read' || cat === 'edit' || cat === 'write') {
      const input = action.input as Record<string, unknown> | null
      const path = input?.file_path ?? input?.notebook_path
      if (typeof path === 'string' && path) {
        const names = paths.get(cat) ?? new Set()
        names.add(path)
        paths.set(cat, names)
      }
    }
    if (cat === 'other') others.add(action.name)
    counts.set(cat, (counts.get(cat) || 0) + 1)
  }
  const parts: string[] = []
  if (thinkingMs > 0)
    parts.push((zh ? '思考 ' : 'Thought ') + Math.max(1, Math.round(thinkingMs / 1000)) + 's')
  for (const [category, n] of counts) {
    if (category === 'workflow' && n === 1) {
      const title = target(actions.find((a) => a.name === 'Workflow' && a.role === 'tool')!)
      parts.push(toolName('Workflow', lang) + (title ? ' · ' + title : ''))
    } else if (category === 'other' && others.size === 1) {
      parts.push(toolName([...others][0], lang) + (n === 1 ? '' : ' × ' + n))
    } else if (paths.get(category)?.size === n) {
      const verb =
        category === 'read'
          ? ['读取', 'Read']
          : category === 'write'
            ? ['写入', 'Wrote']
            : ['编辑', 'Edited']
      parts.push(zh ? verb[0] + ' ' + n + ' 个文件' : verb[1] + ' ' + n + (n === 1 ? ' file' : ' files'))
    } else {
      parts.push(zh ? zhLabels[category](n) : n + ' ' + enLabels[category][n === 1 ? 0 : 1])
    }
  }
  const caption = parts.join('  ·  ') || (zh ? '后台活动' : 'Background activity')
  return { tools, caption }
}

export function pendingAction(actions: Action[]) {
  // Background-only task events have a separate status below the transcript.
  return actions.findLast(toolRunning)
}

export function liveAction({ actions, lastResult }: Group) {
  // A tool receipt can arrive in the same batch as its call. Keep that
  // action until the next call or real reply, even across thinking blocks.
  return (
    pendingAction(actions) ??
    (lastResult != null ? actions[lastResult] : actions.findLast((a) => a.role === 'tool')) ??
    actions.findLast((a) => a.role !== 'thought')
  )
}

export function toolHeading(
  item: Action,
  input: Record<string, any>,
  lang: Lang,
  cwd = '',
): ToolHeading {
  if (category(item.name) !== 'run' && item.name !== 'Monitor') return inputHeading(item, input, cwd)

  const description = typeof input.description === 'string' ? input.description.trim() : ''
  const command = typeof input.command === 'string' ? input.command : ''
  for (const text of [description, item.summary?.trim()]) {
    if (text && text !== command.trim() && subject(text))
      return { field: 'description', text, summary: text.split(/[\r\n]/, 1)[0].slice(0, 400) }
  }
  // The command often streams first. Only reveal raw source on expansion.
  const summary = item.error ? (lang === 'zh' ? '未能运行命令' : 'Could not run command') : ''
  return { field: command ? 'command' : '', text: command || summary, summary }
}

export function fileTitle(item: Action, lang: Lang, file?: string) {
  const read = item.name === 'Read'
  const write = item.name === 'Write'
  const verb = read ? '读取' : write ? '写入' : '编辑'
  const en = read ? 'read' : write ? 'write' : 'edit'
  if (item.error)
    return lang === 'zh'
      ? '未能' + verb + (file ? ' ' + file : '文件')
      : 'Could not ' + en + ' ' + (file || 'file')
  if (!file) return ''
  if (item.done) {
    const past = read ? 'Read' : write ? 'Wrote' : 'Edited'
    return lang === 'zh' ? '已' + verb + ' ' + file : past + ' ' + file
  }
  const active = lang === 'zh' ? '正在' + verb : read ? 'Reading' : write ? 'Writing' : 'Editing'
  return active + ' ' + file
}

// Only put short, human-readable subjects in the live row. A whole command,
// prompt, URL with credentials, regular expression or object belongs in details.
function subject(value: unknown) {
  if (typeof value !== 'string') return ''
  const line = value
    .trim()
    .split(/[\r\n]/, 1)[0]
    .slice(0, 160)
  if (/^[{\[]|^(?:[a-z]:|\.{0,2}|~)[\\/]|:\/\//i.test(line)) return ''
  return line
}

function searchSubject(value: unknown) {
  const text = subject(value)
  return /[\\/*^$|()\[\]{}]/.test(text) ? '' : text
}

function site(url: unknown) {
  if (typeof url !== 'string') return ''
  try {
    const target = new URL(url)
    return /^https?:$/.test(target.protocol) ? target.hostname : ''
  } catch {
    return ''
  }
}

export function currentTitle(item: Action, lang: Lang, cwd = '') {
  const { name, role, done, error } = item
  const zh = lang === 'zh'
  if (role === 'thought') return zh ? '正在思考…' : 'Thinking…'
  if (role === 'agentText') return zh ? '已收到子代理回复' : 'Received a subagent reply'
  if (role === 'activity') {
    if (done || error) return zh ? '已收到后台更新' : 'Received a background update'
    return zh ? '正在等待后台任务…' : 'Waiting for a background task…'
  }
  const input = toolInput(item)
  if (name === 'Read' || writeTool(name)) return fileTitle(item, lang, basename(fileTarget(item, input)))
  if (category(name) === 'run' || name === 'Monitor') return toolHeading(item, input, lang, cwd).summary
  if (!done && !error) {
    // Wait for the subject of a descriptive action. No timer can tell us
    // whether a network pause represents the end of a word or of the label.
    switch (name) {
      case 'Grep':
      case 'Glob':
        if (!input.pattern) return ''
        break
      case 'WebSearch':
        if (!input.query) return ''
        break
      case 'WebFetch':
        if (!input.url) return ''
        break
      case 'Task':
      case 'Agent':
        if (!input.description) return ''
        break
      case 'Skill':
        if (!input.skill) return ''
        break
      case 'TaskCreate':
        if (!input.subject) return ''
        break
      case 'Workflow':
        if (!target(item, input)) return ''
    }
  }
  const label = (running: string, finished: string, detail = '') => {
    const title = error ? (zh ? '未完成' : 'Not completed') : done ? finished : running
    return title + (detail ? ' ' + detail : done || error ? '' : '…')
  }
  switch (name) {
    case 'AskUserQuestion':
      return label(zh ? '等待回答' : 'Waiting for an answer', zh ? '已收到回答' : 'Received an answer')
    case 'ExitPlanMode':
      return label(
        zh ? '等待确认计划' : 'Waiting for plan approval',
        zh ? '已确认计划' : 'Plan approved',
      )
    case 'EnterPlanMode':
      return label(
        zh ? '正在进入计划模式' : 'Entering plan mode',
        zh ? '已进入计划模式' : 'Entered plan mode',
      )
    case 'Grep':
      return label(
        zh ? '正在搜索' : 'Searching for',
        zh ? '已搜索' : 'Searched for',
        searchSubject(input.pattern) || (zh ? '项目内容' : 'matches'),
      )
    case 'Glob':
      return label(
        zh ? '正在查找' : 'Finding',
        zh ? '已查找' : 'Looked for',
        searchSubject(input.pattern) || (zh ? '文件' : 'files'),
      )
    case 'WebSearch': {
      const query = subject(input.query)
      return label(
        zh ? '正在联网搜索' : 'Searching the web',
        zh ? '已联网搜索' : 'Searched the web',
        query && !zh ? 'for ' + query : query,
      )
    }
    case 'WebFetch':
      return label(
        zh ? '正在访问' : 'Fetching',
        zh ? '已访问' : 'Fetched',
        site(input.url) || (zh ? '网页' : 'page'),
      )
    case 'ToolSearch':
      return label(zh ? '正在查找工具' : 'Finding tools', zh ? '已查找工具' : 'Looked up tools')
    case 'Workflow':
      // A successful tool receipt acknowledges launch, not completion.
      return label(
        zh ? '正在启动工作流' : 'Starting workflow',
        zh ? '已启动工作流' : 'Started workflow',
        subject(target(item, input)),
      )
    case 'Agent':
    case 'Task':
      return label(
        zh ? '正在委派' : 'Delegating',
        zh ? '已委派' : 'Delegated',
        subject(input.description) || (zh ? '子代理任务' : 'a subtask'),
      )
    case 'Skill':
      return label(
        zh ? '正在加载技能' : 'Loading skill',
        zh ? '已加载技能' : 'Loaded skill',
        subject(input.skill),
      )
    case 'ListAgents':
    case 'ListPeers':
      return label(zh ? '正在查看子代理' : 'Listing agents', zh ? '已查看子代理' : 'Listed agents')
    case 'TaskList':
    case 'TaskGet':
    case 'TaskOutput':
      return label(zh ? '正在查看任务' : 'Checking tasks', zh ? '已查看任务' : 'Checked tasks')
    case 'TaskCreate':
      return label(
        zh ? '正在创建任务' : 'Creating task',
        zh ? '已创建任务' : 'Created task',
        subject(input.subject),
      )
    case 'TaskStop':
      return label(zh ? '正在停止任务' : 'Stopping task', zh ? '已停止任务' : 'Stopped task')
    case 'TaskUpdate':
    case 'TodoWrite':
      return label(
        zh ? '正在更新任务' : 'Updating tasks',
        zh ? '已更新任务' : 'Updated tasks',
        subject(input.subject),
      )
  }
  if (category(name) === 'mcp')
    return label(
      zh ? '正在调用' : 'Using',
      zh ? '已调用' : 'Used',
      toolName(name, lang).replaceAll('_', ' '),
    )
  // Do not use arbitrary input or progress fields as a fallback for new tools.
  return label(toolName(name, lang), zh ? '已调用' : 'Used', done || error ? toolName(name, lang) : '')
}

// Switch the title, icon and animation identity as a unit. A parallel
// receipt can arrive after the following call has already started.
export function liveCaption(group: Group, current: Action, lang: Lang, cwd: string) {
  if (current.role === 'tool' && current.done && !current.error && group.batchSummary) {
    const batch = subject(group.batchSummary)
    if (batch) return { item: current, label: batch }
  }
  const label = currentTitle(current, lang, cwd)
  if (label || current.role !== 'tool') return { item: current, label }
  const { actions, lastResult } = group
  // Only bridge incomplete JSON. Once a tool starts, an absent description
  // must not leave a parallel call's title and timer on screen.
  if (
    current.done ||
    current.toolStarted != null ||
    (current.partial == null && toolInput(current).command)
  ) {
    const tools = actions.filter((a) => a.role === 'tool')
    return { item: current, label: summarize(tools, lang).caption }
  }
  const prior = (item: Action) => {
    if (item === current || item.role !== 'tool') return
    const title = currentTitle(item, lang, cwd)
    if (title) return { item, label: title }
  }
  if (lastResult != null) {
    const previous = prior(actions[lastResult])
    if (previous) return previous
  }
  for (let i = actions.length - 1; i >= 0; i--) {
    const previous = prior(actions[i])
    if (previous) return previous
  }
  return { item: current, label: '' }
}

// A successful Workflow result acknowledges launch, not completion. Keep
// actual output and errors. Omit internal IDs and CLI instructions.
export function workflowLaunch(item: Action, text: string) {
  return (
    item.name === 'Workflow' &&
    item.role === 'tool' &&
    !item.error &&
    /^Workflow launched in (?:the )?background\b/i.test(text.trim())
  )
}

export function toolReceipt(item: Action, text: string, lang: Lang) {
  if (item.error || item.role !== 'tool') return text
  if (workflowLaunch(item, text)) {
    return lang === 'zh' ? '已在后台启动' : 'Launched in the background'
  }
  if (item.name === 'Skill' && /^# Workflow authoring reference\b/i.test(text.trim())) {
    return lang === 'zh' ? '已加载工作流说明' : 'Workflow instructions loaded'
  }
  return text
}

export type CodeLine = { kind: 'add' | 'del' | 'plain'; text: string; edit?: number }
export function changeLines(item: Action, input = toolInput(item)): CodeLine[] {
  if (item.writeTail) return item.writeTail.lines.map((text) => ({ kind: 'add' as const, text }))
  const lines: CodeLine[] = []
  function push(kind: CodeLine['kind'], text: string) {
    if (!text) return
    const rows = text.split(/\r?\n/)
    if (rows[rows.length - 1] === '') rows.pop()
    for (const row of rows) lines.push({ kind, text: row })
  }
  const edits = item.name === 'MultiEdit' && Array.isArray(input.edits) ? input.edits : [input]
  for (const [index, edit] of edits.entries()) {
    if (!edit || typeof edit !== 'object') continue
    const begin = lines.length
    const from = printable(edit.old_string)
    const to = printable(edit.new_string ?? edit.content ?? edit.new_source)
    // Bound CPU time for large/generated files and half-streamed replacements.
    const delta =
      from && to && from.length + to.length < 100000
        ? diffLines(from, to, { timeout: 20, maxEditLength: 500 })
        : null
    if (delta) for (const p of delta) push(p.added ? 'add' : p.removed ? 'del' : 'plain', p.value)
    else {
      push('del', from)
      push('add', to)
    }
    if (edits.length > 1) for (let i = begin; i < lines.length; i++) lines[i].edit = index
  }
  return lines
}
