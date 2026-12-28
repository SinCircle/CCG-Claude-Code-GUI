export type HookScope = 'user' | 'project' | 'local'
export type HookKind = 'command' | 'http' | 'mcp_tool' | 'prompt' | 'agent'
export const kindLabels: Record<HookKind, [string, string]> = {
  command: ['命令', 'Command'],
  http: ['HTTP', 'HTTP'],
  mcp_tool: ['MCP 工具', 'MCP tool'],
  prompt: ['提示词', 'Prompt'],
  agent: ['子代理', 'Agent'],
}
export type HookHandler = Record<string, unknown> & { type: string }
export type HookSettings = { hooks: unknown; disabled: boolean | null; revision: string }
export type HookIndex = { event: string; group: number; handler: number }
export type HookRow = { index: HookIndex; matcher: string; action: HookHandler; summary: string }
export type Rule = { event: string; matcher: string; handler: HookHandler }
export type HookChange =
  | { action: 'policy'; mode: string }
  | { action: 'delete'; index: HookIndex }
  | ({ action: 'save'; index?: HookIndex } & Rule)
export type PluginHooks = {
  id: string
  scope: string
  enabled: boolean
  sources: { file: string; hooks: unknown; modules: string[] }[]
}

export const events: Record<string, string> = {
  PreToolUse: '调用工具前',
  PostToolUse: '调用工具后',
  PostToolUseFailure: '工具调用失败',
  PostToolBatch: '批量调用工具后',
  PermissionRequest: '请求权限',
  PermissionDenied: '权限被拒绝',
  UserPromptSubmit: '提交消息',
  UserPromptExpansion: '展开命令',
  SessionStart: '开始会话',
  SessionEnd: '结束会话',
  Stop: '回复结束',
  StopFailure: '回复失败',
  Interrupt: '中断',
  PreCompact: '压缩前',
  PostCompact: '压缩后',
  PreModelSwitch: '切换模型前',
  PostModelSwitch: '切换模型后',
  SubagentStart: '子代理启动',
  SubagentStop: '子代理结束',
  TeammateIdle: '团队成员空闲',
  TaskCreated: '创建任务',
  TaskCompleted: '完成任务',
  Notification: '通知',
  ConfigChange: '配置变化',
  InstructionsLoaded: '加载指令',
  PreSkillShellCommand: '技能执行命令前',
  CwdChanged: '工作目录变更',
  DirectoryAdded: '添加目录',
  FileChanged: '文件变化',
  WorktreeCreate: '创建工作树',
  WorktreeRemove: '移除工作树',
  Elicitation: 'MCP 请求输入',
  ElicitationResult: 'MCP 收到输入',
  MessageDisplay: '展示消息',
  Setup: '初始化',
}
const modelEvents = new Set([
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PostToolBatch',
  'PermissionDenied',
  'Stop',
  'SubagentStop',
  'TaskCompleted',
  'TaskCreated',
  'TeammateIdle',
  'UserPromptExpansion',
  'UserPromptSubmit',
])
const unfiltered = new Set([
  'CwdChanged',
  'UserPromptSubmit',
  'PostToolBatch',
  'Stop',
  'TeammateIdle',
  'TaskCreated',
  'TaskCompleted',
  'WorktreeCreate',
  'WorktreeRemove',
  'MessageDisplay',
])
export const hasMatcher = (event: string) => !unfiltered.has(event)
export function hookKinds(event: string): HookKind[] {
  if (event === 'Setup') return ['command']
  if (event === 'SessionStart') return ['command', 'mcp_tool']
  const kinds: HookKind[] = ['command', 'http', 'mcp_tool']
  if (modelEvents.has(event)) kinds.push('prompt', 'agent')
  if (event === 'PermissionRequest') kinds.push('prompt')
  return kinds
}
export function exampleMatcher(event: string) {
  if (event.endsWith('Compact')) return 'manual|auto'
  if (event === 'SessionStart') return 'startup|resume'
  if (event === 'FileChanged') return '.env|package.json'
  if (event === 'Notification') return 'permission_prompt'
  if (event.startsWith('Subagent')) return 'Explore|Plan'
  if (event.includes('Tool') || event.startsWith('Permission')) return 'Edit|Write'
  return '*'
}
export function describe(handler: HookHandler) {
  if (typeof handler.statusMessage === 'string' && handler.statusMessage.trim())
    return handler.statusMessage
  if (handler.type === 'http') {
    try {
      return new URL(String(handler.url)).origin
    } catch {
      return 'HTTP'
    }
  }
  if (handler.type === 'mcp_tool') return [handler.server, handler.tool].join(' / ')
  return String(handler.command || handler.prompt || handler.type).split(/\r?\n/)[0]
}

export function hookRows(hooks: unknown): HookRow[] {
  const rows: HookRow[] = []
  if (!hooks || typeof hooks !== 'object') return rows
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue
    groups.forEach((g, group) => {
      if (!Array.isArray(g?.hooks)) return
      g.hooks.forEach((action: HookHandler, handler: number) => {
        if (!action || typeof action.type !== 'string') return
        rows.push({
          index: { event, group, handler },
          matcher: typeof g.matcher === 'string' ? g.matcher : '',
          action,
          summary: describe(action),
        })
      })
    })
  }
  return rows
}

export const editableKind = (s: string): s is HookKind => Object.hasOwn(kindLabels, s)

export function editorValues(action: HookHandler) {
  const { type, timeout, ...extra } = action
  const fields =
    type === 'mcp_tool'
      ? ['server', 'tool']
      : [type === 'http' ? 'url' : type === 'command' ? 'command' : 'prompt']
  const value = String(extra[fields[0]] ?? '')
  const tool = String(extra.tool ?? '')
  for (const field of fields) delete extra[field]
  return {
    value,
    tool,
    timeout: typeof timeout === 'number' ? timeout : undefined,
    extra: Object.keys(extra).length ? JSON.stringify(extra, null, 2) : '',
  }
}
export type EditorValues = ReturnType<typeof editorValues>
export function handlerFor(type: HookKind, form: EditorValues): HookHandler {
  let extra: Record<string, unknown> = {}
  if (form.extra.trim()) {
    try {
      extra = JSON.parse(form.extra)
    } catch {
      throw new Error('json')
    }
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) throw new Error('json')
  }
  if (!form.value.trim() || (type === 'mcp_tool' && !form.tool.trim())) throw new Error('required')
  if (form.timeout != null && (!Number.isFinite(form.timeout) || form.timeout <= 0))
    throw new Error('timeout')
  if (type === 'http') {
    try {
      if (!['http:', 'https:'].includes(new URL(form.value).protocol)) throw new Error()
    } catch {
      throw new Error('url')
    }
  }
  const core =
    type === 'mcp_tool'
      ? { server: form.value.trim(), tool: form.tool.trim() }
      : type === 'http'
        ? { url: form.value.trim() }
        : type === 'command'
          ? { command: form.value }
          : { prompt: form.value }
  if (['type', 'timeout', ...Object.keys(core)].some((k) => Object.hasOwn(extra, k)))
    throw new Error('duplicate')
  const strings = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === 'string')
  const object = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v)
  if (
    ['statusMessage', 'if', 'model'].some((k) => k in extra && typeof extra[k] !== 'string') ||
    ['async', 'asyncRewake'].some((k) => k in extra && typeof extra[k] !== 'boolean') ||
    ['args', 'allowedEnvVars'].some((k) => k in extra && !strings(extra[k])) ||
    ('input' in extra && !object(extra.input)) ||
    ('headers' in extra && (!object(extra.headers) || !strings(Object.values(extra.headers as object))))
  )
    throw new Error('options')
  return { ...extra, ...core, type, ...(form.timeout != null && { timeout: form.timeout }) }
}
