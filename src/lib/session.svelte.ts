import { kernel } from './kernel.svelte'
import { sessionStatus, type SessionNotice } from './sessionStatus'
import { promptLabel } from './mentions'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { open, confirm } from '@tauri-apps/plugin-dialog'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { SvelteSet } from 'svelte/reactivity'
import { newMonitorOutput, taskUpdates } from './sideUnread'
import { WorkflowIndex } from './workflows'
import { ChecklistIndex } from './checklist'
import { runningAgents, runningWorkflows, updateTasks } from './agents'
import { JobIndex } from './jobs'
import { contextUsage } from './context'
import { StreamProgress } from './streamProgress'
import { retryReason } from './retry'
import { launchPermission, storedPermission } from './preferences'
import {
  editablePrompt,
  commandText,
  internalPrompt,
  normalize,
  messageFor,
  takeAnswered,
  newId,
  respond,
  type Session,
  type Model,
  type Prompt,
  type Lang,
  type Launch,
} from './claude'

export const desktop = isTauri()
export const t = (zh: string, en: string) => (navigation.lang === 'zh' ? zh : en)
const save = (key: string, value: string) => localStorage.setItem('cf:' + key, value)
const load = (key: string) => localStorage.getItem('cf:' + key) || ''
export type SideTab =
  'agents' | 'workflows' | 'tasks' | 'monitor' | 'question' | 'status' | 'mcp' | 'document'
type Panel = '' | 'settings' | 'trust' | 'bypass' | 'commands' | 'rewind' | 'native' | 'context'
type Pending = { resolve: (value: any) => void; reject: (e: any) => void; timer: number }
const navigation = $state({
  lang: (load('lang') as Lang) || ((navigator.language.startsWith('zh') ? 'zh' : 'en') as Lang),
  theme: load('theme') || 'system',
  historyOpen: false,
  historyLoading: false,
  scope: '',
})
let savedSessions = $state.raw<Session[]>([])
let historySeq = 0
let sequence = 0
let viewKey = 0
const connections = new Map<number, Workspace>()
let parked = $state.raw<Workspace[]>([])
let exiting = false
class Workspace {
  notice = $state<SessionNotice>('')
  folderTab = $state(false)
  get waitingForInput() {
    return !!this.approvals.length || this.panel === 'trust'
  }
  get running() {
    return !!(this.busy || this.sidePending || this.hasTasks())
  }
  private noticeVersion = 0
  private acknowledge() {
    ++this.noticeVersion
    this.notice = ''
  }
  private async acknowledgeIfVisible() {
    if (!this.notice || document.hidden) return
    const version = this.noticeVersion
    const visible = await invoke<boolean>('window_in_foreground').catch(() => false)
    if (visible && this === active && version === this.noticeVersion) this.acknowledge()
  }
  private report(event: SessionNotice) {
    if (!event || this.notice === event || exiting) return
    const version = ++this.noticeVersion
    if (this !== active) {
      this.notify(event)
      return
    }
    // Only the selected chat needs a native focus check. A newer event,
    // explicit read or new turn invalidates a pending response.
    if (!desktop) return
    void invoke<boolean>('window_in_foreground')
      .catch(() => document.hasFocus() && !document.hidden)
      .then((visible) => {
        if (!visible && version === this.noticeVersion && !exiting) this.notify(event)
      })
  }
  private notify(event: SessionNotice) {
    this.notice = event
    if (!desktop) return
    const title =
      event === 'action'
        ? t('CCG · 会话需要操作', 'CCG · Action required')
        : t('CCG · 会话已完成', 'CCG · Session complete')
    const body =
      (this.cwd.split(/[\\/]/).filter(Boolean).pop() || 'CCG') +
      ' · ' +
      t('点击返回会话', 'Click to return to the chat')
    void invoke('notify_session', { title, body, key: String(this.key) }).catch((e) =>
      console.warn('Session notification unavailable', e),
    )
  }
  private completeIfIdle() {
    if (!this.running && !this.queue.length && !this.stopping && !this.waitingForInput)
      this.report('done')
  }
  async switchTo(tab: Workspace) {
    if (this.panel || this.rewindPending || this.view === 'native') return
    if (tab === this) {
      this.acknowledge()
      return
    }
    if (!parked.includes(tab)) return
    await this.enter(tab.cwd, { id: tab.rowId, cwd: tab.cwd, title: tab.title, updated: tab.updated })
  }
  async exit() {
    if (exiting || active.rewindPending) return
    const win = getCurrentWindow()
    exiting = true
    try {
      if (kernel.updating || [active, ...parked].some((w) => w.occupied() || w.view === 'native')) {
        await win.show()
        await win.unminimize()
        await win.setFocus()
        if (
          !(await confirm(
            kernel.updating
              ? t(
                  'Claude Code 正在更新。退出将中断更新和当前任务，并丢弃草稿。仍要退出吗？',
                  'Quitting will interrupt the Claude Code update and active tasks and discard drafts. Quit CCG?',
                )
              : t(
                  '完全退出将停止运行中的任务并丢弃未发送的草稿。仍要退出吗？',
                  'Quitting stops active tasks and discards unsent drafts. Quit CCG?',
                ),
            { title: 'CCG' },
          ))
        )
          return
      }
      await win.destroy()
    } finally {
      exiting = false
    }
  }
  get lang() {
    return navigation.lang
  }
  set lang(v: Lang) {
    navigation.lang = v
  }
  get theme() {
    return navigation.theme
  }
  set theme(v: string) {
    navigation.theme = v
  }
  get historyOpen() {
    return navigation.historyOpen
  }
  set historyOpen(v: boolean) {
    navigation.historyOpen = v
  }
  get historyLoading() {
    return navigation.historyLoading
  }
  set historyLoading(v: boolean) {
    navigation.historyLoading = v
  }
  get scope() {
    return navigation.scope
  }
  set scope(v: string) {
    navigation.scope = v
  }
  progress = new StreamProgress()
  view = $state<'history' | 'chat' | 'native'>('history')
  booting = $state(true)
  cwd = $state('')
  title = $state('')
  private titleSeed = ''
  private naming = false
  id = $state('')
  private applyTitle(value: string) {
    const title = promptLabel(value)
      .trim()
      .split(/[\r\n]/, 1)[0]
      .slice(0, 140)
    if (!title || !this.id) return
    this.title = title
    const saved = savedSessions.find((s) => s.id === this.id)
    if (saved && (!saved.named || saved.title !== title)) {
      savedSessions = savedSessions.map((s) => (s === saved ? { ...s, title, named: true } : s))
    }
  }
  private async nameFirstTurn() {
    if (!this.id || !this.titleSeed || this.naming) return
    const description = this.titleSeed
    const { id, generation, title } = this
    this.titleSeed = ''
    this.naming = true
    const valid = () => id === this.id && generation === this.generation && this.title === title
    try {
      // Ask the same CLI to name the session without inserting a chat turn.
      const result = await this.control({ subtype: 'generate_session_title', description })
      if (!valid() || typeof result?.title !== 'string') return
      const generated = result.title.trim().replace(/\s+/g, ' ').slice(0, 140)
      if (!generated) return
      const existing = await invoke<string | null>('assigned_title', { id })
      if (!valid()) return
      if (existing) return this.applyTitle(existing)
      await this.control({
        subtype: 'rename_session',
        session_id: id,
        source: 'model',
        title: generated,
      })
      if (valid()) this.applyTitle(generated)
    } catch {
      // Older CLIs and some providers don't support automatic titles.
      // The first prompt remains the title, with no retries or chat errors.
    } finally {
      if (generation === this.generation) this.naming = false
    }
  }
  get allSessions() {
    return savedSessions
  }
  private updated = $state(Date.now())
  // The editor stays live. Only publish its label to history when leaving the
  // workspace or committing an action, never on each composition event.
  private historyDraft = $state('')
  private publishDraft() {
    this.historyDraft = (
      promptLabel(this.draft.text, this.lang).trim() ||
      this.draft.files[0]?.name ||
      this.sideDraft.trim()
    ).slice(0, 72)
  }
  private get rowId() {
    return this.id || 'draft:' + this.key
  }
  // The first init replaces a draft ID with the CLI session ID. Keep its
  // history row mounted, including any hover, focus or open context menu.
  private initialId = ''
  historyKey(id: string) {
    const workspace = [this, ...parked].find((w) => w.rowId === id)
    return workspace && !workspace.initialId ? 'draft:' + workspace.key : id
  }
  isCurrent(id: string) {
    return this.rowId === id
  }
  sessionState(id: string): '' | 'review' | 'running' | 'draft' | 'done' | 'check' {
    const w = [this, ...parked].find((w) => w.rowId === id)
    if (!w) return ''
    if (w.waitingForInput) return 'review'
    if (w.notice === 'action' || w.error) return 'check'
    if (w.running) return 'running'
    if (w.notice === 'done') return 'done'
    if (w.historyDraft) return 'draft'
    return ''
  }
  sessions = $derived.by(() => {
    const local = [this, ...parked]
      .filter((w) => w.cwd && (w.title || w.historyDraft || w.hasActivity() || w.sideHistory.length))
      .map((w) => ({
        id: w.rowId,
        cwd: w.cwd,
        updated: w.updated,
        title: w.title || w.historyDraft || t('新会话', 'New chat'),
      }))
    const list = [...savedSessions]
    for (const row of local) {
      const index = list.findIndex((s) => s.id === row.id)
      if (index < 0) list.push(row)
      else {
        const saved = list[index]
        // The CLI may initially save only the text preceding an inline image.
        const title = saved.named ? saved.title : row.title
        if (row.updated > saved.updated || saved.title !== title)
          list[index] = { ...saved, title, updated: Math.max(saved.updated, row.updated) }
      }
    }
    return (this.scope ? list.filter((s) => normalize(s.cwd) === normalize(this.scope)) : list).sort(
      (a, b) => b.updated - a.updated,
    )
  })
  loading = $state(false)
  panel = $state<Panel>('')
  error = $state('')
  key = $state(0)
  generation = 0
  checkingTrust = $state(false)
  private initialSettings = $state(false)
  get settingUp() {
    return this.checkingTrust || this.status === 'starting' || this.initialSettings
  }
  status = $state<'off' | 'starting' | 'ready'>('off')
  busy = $state(false)
  stopping = $state(false)
  activity = $state('')
  private retryEvent = $state.raw<any>(null)
  retry = $derived(this.retryEvent ? retryReason(this.retryEvent, this.lang) : '')
  events = $state.raw<any[]>([])
  approvals = $state.raw<any[]>([])
  tasks = $state.raw<Record<string, any>>({})
  private workflowIndex = new WorkflowIndex()
  workflows = $derived(this.workflowIndex.update(this.events, this.tasks))
  private checklistIndex = new ChecklistIndex()
  checklist = $derived(this.checklistIndex.update(this.events))
  private jobIndex = new JobIndex()
  jobs = $derived(this.jobIndex.update(this.events, this.tasks))
  background = $derived.by(() => {
    const jobs = Object.keys(this.tasks).length ? this.jobs : []
    return {
      agents: runningAgents(this.tasks),
      workflows: runningWorkflows(this.tasks),
      tasks:
        this.checklist.filter((item) => item.status !== 'completed').length +
        jobs.filter((j) => !j.monitor && j.state === 'running').length,
      monitor: jobs.filter((j) => j.monitor && j.state === 'running').length,
      question: this.sidePending ? 1 : 0,
    }
  })
  meta = $state.raw<any>({})
  get info() {
    return kernel.info
  }
  models = $state.raw<Model[]>([])
  model = $state('')
  permission = $state('default')
  effort = $state('')
  caps = $state.raw<any>({})
  draft = $state<Prompt>({ text: '', files: [] })
  editing = $state.raw<{ id: string; previous: Prompt; scrollTop: number } | null>(null)
  queue = $state.raw<Prompt[]>([])
  usage = $state.raw<any>({})
  context = $state.raw<any>(null)
  summary = $state.raw<any>(null)
  contextBusy = $state(false)
  actualModel = $state('')
  configuredModel = $state('')
  private savedLevels: Record<string, string> = {}
  private initialLevels = new Map<string, string>()
  actualEffort = $state('')
  modelWindow = $derived(
    contextUsage(this.events, this.usage, this.context ?? this.summary, this.actualModel),
  )
  configuring = $state(false)
  connectingSend = $state(false)
  bypassDisabled = $state(false)
  documentPath = $state('')
  openDocument(path: string) {
    this.documentPath = path
    this.side = 'document'
  }
  sideTabs = $state<SideTab[]>([])
  sideExpanded = $state(false)
  readonly unread = new SvelteSet<SideTab>()
  private notifyTab(id: SideTab) {
    if (this.side !== id && this.sideTabs.includes(id)) this.unread.add(id)
  }
  private activeTab = $state<SideTab | ''>('')
  get side(): '' | SideTab {
    return this.activeTab
  }
  set side(value: '' | SideTab) {
    if (value) {
      this.unread.delete(value)
      if (!this.sideTabs.includes(value)) this.sideTabs.push(value)
      if (innerWidth < 1160) this.historyOpen = false
    } else {
      this.sideExpanded = false
      this.unread.clear()
      this.sideTabs = []
    }
    this.activeTab = value
  }
  toggleSide() {
    this.side = this.side ? '' : 'question'
  }
  workflowId = $state('')
  workflowWorker = $state('')
  agentId = $state('')
  sideHistory = $state.raw<{ question: string; response: string }[]>([])
  sideDraft = $state('')
  sidePending = $state('')
  sideError = $state('')
  private sideRetryEvent = $state.raw<any>(null)
  sideRetry = $derived(this.sideRetryEvent ? retryReason(this.sideRetryEvent, this.lang) : '')
  private sideId = ''
  private modeOverride = ''
  private contextSeq = 0
  private prefSeq = 0
  private knownTrusted = false
  mcp = $state.raw<any[]>([])
  mcpBusy = $state(false)
  rewindTarget = $state('')
  rewindPending = $state(false)
  checkpoints = $state.raw<{ id: string; title: string }[]>([])
  nativeId = $state('')
  fork = false
  private forkSource = ''
  private resumeAt = ''
  private outgoing = new Map<string, Prompt>()
  private pending = new Map<string, Pending>()
  private buf: any[] = []
  private scheduled = 0
  private waiting: (() => void)[] = []
  private launchSeq = 0
  private watchdog = 0
  private trusted() {
    return this.knownTrusted || load('trust:' + normalize(this.cwd)) === '1'
  }
  setLang(x: Lang) {
    this.lang = x
    save('lang', x)
  }
  setTheme(x: string) {
    this.theme = x
    save('theme', x)
  }

  fail = (e: unknown) => {
    this.error = String((e as any)?.message || e)
  }
  async boot() {
    if (!desktop) {
      this.booting = false
      this.loading = false
      return
    }
    window.addEventListener('storage', (e) => {
      if (e.key === 'cf:theme' && e.newValue) this.theme = e.newValue
      if (e.key === 'cf:lang' && (e.newValue === 'zh' || e.newValue === 'en')) this.lang = e.newValue
    })
    const launchArgs = invoke<Launch>('launch_args')
    // On restore WebView2 can become visible after the native activation event.
    // Only acknowledge an existing notice if this same chat still has focus.
    document.addEventListener('visibilitychange', () => void active.acknowledgeIfVisible())
    window.addEventListener('focus', () => {
      void active.acknowledgeIfVisible()
      if (active.view === 'chat' && active.status === 'ready' && !active.configuring)
        void active.syncSettings(true)
    })
    await listen<{ generation: number; message: any }>('cli-event', ({ payload }) => {
      connections.get(payload.generation)?.consume(payload.message)
    })
    await listen('ccg-shown', () => active.acknowledge())
    await listen('ccg-exit', () => {
      void active.exit().catch(active.fail)
    })
    await listen<string>('notification-open', ({ payload }) => {
      const tab = [active, ...parked].find((w) => String(w.key) === payload)
      if (tab) void active.switchTo(tab)
    })
    await listen('ccg-launch', () => {
      void drain()
    })
    const launch = await launchArgs
    if (launch.mode !== 'continue' && !launch.id) this.booting = false
    await this.openLaunch(launch, true)
    this.booting = false
    ready = true
    await drain()
  }
  async openLaunch(launch: Launch, startup = false) {
    const saved = startup ? load('historyVisible') : ''
    if (launch.mode === 'new' && saved === '1' && innerWidth >= 800) this.history()
    if (launch.mode === 'new') {
      const key = normalize(launch.cwd)
      const tab = [this, ...parked].find((w) => w.view === 'chat' && normalize(w.cwd) === key)
      if (tab) {
        tab.folderTab = true
        return this.switchTo(tab)
      }
      await this.enter(launch.cwd)
      if (normalize(active.cwd) === key) active.folderTab = true
      return
    }
    this.scope = launch.mode === 'global' ? '' : launch.cwd
    if (this.view === 'history' || (launch.mode !== 'continue' && !launch.id))
      this.historyOpen =
        launch.mode !== 'continue' && !launch.id && !(launch.mode === 'global' && saved === '0')
    await this.refresh()
    if (launch.mode === 'continue' || launch.id) {
      const target = launch.id
        ? this.sessions.find((x) => x.id === launch.id || x.title === launch.id)
        : this.sessions.find((s) => !s.id.startsWith('draft:'))
      if (target) await this.enter(target.cwd || launch.cwd, target)
      else if (launch.id) {
        this.scope = ''
        const s = this.sessions.find((x) => x.id === launch.id || x.title === launch.id)
        if (s) await this.enter(s.cwd, s)
        else {
          this.historyOpen = true
          this.fail(t('未找到该会话', 'Session not found'))
        }
      } else await this.enter(launch.cwd)
    }
  }
  async refresh() {
    const seq = ++historySeq
    this.historyLoading = true
    try {
      const list = await invoke<Session[]>('list_sessions', { cwd: null })
      if (seq === historySeq) {
        savedSessions = list.map((s) =>
          s.title.includes('@') || s.title.includes('[Image #')
            ? { ...s, title: promptLabel(s.title, this.lang) }
            : s,
        )
        for (const w of [active, ...parked]) {
          const row = savedSessions.find((s) => s.id === w.id)
          if (row?.named) w.title = row.title
        }
      }
    } catch (e) {
      if (seq === historySeq) this.fail(e)
    } finally {
      if (seq === historySeq) this.historyLoading = false
    }
  }
  async pick() {
    try {
      const cwd = await open({ directory: true, multiple: false })
      if (cwd) await this.enter(cwd)
    } catch (e) {
      this.fail(e)
    }
  }
  newChat() {
    const project = this.cwd || this.scope
    return project ? this.enter(project) : this.pick()
  }
  history(scope = '') {
    if (this.view === 'native') return
    this.scope = scope
    this.historyOpen = true
    void this.refresh()
  }
  setHistoryVisible(visible: boolean) {
    save('historyVisible', visible ? '1' : '0')
    if (visible) this.history(this.view === 'history' ? this.scope : '')
    else this.historyOpen = false
  }
  private hasTasks() {
    return Object.values(this.tasks).some((task) => task.subtype !== 'task_notification')
  }
  // Lifecycle guards also cover a pending configuration change. The history
  // index must only track content, never the settings request in flight.
  private occupied() {
    return !!(
      this.configuring ||
      this.editing ||
      this.sideDraft ||
      this.draft.text ||
      this.draft.files.length ||
      this.hasActivity()
    )
  }
  private hasActivity() {
    return !!(
      this.busy ||
      this.connectingSend ||
      this.sidePending ||
      this.queue.length ||
      this.approvals.length ||
      this.hasTasks()
    )
  }
  // Park the conversation, not an idle process. Never stop a running job,
  // an outstanding approval, or a request still being delivered to the CLI.
  private releaseIdle() {
    if (this.busy || this.sidePending || this.hasTasks() || this.status === 'off') return
    clearTimeout(this.idleTimer)
    this.idleTimer = window.setTimeout(() => {
      if (
        active === this ||
        !parked.includes(this) ||
        this.busy ||
        this.stopping ||
        this.approvals.length ||
        this.sidePending ||
        this.hasTasks() ||
        this.queue.length ||
        this.configuring ||
        this.connectingSend ||
        this.waiting.length ||
        this.pending.size ||
        this.fork ||
        this.status !== 'ready'
      )
        return
      void this.disconnect()
    }, 60000)
  }
  private idleTimer = 0
  async choose(s: Session) {
    if (this.loading) return
    if (!this.isCurrent(s.id)) await this.enter(s.cwd, s)
    if (innerWidth < 800 || (active.side && innerWidth < 1160)) this.historyOpen = false
  }
  async enter(cwd: string, s?: Session) {
    if (!cwd) return this.fail(t('原工作目录不可用', 'Working directory unavailable'))
    if (this.rewindPending || this !== active || this.view === 'native' || (s && this.isCurrent(s.id)))
      return
    const seq = ++this.launchSeq
    this.loading = true
    try {
      const resume = s && parked.find((w) => w.rowId === s.id)
      const next = resume || new Workspace()
      if (!resume) {
        // Keep the current surface in place until the transcript and its renderer are ready.
        const events = s
          ? (
              await Promise.all([
                invoke<any[]>('read_session', { id: s.id }),
                import('./fold/Timeline.svelte'),
              ])
            )[0]
          : []
        if (seq !== this.launchSeq || active !== this) return
        next.booting = false
        next.cwd = cwd
        next.restorePermission()
        next.id = next.initialId = s?.id || ''
        next.updated = s?.updated ?? Date.now()
        next.title = s?.title || ''
        next.events = events
        next.checkpoints = next.checkpointList(events)
        next.view = 'chat'
        next.key = ++viewKey
      }
      const same = normalize(this.cwd) === normalize(cwd)
      if (same && this.folderTab) {
        next.folderTab = true
        this.folderTab = false
      }
      const keep =
        this.view === 'chat' &&
        (this.folderTab ||
          this.notice ||
          this.naming ||
          this.occupied() ||
          this.sideHistory.length ||
          this.fork)
      parked = parked.filter((w) => w !== next)
      if (keep) {
        this.publishDraft()
        parked = [this, ...parked]
        this.releaseIdle()
      } else void this.disconnect()
      clearTimeout(next.idleTimer)
      active = next
      // Explicit navigation acknowledges the selected tab even when WebView2
      // has not yet delivered the native focus event after tray activation.
      next.acknowledge()
      if (this.scope && normalize(this.scope) !== normalize(cwd)) this.scope = ''
      if (innerWidth < 800 || (next.side && innerWidth < 1160)) this.historyOpen = false
      if (next.status === 'off') next.prepare()
      else if (next.status === 'ready') void next.syncSettings(true)
    } catch (e) {
      this.fail(e)
    } finally {
      if (seq === this.launchSeq) this.loading = false
    }
  }
  private restorePermission() {
    this.modeOverride = launchPermission(load('lastPermission'), this.cwd)
    this.permission = this.modeOverride || 'default'
  }
  private checkpointList(previous: any[]) {
    return previous
      .filter(
        (m) =>
          m.type === 'user' &&
          m.uuid &&
          !internalPrompt(m) &&
          !m.parent_tool_use_id &&
          !/^\[Request interrupted by user(?: for tool use)?\]$/i.test(this.promptText(m).trim()) &&
          !/^<(task-notification|local-command-)/.test(this.promptText(m)) &&
          (this.promptText(m) || m.message?.content?.some?.((b: any) => b.type === 'image')),
      )
      .map((m) => ({
        id: m.uuid,
        title: commandText(this.promptText(m)).slice(0, 80) || t('图片', 'Image'),
      }))
  }
  private promptText(m: any) {
    let c = m.message?.content
    return typeof c === 'string' ? c : c?.find?.((x: any) => x.type === 'text')?.text || ''
  }
  private flush() {
    if (this.buf.length) {
      // Only live receipts can commit a checklist change or append Monitor
      // output. History loading and assistant stream frames stay silent.
      const receipt = this.sideTabs.length > 1 && this.buf.some((e) => e.type === 'user')
      const items = receipt && this.sideTabs.includes('tasks') ? this.checklist : null
      const jobs = receipt && this.sideTabs.includes('monitor') ? this.jobs : null
      this.events = this.events.concat(this.buf)
      this.buf = []
      if (items && items !== this.checklist && JSON.stringify(items) !== JSON.stringify(this.checklist))
        this.notifyTab('tasks')
      if (jobs && newMonitorOutput(jobs, this.jobs)) this.notifyTab('monitor')
    }
    clearTimeout(this.scheduled)
    this.scheduled = 0
  }
  private append(msg: any) {
    this.buf.push(msg)
    if (!this.scheduled) this.scheduled = window.setTimeout(() => this.flush(), 30)
  }
  note(text: string) {
    this.append({ type: 'ccg_notice', text })
  }
  async disconnect() {
    this.titleSeed = ''
    this.naming = false
    const generation = this.generation
    connections.delete(generation)
    this.generation = ++sequence
    this.outgoing.clear()
    this.flush()
    clearTimeout(this.idleTimer)
    clearTimeout(this.watchdog)
    const running = this.status !== 'off'
    this.status = 'off'
    this.initialSettings = false
    this.waiting = []
    this.connectingSend = false
    this.configuring = false
    this.contextBusy = false
    this.mcpBusy = false
    this.tasks = {}
    if (this.sidePending) {
      this.sideDraft ||= this.sidePending
      this.publishDraft()
      this.sidePending = ''
      this.sideId = ''
    }
    this.busy = false
    this.retryEvent = null
    this.stopping = false
    this.approvals = []
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(t('会话已断开', 'Session closed'))
    }
    this.pending.clear()
    if (running) await invoke('stop_cli', { generation }).catch(this.fail)
  }
  trust(yes: boolean) {
    this.panel = ''
    if (yes) {
      save('trust:' + normalize(this.cwd), '1')
      void this.connect()
    } else {
      this.waiting = []
      this.connectingSend = false
      requestAnimationFrame(() =>
        document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus(),
      )
    }
  }
  private prepare() {
    if (!desktop) return
    if (this.trusted()) return void this.connect()
    const key = this.key,
      generation = this.generation
    this.checkingTrust = true
    void invoke<boolean>('cli_trust', { cwd: this.cwd })
      .then((ok) => {
        if (key !== this.key || generation !== this.generation || this.view !== 'chat' || !ok) return
        this.knownTrusted = true
        if (this.panel !== 'trust') void this.connect()
      })
      .catch(() => {})
      .finally(() => {
        this.checkingTrust = false
      })
  }
  async connect(next?: () => void) {
    if (this.status === 'ready') {
      next?.()
      return
    }
    if (next) this.waiting.push(next)
    if (this.status === 'starting') return
    if (!this.trusted()) {
      this.panel = 'trust'
      return
    }
    const generation = (this.generation = ++sequence)
    connections.set(generation, this)
    this.status = 'starting'
    this.error = ''
    this.watchdog = window.setTimeout(() => {
      if (this.status === 'starting' && generation === this.generation) {
        this.fail(
          t(
            'Claude Code 启动超时，请检查登录、插件与 MCP 配置。',
            'Startup timed out. Check sign-in, plugins and MCP.',
          ),
        )
        void this.disconnect()
      }
    }, 90000)
    try {
      await invoke('start_cli', {
        cwd: this.cwd,
        generation,
        resume: this.forkSource || this.id || null,
        resumeAt: this.resumeAt || null,
        fork: this.fork,
        model: this.model || null,
        permission: this.modeOverride || null,
        effort: this.effort || null,
      })
    } catch (e) {
      if (generation === this.generation) {
        this.fail(e)
        await this.disconnect()
      }
    }
  }
  private send(message: any) {
    return invoke('send_cli', { generation: this.generation, message })
  }
  control(request: any, request_id = newId(), timeout = 30000) {
    return new Promise<any>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(request_id)
        reject(t('Claude Code 未响应此操作', 'Claude Code did not respond'))
      }, timeout)
      this.pending.set(request_id, { resolve, reject, timer })
      void this.send({ type: 'control_request', request_id, request }).catch((e) => {
        clearTimeout(timer)
        this.pending.delete(request_id)
        reject(e)
      })
    })
  }
  async syncSettings(refreshModels = false) {
    const generation = this.generation,
      seq = ++this.prefSeq
    if (refreshModels)
      void this.control({ subtype: 'list_models' })
        .then((r) => {
          if (seq === this.prefSeq && generation === this.generation && r?.models?.length)
            this.models = r.models
        })
        .catch(() => {})
    try {
      const r = await this.control({ subtype: 'get_settings' })
      if (generation !== this.generation || seq !== this.prefSeq) return
      this.actualModel = r?.applied?.model || this.actualModel
      this.actualEffort = r?.applied?.ultracode ? 'ultracode' : r?.applied?.effort || ''
      this.configuredModel = r?.configuredModel || ''
      this.savedLevels = r?.levels || {}
      if (!this.effort && this.actualModel && !this.initialLevels.has(this.actualModel))
        this.initialLevels.set(this.actualModel, this.actualEffort)
      this.bypassDisabled = r?.disableBypass === 'disable'
    } catch {
      // Older CLI versions still report the model when the first turn starts.
    } finally {
      if (generation === this.generation && seq === this.prefSeq) this.initialSettings = false
    }
  }
  async refreshContext(full = false) {
    const generation = this.generation,
      seq = ++this.contextSeq
    const version = String(this.caps.claude_code_version || '')
      .split('.')
      .map(Number)
    // Older CLIs ignore detail. Only the local summary is safe to request in the background.
    if (
      !full &&
      !(
        version[0] > 2 ||
        (version[0] === 2 && (version[1] > 1 || (version[1] === 1 && version[2] >= 352)))
      )
    )
      return
    this.contextBusy = full
    try {
      const r = await this.control(
        full ? { subtype: 'get_context_usage' } : { subtype: 'get_context_usage', detail: 'summary' },
      )
      if (generation !== this.generation || seq !== this.contextSeq) return
      if (full) this.context = r
      else this.summary = r
    } catch (e) {
      if (full && generation === this.generation && seq === this.contextSeq) this.fail(e)
    } finally {
      if (generation === this.generation && seq === this.contextSeq) this.contextBusy = false
    }
  }
  private savedLevel() {
    const model = this.actualModel.toLowerCase().replace(/\[1m\]$/, '')
    return this.savedLevels[model] || this.initialLevels.get(this.actualModel) || null
  }
  async configure(key: 'model' | 'permission' | 'effort', value: string) {
    if (this.configuring) return
    if (this.status !== 'ready') {
      void this.connect(() => void this.configure(key, value))
      return
    }
    const generation = this.generation
    this.configuring = true
    this.error = ''
    try {
      if (key === 'permission') {
        const r = await this.control({ subtype: 'set_permission_mode', mode: value })
        if (generation !== this.generation) return
        this.permission = r?.mode || value
        this.modeOverride = this.permission
        const saved = storedPermission(this.permission, this.cwd)
        if (saved && this.permission === value) save('lastPermission', saved)
      } else {
        if (key === 'model') {
          const target = value && value !== 'default' ? value : this.configuredModel || 'default'
          const r = await this.control({ subtype: 'set_model', model: target })
          if (generation !== this.generation) return
          this.model = value === 'default' ? '' : value
          this.actualModel =
            r?.model || this.models.find((m) => m.value === value)?.resolvedModel || value
          this.context = null
          this.summary = null
          if (this.effort) {
            await this.control({
              subtype: 'apply_flag_settings',
              settings: { effortLevel: this.savedLevel() },
            })
            this.effort = ''
          }
        } else {
          const level = value === 'default' || value === 'auto' ? '' : value
          await this.control({
            subtype: 'apply_flag_settings',
            settings: { effortLevel: level || this.savedLevel() },
          })
          if (generation !== this.generation) return
          this.effort = level
          this.actualEffort = level
        }
        await this.syncSettings()
        if (key === 'model' && generation === this.generation) void this.refreshContext()
      }
    } catch (e) {
      if (generation === this.generation)
        this.fail(
          key === 'permission'
            ? t(
                'Claude Code 未允许切换到此权限模式，已保留当前模式。',
                'Claude Code did not allow this permission change. Your previous mode is still active.',
              )
            : e,
        )
    } finally {
      if (generation === this.generation) this.configuring = false
    }
  }
  openWorkflow(id = '') {
    this.workflowWorker = ''
    this.workflowId =
      id || this.workflows.find((r) => r.state === 'running')?.key || this.workflows[0]?.key || ''
    this.side = 'workflows'
  }
  openAgent(id = '') {
    this.agentId = id
    this.side = 'agents'
  }
  clearQuestions() {
    this.unread.delete('question')
    this.sideHistory = []
    this.sideDraft = ''
    this.publishDraft()
    this.sideError = ''
    this.sidePending = ''
    this.sideId = ''
    this.sideRetryEvent = null
  }
  askSide(question = this.sideDraft) {
    this.side = 'question'
    const text = question.trim()
    if (!text) return
    if (this.sidePending) {
      this.sideDraft = text
      return
    }
    this.sideDraft = text
    void this.connect(() => void this.runSide(text))
  }
  private async runSide(question: string) {
    if (this.sidePending) return
    this.sideError = ''
    if (!this.caps.capabilities?.includes('side_question_message_v1')) {
      this.sideError = t(
        '此版本的 Claude Code 未提供原生侧问功能。',
        'This Claude Code version does not offer native side questions.',
      )
      return
    }
    const id = newId()
    this.sideId = id
    this.sideRetryEvent = null
    this.sidePending = question
    if (this.sideDraft.trim() === question) this.sideDraft = ''
    this.publishDraft()
    try {
      const r = await this.control(
        { subtype: 'side_question', question, history: this.sideHistory },
        id,
        300000,
      )
      if (this.sideId !== id) return
      if (typeof r?.response !== 'string' || !r.response.trim()) throw new Error()
      this.sideHistory = [...this.sideHistory, { question, response: r.response }]
    } catch {
      if (this.sideId !== id) return
      this.sideError = t(
        'Claude Code 未能回答这个侧问，请稍后重试。',
        'Claude Code could not answer this side question. Try again later.',
      )
      this.sideDraft ||= question
      this.publishDraft()
    } finally {
      if (this.sideId === id) {
        this.notifyTab('question')
        this.sideId = ''
        this.sidePending = ''
        this.sideRetryEvent = null
        if (!this.sideError) this.completeIfIdle()
        if (this !== active) this.releaseIdle()
      }
    }
  }
  async submit(queue = false) {
    const prompt = $state.snapshot(this.draft)
    if (!prompt.text.trim() && !prompt.files.length) return
    if (this.editing) {
      const edit = this.editing
      if (this.connectingSend || this.configuring || this.rewindPending) return
      if (!this.canRewind()) return
      this.connectingSend = true
      await this.connect(() => {
        if (this.editing !== edit) return
        this.connectingSend = false
        void this.sendEdited(edit.id, prompt)
      })
      return
    }
    if (prompt.files.length && /^\/btw(?:\s|$)/i.test(prompt.text.trim())) {
      this.fail(
        t(
          '侧聊目前只接受文字，请先移除附件。',
          'Side chat currently accepts text only. Remove attachments first.',
        ),
      )
      return
    }
    if (!prompt.files.length && (await this.local(prompt.text.trim()))) {
      this.draft = { text: '', files: [] }
      this.publishDraft()
      return
    }
    if (this.busy) {
      this.draft = { text: '', files: [] }
      if (queue || this.stopping || this.status !== 'ready') {
        this.publishDraft()
        this.queue = [...this.queue, prompt]
      } else await this.turn(prompt, true)
      return
    }
    if (this.connectingSend || this.configuring) return
    if (this.status !== 'ready') this.publishDraft()
    this.connectingSend = true
    await this.connect(() => {
      this.connectingSend = false
      this.draft = { text: '', files: [] }
      void this.turn(prompt)
    })
  }
  async turn(prompt: Prompt, steer = false) {
    this.publishDraft()
    this.error = ''
    this.acknowledge()
    this.busy = true
    this.context = null
    ++this.contextSeq
    this.contextBusy = false
    this.updated = Date.now()
    if (!steer) {
      this.activity = ''
      this.retryEvent = null
      this.progress.reset(this.updated)
    }
    const uuid = newId()
    const generation = this.generation
    const message = messageFor(prompt, uuid, this.id, steer)
    const initialTitle = this.title
    if (!this.title) {
      const label = promptLabel(prompt.text, this.lang).trim()
      this.title = (label || prompt.files[0]?.name || '').split(/[\r\n]/, 1)[0].slice(0, 72)
      if (!this.id && !this.fork) this.titleSeed = label.slice(0, 1000)
    }
    this.outgoing.set(uuid, prompt)
    try {
      await this.send(message)
      if (generation !== this.generation) return
      this.append({ ...message, timestamp: new Date().toISOString() })
      this.flush()
      this.checkpoints = [
        ...this.checkpoints,
        {
          id: uuid,
          title: (promptLabel(prompt.text, this.lang) || prompt.files[0]?.name || '').slice(0, 80),
        },
      ]
    } catch (e) {
      if (generation !== this.generation) return
      this.title = initialTitle
      this.fail(e)
      if (steer) {
        this.outgoing.delete(uuid)
        this.recover([prompt])
        return
      }
      this.recover()
      await this.disconnect()
    }
  }
  private recover(prompts = [...this.outgoing.values()]) {
    if (prompts.length && !this.draft.text && !this.draft.files.length) this.draft = prompts.shift()!
    if (prompts.length) this.queue = [...prompts, ...this.queue]
    this.publishDraft()
  }
  private async local(input: string) {
    if (!input.startsWith('/')) return false
    const [cmd, arg] = input.split(/\s+/)
    if (cmd.toLowerCase() === '/btw') this.askSide(input.slice(4))
    else if (cmd === '/workflows' && !arg) this.openWorkflow()
    else if (cmd === '/agents') this.openAgent()
    else if (['/status', '/cost', '/usage'].includes(cmd)) this.show('status')
    else if (cmd === '/config' || cmd === '/settings') this.show('settings')
    else if (cmd === '/context') this.show('context')
    else if (cmd === '/tasks') this.show('tasks')
    else if (cmd === '/monitor' && !arg) this.side = 'monitor'
    else if (cmd === '/mcp') this.show('mcp')
    else if (cmd === '/rewind' || cmd === '/undo') this.show('rewind')
    else if (cmd === '/help') this.show('commands')
    else if (cmd === '/clear' || cmd === '/new') {
      this.draft = { text: '', files: [] }
      await this.enter(this.cwd)
    } else if (cmd === '/resume') {
      this.history(this.cwd)
    } else if (cmd === '/fork' || cmd === '/branch') {
      if (!this.id || this.busy || this.sidePending) {
        this.fail(t('请等待一轮对话完成后再创建分支。', 'Finish a turn before branching.'))
        return true
      }
      await this.disconnect()
      this.fork = true
      this.note(t('下一条消息将开启独立分支。', 'Your next message starts a new branch.'))
    } else if (cmd === '/plan' && !arg) await this.configure('permission', 'plan')
    else if (cmd === '/model' && arg) await this.configure('model', arg)
    else if (cmd === '/effort' && arg) await this.configure('effort', arg)
    else return false
    return true
  }
  async reply(
    req: any,
    allow: boolean,
    answers?: Record<string, string>,
    reason?: string,
    remember = false,
  ) {
    try {
      await this.send(respond(req, allow, answers, reason, remember))
      this.approvals = this.approvals.filter((q) => q.request_id !== req.request_id)
    } catch (e) {
      this.fail(e)
    }
  }
  async interrupt() {
    if (this.status === 'starting' || this.stopping) {
      this.outgoing.clear()
      await this.disconnect()
      this.note(t('进程已终止。', 'Process stopped.'))
      return
    }
    if (!this.busy) return
    this.stopping = true
    this.approvals = []
    try {
      await this.control({ subtype: 'interrupt' })
    } catch (e) {
      if (this.busy) this.fail(e)
    }
  }
  consume(m: any) {
    if (m.type === 'stream_event' && !m.parent_tool_use_id) {
      if (!this.busy) {
        this.progress.reset(Date.now())
        this.busy = true
      }
    }
    if (
      this.retryEvent &&
      !m.parent_tool_use_id &&
      (m.type === 'result' ||
        (m.type === 'assistant' && !m.error) ||
        m.event?.type === 'content_block_delta' ||
        m.event?.type === 'content_block_start')
    )
      this.retryEvent = null
    if (this.busy) this.progress.consume(m, Date.now())
    if (m.type === 'ccg_warning') {
      this.note(m.error)
      return
    }
    if (m.type === 'control_response') {
      const r = m.response
      if (r?.request_id === 'ccg-init') {
        clearTimeout(this.watchdog)
        if (r.subtype !== 'success') {
          this.fail(r.error)
          void this.disconnect()
          return
        }
        this.caps = r.response || {}
        if (this.caps.current_permission_mode) this.permission = this.caps.current_permission_mode
        this.models = this.caps.models || []
        // The model catalogue default may differ from this project's applied model.
        this.initialSettings = true
        this.status = 'ready'
        this.actualModel = this.models.find((m) => m.value === 'default')?.resolvedModel || ''
        void this.syncSettings()
        void this.refreshContext()
        const waiting = this.waiting.splice(0)
        for (const run of waiting) run()
      } else {
        const p = this.pending.get(r?.request_id)
        if (p) {
          clearTimeout(p.timer)
          this.pending.delete(r.request_id)
          if (r.subtype === 'success') p.resolve(r.response)
          else p.reject(r.error || 'CLI error')
        }
      }
      return
    }
    if (m.type === 'control_request') {
      if (m.request?.subtype === 'can_use_tool') {
        this.approvals = [...this.approvals, m]
        this.report('action')
      } else {
        void this.send({
          type: 'control_response',
          response: { subtype: 'error', request_id: m.request_id, error: 'Unsupported host request' },
        }).catch(this.fail)
        this.fail(t('尚未支持此交互 · ', 'Unsupported interaction · ') + m.request?.subtype)
      }
      return
    }
    if (m.type === 'control_cancel_request') {
      this.approvals = this.approvals.filter((q) => q.request_id !== m.request_id)
      if (!this.approvals.length && this.notice !== 'done') this.acknowledge()
      return
    }
    if (['ccg_error', 'ccg_exit'].includes(m.type)) {
      if (this.status === 'off') return
      if (m.error || this.busy || this.status === 'starting')
        this.fail(m.error || t('Claude Code 已退出', 'Claude Code exited'))
      this.recover()
      void this.disconnect()
      return
    }
    if (m.type === 'system') {
      if (m.subtype === 'session_title_changed' && !m.parent_tool_use_id) {
        if ((!m.session_id || m.session_id === this.id) && typeof m.title === 'string')
          this.applyTitle(m.title)
        return
      }
      if (m.subtype === 'control_request_progress') {
        if (m.request_id === this.sideId && m.status === 'api_retry') this.sideRetryEvent = m
        return
      }
      if (m.subtype === 'compact_boundary') {
        this.context = null
        void this.refreshContext()
      }
      if (m.subtype === 'init') {
        this.meta = m
        this.actualModel = m.model || this.actualModel
        if ('effort' in m) this.actualEffort = m.effort || ''
        this.id = m.session_id || this.id
        if (!m.parent_tool_use_id) void this.nameFirstTurn()
        this.fork = false
        this.forkSource = this.resumeAt = ''
        this.permission = m.permissionMode || this.permission
        this.mcp = m.mcp_servers || []
      }
      if (m.permissionMode) this.permission = m.permissionMode
      if (m.subtype === 'status') this.activity = m.status || ''

      if (m.subtype === 'api_retry' && !m.parent_tool_use_id) this.retryEvent = m
      // Classify a Monitor/Workflow against its tool call in the same paint,
      // even when the stream buffer has not reached its 30 ms deadline yet.
      if (m.subtype === 'task_started' || m.subtype === 'background_tasks_changed') this.flush()
      const previous = this.tasks
      this.tasks = updateTasks(previous, m)
      if (this.tasks !== previous && this.sideTabs.length > 1) {
        for (const id of taskUpdates(previous, this.tasks, this.jobs)) this.notifyTab(id)
      }
      // A terminal task_updated patch can arrive before (or instead of) the receipt.
      const task = this.tasks[m.task_id]
      if (task?.subtype === 'task_notification' && task !== previous[m.task_id]) {
        const prior = previous[m.task_id]
        if (prior && prior.subtype !== 'task_notification' && task.status === 'completed')
          this.completeIfIdle()
        if (this !== active) this.releaseIdle()
      }
      if (
        !['task_started', 'task_progress', 'task_notification', 'compact_boundary'].includes(m.subtype)
      )
        return
    }
    if (m.type === 'result') {
      this.id = m.session_id || this.id
      this.usage = m
      void this.syncSettings()
      void this.refreshContext()
      this.activity = ''
      this.approvals = []
      const wasBusy = this.busy
      const stopped = this.stopping
      const answered = takeAnswered(this.outgoing, m)
      this.busy = this.outgoing.size > 0
      this.stopping = false
      if (m.is_error && !stopped) {
        this.fail(m.result || m.errors?.join('\n') || m.subtype)
        this.recover(answered)
      }
      if (stopped) this.acknowledge()
      else if (wasBusy) {
        if (m.is_error) this.report('action')
        else this.completeIfIdle()
      }
      if (stopped) this.note(t('已中断', 'Interrupted'))
      if (!m.is_error)
        this.append({
          ...m,
          ccgMoreSteers: this.outgoing.size > 0,
          timestamp: m.timestamp ?? new Date().toISOString(),
        })
      if (this.historyOpen && !this.busy) void this.refresh()
      if (this !== active) this.releaseIdle()
      this.flush()
      if (!this.busy && !stopped && !m.is_error && this.queue.length) {
        const [prompt, ...rest] = this.queue
        this.queue = rest
        void this.turn(prompt)
      }
      return
    }
    if (m.type === 'user' && m.isReplay) return
    if (m.type === 'assistant' && m.error) {
      this.fail(this.promptText(m) || m.error)
      return
    }
    if (
      ['user', 'assistant', 'stream_event', 'system', 'tool_progress', 'tool_use_summary'].includes(
        m.type,
      )
    )
      this.append(m)
  }
  private canRewind() {
    if (
      this.busy ||
      this.sidePending ||
      this.rewindPending ||
      this.hasTasks() ||
      this.fork ||
      this.queue.length
    ) {
      this.fail(t('请先结束正在运行的任务，再回退。', 'Finish running tasks before rewinding.'))
      return false
    }
    return true
  }
  beginEdit(id: string, scrollTop: number) {
    if (this.editing || this.connectingSend || !this.canRewind()) return
    const message = this.events.find((m) => m.type === 'user' && m.uuid === id)
    if (!message || !this.checkpoints.some((c) => c.id === id)) {
      this.fail(t('这条消息没有可用的检查点。', 'This message has no checkpoint.'))
      return
    }
    this.error = ''
    this.editing = { id, previous: $state.snapshot(this.draft), scrollTop }
    this.draft = editablePrompt(message, this.lang)
  }
  cancelEdit() {
    if (!this.editing || this.rewindPending) return
    this.draft = this.editing.previous
    this.publishDraft()
    this.editing = null
    this.connectingSend = false
    this.error = ''
  }
  // Until Send, the edit only changes which rows are visible. Cancel never
  // needs to undo a CLI request, file restore or a branch.
  private async sendEdited(id: string, prompt: Prompt) {
    if (this.editing?.id !== id || !this.canRewind()) return
    const prior = this.editing.previous
    this.rewindPending = true
    try {
      await this.rewindConversation(id, prompt)
      this.editing = null
      this.connectingSend = true
      await this.connect(() => {
        this.connectingSend = false
        this.draft = prior
        void this.turn(prompt)
      })
    } catch (e) {
      this.fail(e)
    } finally {
      this.rewindPending = false
    }
  }
  openRewind(id = '') {
    if (this.editing || !this.canRewind()) return
    if (id && !this.checkpoints.some((c) => c.id === id)) {
      this.fail(t('这条消息没有可用的检查点。', 'This message has no checkpoint.'))
      return
    }
    this.rewindTarget = id
    this.error = ''
    if (this.status !== 'ready' && this.checkpoints.length) {
      void this.connect(() => {
        this.panel = 'rewind'
      })
    } else this.panel = 'rewind'
  }
  async rewindConversation(id: string, replacement?: Prompt) {
    this.flush()
    const index = this.events.findIndex((m) => m.type === 'user' && m.uuid === id)
    if (index < 0) throw new Error(t('找不到对应的消息', 'Prompt not found'))
    const original = this.events[index]
    const earlier = this.checkpoints.at(-1)?.id !== id
    const previous = this.events.slice(0, index)
    const prefill = editablePrompt(original, this.lang)
    if (earlier) {
      const first = id === this.checkpoints[0]?.id
      const anchor = previous.findLast((m) => m.type === 'assistant' && !m.parent_tool_use_id && m.uuid)
      if (!first && (!anchor || !this.id || original.priority === 'next'))
        throw new Error(t('这条消息没有可恢复的分支位置。', 'No branch point for this message.'))
      await this.disconnect()
      this.fork = !first
      this.forkSource = first ? '' : this.id
      this.resumeAt = first ? '' : anchor.uuid
      this.id = ''
      this.title = first ? '' : this.title + t(' · 分支', ' · Branch')
      this.events = first ? [] : previous
    } else {
      const response = await this.control({ subtype: 'rewind_conversation', target_message_uuid: id })
      if (!response?.rewound)
        throw new Error(t('Claude Code 无法回退到此处。', 'Claude Code could not rewind to this point.'))
      // CLI prefill is text-only. The original multimodal blocks keep their positions.
      if (!prefill.files.length) prefill.text = response.prefillText ?? prefill.text
      this.events = previous
    }
    this.checkpoints = this.checkpointList(this.events)
    this.draft = replacement ?? prefill
    if (!replacement) this.publishDraft()
    this.usage = {}
    this.context = null
    this.summary = null
    this.key = ++viewKey
    this.panel = ''
    if (!replacement) {
      if (earlier) this.prepare()
      else void this.refreshContext()
    }
    requestAnimationFrame(() =>
      document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus(),
    )
  }
  show(p: Panel | 'tasks' | 'status' | 'mcp') {
    if (p === 'rewind') return this.openRewind()
    if (p === 'settings' || (p === 'status' && !this.info)) void kernel.refresh()
    if (p === 'tasks' || p === 'status') {
      this.panel = ''
      this.side = p
      return
    }
    if (p === 'mcp' || p === 'context' || p === 'commands') {
      this.panel = ''
      void this.connect(() => {
        if (p === 'mcp') {
          this.side = p
          if (this.mcpBusy) return
          this.mcpBusy = true
          const generation = this.generation
          void this.control({ subtype: 'mcp_status' })
            .then((r) => {
              if (this.generation === generation) this.mcp = r?.mcpServers || []
            })
            .catch((e) => {
              if (this.generation === generation) this.fail(e)
            })
            .finally(() => {
              if (this.generation === generation) this.mcpBusy = false
            })
          return
        }
        this.panel = p
        if (p === 'context' && !this.summary && !this.context) void this.refreshContext()
      })
    } else this.panel = p
  }
  async native() {
    this.panel = ''
    if (this.busy || this.status === 'starting' || this.fork) return
    await this.disconnect()
    this.side = ''
    this.nativeId = this.id || newId()
    this.view = 'native'
  }
  async leaveNative() {
    await invoke('native_stop')
    try {
      const events = await invoke<any[]>('read_session', { id: this.nativeId })
      if (events.length) {
        this.id = this.nativeId
        this.events = events
        this.checkpoints = this.checkpointList(events)
        this.key = ++viewKey
      }
    } catch (e) {
      if (this.id) this.fail(e)
    } finally {
      this.view = 'chat'
      this.context = null
      this.summary = null
      this.effort = ''
      this.model = ''
      this.restorePermission()
      this.prepare()
      void drain()
    }
  }
}
let active = $state.raw(new Workspace())
const tabs = $derived([active, ...parked])
const status = $derived(sessionStatus(tabs, navigation.lang))
export const ui = {
  get status() {
    return status
  },
  get tabs() {
    return tabs
  },
  get folders() {
    return tabs.filter((w) => w.folderTab).sort((a, b) => a.key - b.key)
  },
  get app() {
    return active
  },
}
let ready = false
let draining = false
let requested = false
async function drain() {
  requested = true
  if (!ready || draining || active.view === 'native' || active.panel) return
  draining = true
  try {
    while (requested) {
      requested = false
      const queue = await invoke<Launch[]>('take_launches')
      for (const launch of queue) await active.openLaunch(launch)
    }
  } catch (e) {
    active.fail(e)
  } finally {
    draining = false
  }
}
export function resumeLaunches() {
  if (requested) void drain()
}
