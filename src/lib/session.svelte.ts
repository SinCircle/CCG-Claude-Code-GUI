import { kernel } from './kernel.svelte'
import { approvalTimers } from './approvalTimers'
import { onboarding, type InstructionChat } from './onboarding.svelte'
import { sessionStatus, type SessionNotice } from './sessionStatus'
import { chatDetails, labelSession, setDetails, chatMarkdown, type FindRequest } from './chatLibrary'
import {
  addProjects,
  archivedSessions,
  isSavedSession,
  moveProject,
  readProjectOrder,
  readSystemPrompts,
  saveSystemPrompts,
  setArchived,
  setPinned,
} from './historyPreferences'
import { mentions, promptLabel } from './mentions'
import {
  draftKey,
  draftSessions,
  flushDrafts,
  lastDraft,
  loadDrafts,
  readDraft,
  rememberActive,
  sameFiles,
  storeDraft,
  type Draft,
} from './drafts'
import { forgetImageNames, imageNames, imagePaths, rememberImageNames } from './imageNames'
import { documentAction, mediaKind, type Preview } from './documentTypes'
import { DocumentTab } from './documentTab.svelte'
import type { ReviewSelection } from './fold/review'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { open, confirm } from '@tauri-apps/plugin-dialog'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { tick } from 'svelte'
import { SvelteMap, SvelteSet } from 'svelte/reactivity'
import { afterDisclosure } from './motion'
import { newMonitorOutput, taskUpdates } from './sideUnread'
import { WorkflowIndex } from './workflows'
import { Subtask } from './subtask.svelte'
import { ChecklistIndex, currentChecklist } from './checklist'
import {
  isAgent,
  isWorkflow,
  runningWorkflows,
  taskRunning,
  updateTasks,
  type AgentFile,
} from './agents'
import { restoreTaskProgress } from './taskState'
import { timedTool } from './taskTime'
import { sessionActivity } from './activity'
import { activeJobSection, JobIndex } from './jobs'
import { contextUsage } from './context'
import { isToolUse, mainTurnEvent, StreamProgress } from './streamProgress'
import { retryCause, retryReason } from './retry'
import { failureDetail, failureLabel, turnFailed } from './turnFailure'
import {
  continuationText,
  isContinuation,
  resumableAfterUpdate,
  unfinishedTurn,
} from './turnContinuation'
import { takeUpdateTasks, type UpdateTask } from './updateRecovery'
import {
  globalBypassConfirmed,
  projectEffort,
  rememberEffort,
  projectPermission,
  rememberPermission,
  readToolbar,
  type Toolbar,
} from './preferences'
import { actionKind, noticeText, type NoticeDetails } from './noticeText'
import {
  autoTitle,
  notifications,
  notifyOtherChats,
  notificationPreview,
  notificationSound,
} from './appPreferences.svelte'
import { recentProjects } from './historyRows'
import {
  editablePrompt,
  internalPrompt,
  isInterruptMarker,
  normalize,
  messageFor,
  subtaskCommand,
  subtaskNote,
  takeAnswered,
  newId,
  basename,
  respond,
  type Session,
  type Model,
  type Prompt,
  type Lang,
  type Launch,
} from './claude'

export const desktop = isTauri()

function windowFocused() {
  return invoke<boolean>('window_in_foreground').catch(() => document.hasFocus() && !document.hidden)
}
export const historyIsDrawer = (width: number) => width < 800
export const t = (zh: string, en: string) => (navigation.lang === 'zh' ? zh : en)
export function documentError(reason: unknown, dragging = false) {
  switch (reason) {
    case 'clipboard_failed':
      return t('无法写入剪贴板。', 'Unable to copy to the clipboard.')
    case 'drag_failed':
      return t('无法拖出文件或文件夹。', 'Could not drag this file or folder.')
    case 'not_found':
      if (dragging)
        return t('找不到文件或文件夹，请确认路径仍然有效。', 'File or folder not found. Check the path.')
      return t('找不到文件，请确认路径仍然有效。', 'File not found. Check the path.')
    case 'access_denied':
      if (dragging) return t('没有访问此路径的权限。', 'Access to this path was denied.')
      return t('没有读取此文件的权限。', 'Access to this file was denied.')
    case 'invalid_path':
      if (dragging) return t('仅支持本地文件或文件夹。', 'Only local files and folders are supported.')
      return t('仅支持本地文件。', 'Only local files are supported.')
    case 'cloud_only':
      return t(
        '请先将云端文件下载到本机，再重新打开。',
        'Download the file to this device first, then reopen it.',
      )
    case 'large':
      return t('文件过大，无法在此预览。', 'This file is too large to preview.')
    case 'directory':
      return t('这是一个文件夹。', 'This is a folder.')
    case 'binary':
    case 'invalid_media':
      return t('此文件格式暂不支持预览。', 'Preview is unavailable for this format.')
    default:
      return t('无法读取文件。', 'Unable to read this file.')
  }
}
const save = (key: string, value: string) => localStorage.setItem('cf:' + key, value)
const load = (key: string) => localStorage.getItem('cf:' + key) || ''
export type SideTab =
  'agents' | 'workflows' | 'tasks' | 'monitor' | 'question' | 'status' | 'mcp' | 'review' | DocumentTab
type Panel = '' | 'settings' | 'bypass' | 'commands' | 'rewind' | 'native' | 'context'
type Pending = { resolve: (value: any) => void; reject: (e: any) => void; timer: number }
type PendingSend = { kind: 'prompt' | 'continue' }
const navigation = $state({
  lang: (load('lang') as Lang) || ((navigator.language.startsWith('zh') ? 'zh' : 'en') as Lang),
  defaultProject: load('defaultProject'),
  workspace: '',
  theme: load('theme') || 'system',
  // Wait for the native foreground check before presenting startup UI.
  foreground: !desktop,
  historyOpen: false,
  historyLoading: false,
  scope: '',
})
let savedSessions = $state.raw<Session[]>([])
const librarySessions = $derived(savedSessions.map(labelSession))
let projectOrder = $state.raw(readProjectOrder(load('projectOrder')))
let projectsLoaded = false
function saveProjectOrder(next: string[]) {
  if (next === projectOrder) return
  projectOrder = next
  try {
    save('projectOrder', JSON.stringify(next))
  } catch (error) {
    console.warn('Could not save project order', error)
  }
}
let recycling = $state.raw<{ ids: Set<string>; targets: Set<Workspace>; project: string }>()
// Only the render that commits a successful removal should animate pagination
// changes. A search, a refresh or a cancelled dialog must never do so.
let retiring = $state(false)
let historySeq = 0
let noticeSequence = 0
let sequence = 0
let viewKey = 0
const connections = new Map<number, Workspace | Subtask>()
// Keep only launchable CLI values for this run of CCG. A toolbar label can
// omit a provider or be localized, and must never be passed to --model.
type ModelSelection = { model: string; effort: string }
const projectModels = new Map<string, ModelSelection>()
let parked = $state.raw<Workspace[]>([])
let restored = $state.raw<Session[]>([])
let draftsReady = $state(false)
let exiting = false
class Workspace {
  notice = $state<SessionNotice>('')
  noticeOrder = 0
  private noticeError = $state(false)
  get attentionKind() {
    // The first pending request can change while the chat is still unread.
    const request = this.approvals[0]?.request
    return actionKind(request?.tool_name, !request && this.noticeError)
  }
  folderTab = $state(false)
  get waitingForInput() {
    return !!this.approvals.length
  }
  get running() {
    return !!(this.busy || this.sidePending || this.hasTasks() || this.runningSubtasks)
  }
  get blocksRestart() {
    return this.occupied() || this.mustFinishForUpdate || this.loading
  }
  get mustFinishForUpdate() {
    // CLI jobs, side questions and manual forks have no independent resumable
    // transcript. Never turn a pending approval or an unsent steer into a send.
    return !!(
      this.runningSubtasks ||
      (this.busy && this.pendingNotes.size) ||
      this.sentNotes.size ||
      this.sidePending ||
      this.hasTasks() ||
      this.waitingForInput ||
      this.interruptRequest ||
      this.connectingSend ||
      this.queue.length ||
      this.pendingSteers.size ||
      this.queuedInputs.size ||
      (!this.busy && this.awaitingFollowUp) ||
      this.rewindPending ||
      this.view === 'native' ||
      (this.busy &&
        (this.progress.hasOpenTools ||
          !isSavedSession(this.id) ||
          !this.checkpoints.length ||
          this.fork))
    )
  }
  get updateTask(): UpdateTask | undefined {
    const checkpoint = this.checkpoints.at(-1)?.id
    if (!this.busy || this.view !== 'chat' || !checkpoint || this.mustFinishForUpdate) return
    return {
      id: this.id,
      cwd: this.cwd,
      checkpoint,
      permission: this.permission,
      model: this.model || this.confirmedModel.model,
      effort: this.selectedEffort(),
    }
  }
  private noticeVersion = 0
  // Keep Show/Dismiss ordered for a single chat even if focus changes during IPC.
  private delivery = Promise.resolve()
  private delivered = false
  private retract() {
    if (!this.delivered) return
    this.delivered = false
    const key = String(this.key)
    this.delivery = this.delivery.then(() => invoke<void>('clear_notification', { key })).catch(() => {})
  }
  private acknowledge() {
    ++this.noticeVersion
    this.notice = ''
    this.noticeError = false
    this.retract()
  }
  private report(event: Exclude<SessionNotice, ''>, details: NoticeDetails = {}) {
    if (!event || this.notice === event || exiting) return
    const version = ++this.noticeVersion
    if (this !== active) {
      this.notify(event, details)
      return
    }
    // A newer event, explicit read or new turn invalidates a pending response.
    if (!desktop) return
    void windowFocused().then((visible) => {
      if ((!visible || this !== active) && version === this.noticeVersion && !exiting)
        this.notify(event, details)
    })
  }

  private notify(event: Exclude<SessionNotice, ''>, details: NoticeDetails) {
    this.noticeOrder = ++noticeSequence
    this.notice = event
    const request = this.approvals[0]?.request
    this.noticeError =
      event === 'action' &&
      !request &&
      (details.error || this.status === 'off' || turnFailed(this.usage) || !!this.error)
    if (!desktop || !this.notifications) return
    const notice = {
      event,
      lang: this.lang,
      title: this.title,
      cwd: this.cwd,
      prompt: this.checkpoints.at(-1)?.title,
      request,
      ...details,
      error: this.noticeError,
    }
    const key = String(this.key)
    const version = this.noticeVersion
    this.delivery = this.delivery
      .then(async () => {
        // Muting foreground popups must not mute the unread mark or a
        // notification when CCG is minimized. Re-check ownership after IPC.
        if (this !== active && !notifyOtherChats.value && (await windowFocused())) return
        if (version !== this.noticeVersion || !this.notifications || exiting) return
        const payload = noticeText(notice, notificationPreview.value)
        this.delivered = true
        await invoke('notify_session', { ...payload, key, sound: notificationSound.value })
      })
      .catch((e) => console.warn('Session notification unavailable', e))
  }
  get notifications() {
    return notifications.value
  }
  setNotifications(enabled: boolean) {
    notifications.value = enabled
    if (!enabled) for (const tab of [active, ...parked]) tab.retract()
  }
  setNotifyOtherChats(enabled: boolean) {
    notifyOtherChats.value = enabled
    if (!enabled && navigation.foreground) for (const tab of parked) tab.retract()
  }
  setNotificationPreview(enabled: boolean) {
    notificationPreview.value = enabled
    if (!enabled) for (const tab of [active, ...parked]) tab.retract()
  }
  private completeIfIdle(answer: string | undefined, source?: NoticeDetails['source']) {
    if (
      !this.running &&
      !this.awaitingFollowUp &&
      !this.queue.length &&
      !this.stopping &&
      !this.waitingForInput
    )
      this.report('done', { answer, source })
  }
  async switchTo(tab: Workspace) {
    if (this.panel || this.rewindPending || this.view === 'native') return
    if (tab === this) {
      this.acknowledge()
      this.ensureConnected()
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
      if (ui.blocksRestart) {
        await win.show()
        await win.unminimize()
        await win.setFocus()
        if (
          !(await confirm(
            kernel.installing
              ? t(
                  'Claude Code 正在安装。退出会中断安装和当前任务。仍要退出吗？',
                  'Quitting will interrupt installation and active tasks. Quit CCG?',
                )
              : kernel.updating
                ? t(
                    'Claude Code 正在更新。退出将中断更新和当前任务。仍要退出吗？',
                    'Quitting will interrupt the Claude Code update and active tasks. Quit CCG?',
                  )
                : t(
                    '退出会停止当前任务并清空发送队列。输入框草稿保存在本机。仍要退出吗？',
                    'Quitting stops active tasks and clears the send queue. Drafts stay on this device. Quit CCG?',
                  ),
            { title: 'CCG' },
          ))
        )
          return
      }
      await tick()
      await flushDrafts()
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
  get defaultProject() {
    return navigation.defaultProject || navigation.workspace
  }
  get customProject() {
    return !!navigation.defaultProject
  }
  set defaultProject(path: string) {
    save('defaultProject', path)
    navigation.defaultProject = path
  }
  progress = new StreamProgress()
  view = $state<'history' | 'chat' | 'native'>('history')
  booting = $state(true)
  cwd = $state('')
  title = $state('')
  find = $state.raw<FindRequest>()
  findCount = $state(0)
  organize(s: Session, name: string, tags: string[]) {
    const original = savedSessions.find((row) => row.id === s.id)
    if (!original) return
    const title = name.trim() === original.title ? undefined : name.trim()
    setDetails(s.id, { title, tags })
    for (const w of [active, ...parked]) if (w.id === s.id) w.title = title || original.title
  }
  async exportChat(s: Session) {
    const tab = [active, ...parked].find((w) => w.rowId === s.id)
    const [{ Feed }, events] = await Promise.all([
      import('./fold/feed'),
      tab?.events.length ? tab.events : invoke<any[]>('read_session', { id: s.id }),
    ])
    const markdown = chatMarkdown(s, new Feed().display(events, !!tab?.busy), this.lang)
    await invoke('export_chat', { title: s.title, markdown })
  }
  private titleSeed = ''
  private naming = false
  id = $state('')
  private applyTitle(value: string) {
    const title = promptLabel(value)
      .trim()
      .split(/[\r\n]/, 1)[0]
      .slice(0, 140)
    if (!title || !this.id) return
    this.title = chatDetails.get(this.id)?.title || title
    const saved = savedSessions.find((s) => s.id === this.id)
    if (saved && (!saved.named || saved.title !== title)) {
      savedSessions = savedSessions.map((s) => (s === saved ? { ...s, title, named: true } : s))
    }
  }
  private async nameFirstTurn() {
    if (!this.id || !this.titleSeed || this.naming || chatDetails.get(this.id)?.title) return
    const description = this.titleSeed
    const { id, generation, title } = this
    this.titleSeed = ''
    if (!autoTitle.value) return
    this.naming = true
    const valid = () =>
      autoTitle.value &&
      !chatDetails.get(id)?.title &&
      id === this.id &&
      generation === this.generation &&
      this.title === title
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
    return librarySessions
  }
  private updated = $state(Date.now())
  get lastActivity() {
    return this.updated
  }
  // The editor stays live. Only publish its label to history when leaving the
  // workspace or committing an action, never on each composition event.
  private historyDraft = $state('')
  private draftSlot = 'draft:' + newId()
  private lastStored?: Draft
  private get draftId() {
    return this.started && this.id ? this.id : this.draftSlot
  }
  persistInput() {
    if (!draftsReady || this.view !== 'chat' || !this.cwd) return
    const { text, files, literal } = this.editing?.previous ?? this.draft
    const d: Draft = {
      cwd: this.cwd,
      id: this.draftId,
      text,
      literal: literal?.slice(),
      files: files.map((f) => ({ ...f })),
      side: this.sideDraft,
      sideLiteral: this.sideLiteral?.slice(),
    }
    const old = this.lastStored
    const key = draftKey(d.cwd, d.id)
    const hasInput = !!(d.text || d.side || d.files.length)
    const failed = () =>
      this.fail(
        t('草稿未能保存，请检查本机可用空间。', 'Could not save the draft. Check available storage.'),
      )
    try {
      if (this === active) {
        try {
          rememberActive(hasInput ? key : '')
        } catch {
          failed()
        }
      }
      if (!hasInput && !old) return
      // Clear storage immediately. publishDraft updates the row at the next
      // switch or send, so selecting and replacing all text doesn't move it.
      const previous = old ? draftKey(old.cwd, old.id) : ''
      const changed = !old || !sameFiles(d.files, old.files)
      if (old && previous === key && !changed && old.text === d.text && old.side === d.side) return
      void storeDraft(d, this.started ? this.title : '', previous, changed)?.catch(failed)
      this.lastStored = hasInput ? d : undefined
    } catch {
      failed()
    }
  }
  private async restoreInput(s: Session) {
    const draft = await readDraft(s.cwd, s.id)
    if (!draft) return
    if (!isSavedSession(s.id)) this.draftSlot = s.id
    this.draft = { text: draft.text, files: draft.files, literal: draft.literal }
    this.sideDraft = draft.side
    this.sideLiteral = draft.sideLiteral
    if (draft.side && !draft.text && !draft.files.length) this.side = 'question'
    this.publishDraft()
    const paths = [
      ...new Set(
        [
          ...mentions(draft.text, false, 0, undefined, draft.literal).parts.map((p) => p.path),
          ...draft.files.map((f) => f.path),
        ].filter((p): p is string => !!p),
      ),
    ]
    if (paths.length) {
      const missing = await invoke<string[]>('missing_draft_paths', { cwd: s.cwd, paths }).catch(
        () => paths,
      )
      if (missing.length) {
        for (const file of this.draft.files)
          if (file.path && file.data && missing.includes(file.path)) delete file.path
        this.fail(
          t('草稿中的路径已失效或无法核实，请检查后发送。', 'Check these draft paths before sending.') +
            ' ' +
            missing.map(basename).slice(0, 3).join(', '),
        )
      }
    }
  }
  private publishDraft() {
    this.historyDraft = (
      promptLabel(this.draft.text, this.draft.files).trim() ||
      this.draft.files[0]?.name ||
      this.sideDraft.trim()
    ).slice(0, 72)
  }
  get rowId() {
    return this.id || this.draftSlot
  }
  // The first init replaces a draft ID with the CLI session ID. Keep its
  // history row mounted, including any hover, focus or open context menu.
  private initialId = ''
  // Preconnecting can supply a session ID before the first prompt. Only hide
  // the project shelf after a successful send or when resuming a conversation.
  private sentPrompt = $state(false)
  get started() {
    return this.sentPrompt || !!this.initialId || this.checkpoints.length > 0
  }
  historyKey(id: string) {
    const workspace = [this, ...parked].find((w) => w.rowId === id)
    return workspace && !workspace.initialId ? 'draft:' + workspace.key : id
  }
  isCurrent(id: string) {
    return this.rowId === id
  }
  sessionState(id: string): '' | 'review' | 'running' | 'draft' | 'done' | 'check' {
    const w = [this, ...parked].find((w) => w.rowId === id)
    if (!w) return restored.some((s) => s.id === id) ? 'draft' : ''
    if (w.waitingForInput) return 'review'
    if (w.notice === 'action' || w.sessionError) return 'check'
    if (w.running) return 'running'
    if (w.notice === 'done') return 'done'
    if (w.historyDraft) return 'draft'
    return ''
  }
  private indexedSessions = $derived.by(() => {
    const local = [this, ...parked]
      .filter(
        (w) =>
          w.cwd &&
          (w.title ||
            w.historyDraft ||
            w.hasActivity() ||
            w.sideHistory.length ||
            w.sideFailed ||
            w.subtasks.size),
      )
      .map((w) => ({
        id: w.rowId,
        cwd: w.cwd,
        updated: w.updated,
        title: w.title || w.historyDraft || t('新会话', 'New chat'),
      }))
    const list = [...librarySessions]
    for (const row of restored) if (!isSavedSession(row.id)) list.push(row)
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
    return list.sort((a, b) => b.updated - a.updated)
  })
  sessions = $derived(
    this.scope
      ? this.indexedSessions.filter((s) => normalize(s.cwd) === normalize(this.scope))
      : this.indexedSessions,
  )
  // A newly opened folder has a header before its first message. Never
  // manufacture a chat for it or reintroduce a pin-only group this way.
  emptyProjects = $derived.by(() => {
    const empty = new Map<string, string>()
    for (const tab of tabs) {
      if (tab.view === 'chat' && tab.cwd) empty.set(normalize(tab.cwd), tab.cwd)
    }
    for (const s of this.indexedSessions) {
      if (!empty.size) break
      empty.delete(normalize(s.cwd))
    }
    return [...empty.values()]
  })
  get projectOrder() {
    return projectOrder
  }
  reorderProject(from: string, to: string, after: boolean) {
    saveProjectOrder(moveProject(projectOrder, from, to, after))
  }
  recentProjects = $derived(recentProjects(this.indexedSessions, this.cwd, archivedSessions))
  loading = $state(false)
  panel = $state<Panel>('')
  settingsRequest = $state.raw<{ page: 'general' | 'prompts' | 'plugins' | 'hooks' }>({
    page: 'general',
  })
  get settingsPage() {
    return this.settingsRequest.page
  }
  private sessionError = $state('')
  private fileHint = $state('')
  private fileHintTimer?: number
  private clearFileHint() {
    clearTimeout(this.fileHintTimer)
    this.fileHintTimer = undefined
    this.fileHint = ''
  }
  get error() {
    return this.sessionError || this.fileHint
  }
  set error(message: string) {
    this.sessionError = message
    this.clearFileHint()
  }
  setupHint = $state(false)
  key = $state(0)
  generation = 0
  private initialSettings = $state(false)
  private landingPath = ''
  private retriedIdleExit = false
  private retriedStartup = false
  get settingUp() {
    return this.status === 'starting' || this.initialSettings
  }
  status = $state<'off' | 'starting' | 'ready'>('off')
  busy = $state(false)
  // The CLI uses interrupt for both Stop and Insert now. Only Stop ends the task.
  private interruptRequest = $state.raw<{ insert?: string }>()
  get stopping() {
    return !!this.interruptRequest && !this.interruptRequest.insert
  }
  activity = $state('')
  private retryEvent = $state.raw<any>(null)
  retry = $derived(this.retryEvent ? retryReason(this.retryEvent, this.lang) : '')
  events = $state.raw<any[]>([])
  private mainApprovals = $state.raw<any[]>([])
  readonly subtasks = new SvelteMap<string, Subtask>()
  private pendingNotes = new SvelteMap<string, string>()
  private sentNotes = new SvelteSet<string>()
  private runningSubtasks = $derived([...this.subtasks.values()].some((task) => task.running))
  approvals = $derived([
    ...this.mainApprovals,
    ...[...this.subtasks.values()].flatMap((task) => task.approvals),
  ])
  tasks = $state.raw<Record<string, any>>({})
  // A monitor can outlive the full report. Its closing acknowledgement
  // should not replace that report, even though the turn is still open.
  private pendingWork = $derived.by(() => {
    if (this.queuedInputs.size) return 'continuation'
    if (Object.values(this.tasks).some((t) => taskRunning(t) && (isAgent(t) || isWorkflow(t))))
      return 'continuation'
    let monitoring = false
    for (const job of this.taskJobs) {
      if (job.parent) continue
      const section = activeJobSection(job)
      if (section === 'tasks' || (section === 'commands' && job.background)) return 'continuation'
      if (section === 'monitor') monitoring = true
    }
    if (monitoring) return 'monitor'
  })
  private workflowIndex = new WorkflowIndex()
  workflows = $derived(this.workflowIndex.update(this.events, this.tasks))
  private checklistIndex = new ChecklistIndex()
  private checklistItems = $derived(this.checklistIndex.update(this.events))
  checklist = $derived(
    currentChecklist(this.checklistItems, this.busy ? this.progress.snapshot().started : undefined),
  )
  private jobIndex = new JobIndex()
  jobs = $derived(this.jobIndex.update(this.events, this.tasks))
  agentCatalog = $state.raw<{ sessionId: string; files: AgentFile[] }>()
  agents = $derived.by(() => {
    const history = this.side === 'agents'
    const manual = [...this.subtasks.values()]
      .filter((task) => history || task.running)
      .map((task) => task.row)
    if (!history && !this.busy && !Object.keys(this.tasks).length) return manual
    // Both surfaces use the same incremental event index. Only the open
    // panel requests archives, but their call IDs also resolve live tasks.
    void this.jobs
    const files = this.agentCatalog?.sessionId === this.id ? this.agentCatalog.files : undefined
    return this.jobIndex.agents.rows(this.tasks, { busy: this.busy, history, files }).concat(manual)
  })
  private taskJobs = $derived(Object.keys(this.tasks).length ? this.jobs : [])
  runningCommands = $derived(this.taskJobs.filter((job) => activeJobSection(job) === 'commands'))
  foregroundCommand = $derived(
    this.runningCommands.some((command) => !command.background && !command.parent),
  )
  background = $derived.by(() =>
    sessionActivity(
      this.tasks,
      this.taskJobs,
      this.checklist,
      this.sidePending,
      this.agents,
      this.lang,
      runningWorkflows(this.tasks) ? this.workflows : [],
      !this.busy,
    ),
  )
  taskSection = $state<'tasks' | 'commands'>('tasks')
  taskRequest = $state.raw<{
    section: 'tasks' | 'commands' | 'monitor'
    id?: string
    checklistId?: string
  }>()
  openTasks(section: 'tasks' | 'commands' | 'monitor', id?: string, checklistId?: string) {
    if (section !== 'monitor') this.taskSection = section
    this.taskRequest = { section, id, checklistId }
    this.side = section === 'monitor' ? 'monitor' : 'tasks'
  }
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
  private failedPrompt = $state.raw<{ id: string; prompt: Prompt; rewound?: boolean } | null>(null)
  queue = $state.raw<Prompt[]>([])
  // Cancelled steers can be edited or discarded, never drained as a new turn.
  unsent = $state.raw<Prompt[]>([])
  usage = $state.raw<any>({})
  context = $state.raw<any>(null)
  summary = $state.raw<any>(null)
  contextBusy = $state(false)
  private readonly confirmedModel: ModelSelection = { model: '', effort: '' }
  actualModel = $state('')
  configuredModel = $state('')
  private savedLevels: Record<string, string> = {}
  private initialLevels = new Map<string, string>()
  actualEffort = $state('')
  private effortRetried = false
  modelWindow = $derived(
    contextUsage(this.events, this.usage, this.context ?? this.summary, this.actualModel),
  )
  configuring = $state(false)
  private pendingChoice?: Promise<void>
  choice = $state.raw<{ model?: string; effort?: string }>({})
  connectingSend = $state.raw<PendingSend>()
  bypassDisabled = $state(false)
  private documentSeq = 0
  private documentEpoch = 0
  sideTabs = $state<SideTab[]>([])
  review = $state.raw<ReviewSelection | null>(null)
  openReview(selection: ReviewSelection) {
    if (this.side === 'review' && this.review?.key === selection.key) return
    this.review = selection
    this.side = 'review'
  }
  readonly documents = $derived(this.sideTabs.filter((tab) => tab instanceof DocumentTab))
  get documentPath() {
    return this.side instanceof DocumentTab ? this.side.path : ''
  }
  private documentFailure(reason: unknown, message = documentError(reason)) {
    if (reason !== 'not_found') return this.fail(message)
    if (this.sessionError) return
    // Restart even for identical messages. Only the transient hint may expire.
    this.clearFileHint()
    this.fileHint = message
    this.fileHintTimer = window.setTimeout(() => this.clearFileHint(), 2000)
  }
  async openDocument(
    path: string,
    line?: number,
    viewer?: {
      image: (file: Preview, current: () => boolean) => Promise<void>
      media: (cwd: string, path: string, current: () => boolean) => Promise<void>
    },
  ) {
    const initial = documentAction(path)
    if (initial === 'directory') return this.openDirectory(path)
    const playable = viewer && mediaKind(path)
    if (initial === 'open' && !playable) return this.openExternal(path)
    const seq = ++this.documentSeq
    const epoch = this.documentEpoch
    const cwd = this.cwd
    const current = () => seq === this.documentSeq && this === active && cwd === this.cwd
    try {
      if (playable) {
        await viewer.media(cwd, path, current)
        return
      }
      const preview = await invoke<Preview>('preview_document', { path, cwd })
      if (epoch !== this.documentEpoch || this !== active || cwd !== this.cwd) return
      if (viewer && preview.kind === 'image') {
        if (current()) await viewer.image(preview, current)
        return
      }
      const action = documentAction(path, preview.kind)
      if (action !== 'preview' && !current()) return
      if (action === 'directory') return this.openDirectory(path)
      if (action === 'reveal') return this.revealDocument(path)
      if (action === 'open') return this.openExternal(path)
      // Reads can finish out of order. Keep both files in click order, but
      // never let a late response steal focus or undo a newer line jump.
      const key = normalize(preview.path)
      let tab = this.documents.find((item) => item.key === key)
      if (tab) {
        if (tab.request.seq > seq) return
        tab.request = { seq, line, initial: preview }
      } else {
        tab = new DocumentTab(seq, preview, line)
        const next = this.sideTabs.findIndex((item) => item instanceof DocumentTab && item.order > seq)
        this.sideTabs.splice(next < 0 ? this.sideTabs.length : next, 0, tab)
      }
      if (current() || !this.side) this.activateTab(tab)
    } catch (reason) {
      if (!current()) return
      if (playable && reason === 'directory') return this.openDirectory(path)
      if (playable) return this.documentFailure(reason)
      if (reason === 'read_failed' || reason === 'access_denied') return this.revealDocument(path)
      this.documentFailure(reason)
    }
  }
  private openDirectory(path: string) {
    return this.showFolder(invoke('open_directory', { path, cwd: this.cwd }))
  }
  exploreProject(cwd: string) {
    return this.showFolder(invoke('explore', { cwd }))
  }
  private async showFolder(request: Promise<void>) {
    const seq = ++this.documentSeq
    try {
      await request
    } catch (reason) {
      if (seq !== this.documentSeq || this !== active) return
      this.documentFailure(
        reason,
        reason === 'not_found'
          ? t(
              '找不到文件夹，可能尚未创建或已移动。',
              'Folder not found. It may not exist yet or may have moved.',
            )
          : t('无法打开文件夹，请确认路径仍然有效。', 'Could not open this folder. Check the path.'),
      )
    }
  }
  async transferFile(action: 'copy_file' | 'drag_file', path: string) {
    const cwd = this.cwd
    try {
      await invoke(action, { path, cwd })
      return true
    } catch (reason) {
      if (this === active && cwd === this.cwd)
        this.documentFailure(reason, documentError(reason, action === 'drag_file'))
      return false
    }
  }
  async revealDocument(path: string) {
    const seq = ++this.documentSeq
    try {
      await invoke('reveal_document', { path, cwd: this.cwd })
    } catch (reason) {
      if (seq !== this.documentSeq || this !== active) return
      this.documentFailure(
        reason,
        t('无法定位文件，请确认路径仍然有效。', 'Could not locate this file. Check the path.'),
      )
    }
  }
  async openExternal(path: string) {
    const seq = ++this.documentSeq
    try {
      await invoke('open_document', { path, cwd: this.cwd })
    } catch (reason) {
      if (seq !== this.documentSeq || this !== active) return
      if (reason === 'open_failed') return this.revealDocument(path)
      this.documentFailure(reason)
    }
  }
  sideExpanded = $state(false)
  readonly unread = new SvelteSet<SideTab>()
  private notifyTab(id: SideTab) {
    if (this.side !== id && this.sideTabs.includes(id)) this.unread.add(id)
  }
  private activeTab = $state<SideTab | ''>('')
  private collapsedTab: SideTab | '' = ''
  get side(): '' | SideTab {
    return this.activeTab
  }
  set side(value: '' | SideTab) {
    ++this.documentSeq
    ++this.documentEpoch
    this.activateTab(value)
  }
  private activateTab(value: '' | SideTab) {
    this.collapsedTab = ''
    if (value) {
      this.unread.delete(value)
      if (!this.sideTabs.includes(value)) this.sideTabs.push(value)
      if (this === active && historyIsDrawer(innerWidth)) this.historyOpen = false
    } else {
      this.sideExpanded = false
      this.unread.clear()
      this.sideTabs = []
      this.review = null
    }
    this.activeTab = value
  }
  closeTab(tab: SideTab) {
    const index = this.sideTabs.indexOf(tab)
    if (index < 0) return
    this.sideTabs.splice(index, 1)
    if (tab === 'review') this.review = null
    this.unread.delete(tab)
    if (this.side === tab) this.side = this.sideTabs[index] ?? this.sideTabs[index - 1] ?? ''
    else if (tab instanceof DocumentTab) ++this.documentEpoch
  }
  collapseSide() {
    if (!this.documents.length) {
      this.side = ''
      return
    }
    ++this.documentSeq
    ++this.documentEpoch
    this.collapsedTab = this.side
    this.activeTab = ''
    this.sideExpanded = false
  }
  toggleSide() {
    if (this.side) this.collapseSide()
    else this.side = this.collapsedTab || 'question'
  }
  workflowId = $state('')
  workflowWorker = $state('')
  agentId = $state('')
  sideHistory = $state.raw<{ question: string; response: string }[]>([])
  sideDraft = $state('')
  sideLiteral = $state.raw<number[]>()
  sidePending = $state('')
  sideStarted = $state<number>()
  sideError = $state('')
  sideFailed = $state('')
  private sideRetryEvent = $state.raw<any>(null)
  sideRetry = $derived(this.sideRetryEvent ? retryReason(this.sideRetryEvent, this.lang) : '')
  private sideId = ''
  private modeOverride = ''
  private contextSeq = 0
  private prefSeq = 0
  mcp = $state.raw<any[]>([])
  mcpBusy = $state(false)
  pluginsPending = $state(false)
  managedHooks = $state.raw<{ events?: string[]; disabled?: boolean; only?: boolean }>()
  pluginsChanged(global: boolean) {
    for (const tab of [active, ...parked]) {
      if (tab.view !== 'chat' || tab.status === 'off') continue
      if (global || normalize(tab.cwd) === normalize(this.cwd)) tab.pluginsPending = true
    }
  }
  get canReloadPlugins() {
    return (
      this.view === 'chat' && this.status === 'ready' && this.idleConnection && !this.awaitingFollowUp
    )
  }
  async reloadPlugins() {
    if (this !== active || !this.canReloadPlugins) return
    const generation = this.generation
    const r = await this.control({ subtype: 'reload_plugins' })
    if (generation !== this.generation) return
    if (!Array.isArray(r?.commands)) throw new Error('unsupported')
    this.caps = { ...this.caps, commands: r.commands, agents: r.agents ?? this.caps.agents }
    if (Array.isArray(r.mcpServers)) this.mcp = r.mcpServers
    if (r.error_count > 0) throw new Error('reload_partial')
    this.pluginsPending = false
  }
  rewindTarget = $state('')
  rewindPending = $state(false)
  checkpoints = $state.raw<{ id: string; title: string }[]>([])
  nativeId = $state('')
  fork = $state(false)
  private forkSource = ''
  get pendingBranch() {
    // A rewind has its own anchor and cannot be cancelled from the composer.
    return this.fork && !!this.id && !this.forkSource
  }
  async cancelBranch() {
    if (!this.pendingBranch || this.hasActivity() || this.configuring) return
    this.fork = false
    if (this.status !== 'off') await this.disconnect()
    if (this === active) this.ensureConnected()
  }
  private resumeAt = ''
  private outgoing = new Map<string, Prompt>()
  // Track placement from submission, even when the CLI's "queued" receipt
  // arrives after the local send promise. Only that receipt drives the pulse.
  private pendingSteers = new SvelteMap<string, ReturnType<typeof messageFor> | null>()
  private cancelledSends = new Set<string>()
  waitingSteers = $derived([...this.pendingSteers.values()].filter((event) => event !== null))
  get inputEvents() {
    return this.waitingSteers.length ? this.events.concat(this.waitingSteers) : this.events
  }
  // Claude Code can accept an input long before it starts processing it.
  // Keep this distinct from the editable, unsent queue in the composer.
  readonly queuedInputs = new SvelteSet<string>()
  // A new chat can receive its CLI session ID after the first successful send.
  private pendingImageNames = new Map<string, (string | undefined)[]>()
  promptKeys = $state.raw<string[]>([])
  private connectedPrompts = $state.raw<string[] | null>([])
  private awaitingFollowUp = $state(false)
  private interimReply = false
  setSystemPrompts(keys: string[]) {
    this.promptKeys = keys
    if (this.started && !this.fork) saveSystemPrompts(this.id, keys)
  }
  promptFileChanged(key: string, removed = false) {
    for (const tab of [this, ...parked]) {
      if (!tab.promptKeys.includes(key)) continue
      if (removed) tab.setSystemPrompts(tab.promptKeys.filter((k) => k !== key))
      else tab.connectedPrompts = null
    }
  }
  // Claude Code reads the system prompt only at initialization. Never interrupt
  // an active turn, approval, side question or background task to replace it.
  get promptPending() {
    const current = this.connectedPrompts
    return (
      this.status !== 'off' &&
      (!current ||
        current.length !== this.promptKeys.length ||
        current.some((k, i) => k !== this.promptKeys[i]))
    )
  }
  get promptDeferred() {
    return this.promptPending && (this.running || this.awaitingFollowUp)
  }
  private get idleConnection() {
    return (
      !this.hasActivity() &&
      !this.loading &&
      !this.removing &&
      !this.rewindPending &&
      !this.stopping &&
      !this.configuring &&
      !this.waiting.length
    )
  }
  get canReloadPrompts() {
    return this.promptPending && !this.panel && this.idleConnection
  }
  get canEnterNative() {
    return (
      this.view === 'chat' &&
      this.idleConnection &&
      !this.awaitingFollowUp &&
      !this.settingUp &&
      !this.editing &&
      !this.fork
    )
  }
  async reloadPrompts() {
    if (this !== active || !this.canReloadPrompts) return
    if (!this.started && !this.fork) this.id = ''
    await this.disconnect()
    if (this === active) this.ensureConnected()
  }
  private identifySession(id?: string) {
    if (!id) return
    if (id !== this.id && this.promptKeys.length) saveSystemPrompts(id, this.promptKeys)
    this.id = id
    for (const [uuid, names] of this.pendingImageNames) rememberImageNames(id, uuid, names)
    this.pendingImageNames.clear()
  }
  private pending = new Map<string, Pending>()
  private buf: any[] = []
  private scheduled = 0
  private waiting: (() => void)[] = []
  private launchSeq = 0
  private watchdog = 0
  get settingsCwd() {
    return this.view === 'chat' ? this.cwd : ''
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
    this.error =
      e === 'prompt_unavailable'
        ? t(
            '无法读取所选系统提示词。请在标题菜单中取消选择，或在设置中检查文件。',
            'Cannot load the selected system prompts. Clear the selection in the title menu or check the files in Settings.',
          )
        : String((e as any)?.message || e)
  }
  async boot(welcome?: Promise<InstructionChat | undefined>) {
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
    const recovery = takeUpdateTasks()
    const drafts = loadDrafts()
      .then(() => {
        restored = draftSessions()
        draftsReady = true
      })
      .catch(() => this.fail(t('无法读取本机草稿。', 'Local drafts are unavailable.')))
    void invoke<string>('default_workspace', { create: false })
      .then((path) => (navigation.workspace = path || ''))
      .catch(() => {})
    // WebView2 can retain DOM focus through minimize/restore. Use native
    // foreground changes, invalidating stale IPC reads when they arrive.
    let activation = 0
    const foreground = (focused: boolean) => {
      ++activation
      navigation.foreground = focused
      if (focused) active.acknowledge()
    }
    const refreshFocus = () => {
      const version = ++activation
      void invoke<boolean>('window_in_foreground')
        .then((focused) => {
          if (version === activation) foreground(focused)
        })
        .catch(() => {})
    }
    await listen<boolean>('ccg-foreground', ({ payload }) => foreground(payload))
    refreshFocus()
    document.addEventListener('visibilitychange', () => refreshFocus())
    window.addEventListener('focus', () => {
      refreshFocus()
      if (
        active.view === 'chat' &&
        active.status === 'ready' &&
        !active.configuring &&
        !active.initialSettings
      )
        void active.syncSettings(true)
      else active.ensureConnected()
    })
    await listen<{ generation: number; message: any }>('cli-event', ({ payload }) => {
      connections.get(payload.generation)?.consume(payload.message)
    })
    await listen('ccg-exit', () => {
      void active.exit().catch(active.fail)
    })
    await listen<string>('notification-open', ({ payload }) => {
      pendingNotice = payload
      resumeLaunches()
    })
    await listen('ccg-launch', () => {
      void drain()
    })
    const launch = await launchArgs
    const chat = await welcome
    await drafts
    const tasks = welcome ? [] : await recovery
    if (!chat && launch.mode !== 'continue' && !launch.id) this.booting = false
    if (!chat || launch.mode !== 'global')
      await this.openLaunch(
        launch,
        true,
        tasks.find((task) => task.id === launch.id),
      )
    if (chat) await active.enter(chat.cwd, chat)
    if (tasks.length) await active.resumeUpdatedTasks(tasks)
    this.booting = false
    ready = true
    await drain()
  }
  async openLaunch(launch: Launch, startup = false, recovery?: UpdateTask) {
    const saved = startup ? load('historyVisible') : ''
    const last =
      startup && draftsReady && !launch.id && (launch.mode === 'new' || launch.mode === 'global')
        ? lastDraft()
        : undefined
    if (last && (launch.mode === 'global' || normalize(last.cwd) === normalize(launch.cwd))) {
      await this.refresh()
      const row = this.indexedSessions.find(
        (s) => s.id === last.id && normalize(s.cwd) === normalize(last.cwd),
      )
      if (row && (await invoke<boolean>('is_project_folder', { path: row.cwd }).catch(() => false))) {
        await this.enter(row.cwd, row)
        if (active !== this) {
          active.folderTab = launch.mode === 'new'
          active.historyOpen = saved === '1' && !historyIsDrawer(innerWidth)
          return
        }
      }
    }
    if (launch.mode === 'new' && saved === '1' && !historyIsDrawer(innerWidth)) this.history()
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
    if (startup && launch.mode !== 'continue' && !launch.id) void this.connect()
    if (this.view === 'history' || (launch.mode !== 'continue' && !launch.id))
      this.historyOpen =
        launch.mode !== 'continue' && !launch.id && !(launch.mode === 'global' && saved === '0')
    await this.refresh()
    if (launch.mode === 'continue' || launch.id) {
      const target = launch.id
        ? this.sessions.find((x) => x.id === launch.id || x.title === launch.id)
        : this.sessions.find((s) => isSavedSession(s.id) && !archivedSessions.has(s.id))
      if (target) await this.enter(target.cwd || launch.cwd, target, recovery)
      else if (launch.id) {
        this.scope = ''
        const s = this.sessions.find((x) => x.id === launch.id || x.title === launch.id)
        if (s) await this.enter(s.cwd, s, recovery)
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
        savedSessions = list.map((s) => {
          const title = promptLabel(s.title)
          return title === s.title ? s : { ...s, title }
        })
        // Seed once from the complete index, independent of sidebar mode,
        // scope, search results, pagination and the three-day cutoff.
        projectsLoaded = true
        saveProjectOrder(
          addProjects(projectOrder, [
            ...active.emptyProjects,
            ...active.indexedSessions.map((s) => s.cwd),
          ]),
        )
        for (const w of [active, ...parked]) {
          const row = savedSessions.find((s) => s.id === w.id)
          if (row?.named || (row && chatDetails.get(row.id)?.title)) w.title = labelSession(row).title
        }
      }
    } catch (e) {
      if (seq === historySeq) this.fail(e)
    } finally {
      if (seq === historySeq) this.historyLoading = false
    }
  }
  async pick(title?: string) {
    try {
      const cwd = await open({ directory: true, multiple: false, title })
      if (cwd) await this.enter(cwd)
    } catch (e) {
      this.fail(e)
    }
  }
  async switchProject(cwd: string) {
    const seq = this.launchSeq
    try {
      const available = !desktop || (await invoke<boolean>('is_project_folder', { path: cwd }))
      if (seq !== this.launchSeq || this !== active) return
      return available
        ? this.enter(cwd)
        : this.pick(t('原项目目录不可用，请选择文件夹', 'Project folder unavailable. Choose a folder'))
    } catch (e) {
      if (seq === this.launchSeq && this === active) this.fail(e)
    }
  }
  async newChat() {
    if (this.customProject) return this.switchProject(this.defaultProject)
    const seq = this.launchSeq
    try {
      const folder = await invoke<string>('default_workspace', { create: true })
      if (seq !== this.launchSeq || active !== this) return
      navigation.workspace = folder
      return this.enter(folder)
    } catch {
      if (seq === this.launchSeq && active === this)
        return this.pick(
          t('无法创建默认目录，请选择文件夹', 'Cannot create the default folder. Choose a folder'),
        )
    }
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
      this.unsent.length ||
      this.hasActivity()
    )
  }
  private hasActivity() {
    return !!(this.running || this.connectingSend || this.queue.length || this.approvals.length)
  }
  // Park the conversation, not an idle process. Never stop a running job,
  // an outstanding approval, or a request still being delivered to the CLI.
  private releaseIdle() {
    if (this.running || this.status === 'off') return
    clearTimeout(this.idleTimer)
    this.idleTimer = window.setTimeout(() => {
      if (
        active === this ||
        !parked.includes(this) ||
        this.running ||
        this.stopping ||
        this.approvals.length ||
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
  get removing() {
    return recycling?.targets.has(this) ?? false
  }
  // Project rows are paged and filtered. Use the complete history index,
  // including pinned and archived chats, and match the exact project only.
  private removal(cwd: string, id?: string) {
    if (!cwd || recycling || active.loading) return
    const key = normalize(cwd)
    const ids = new Set(
      savedSessions
        .filter((s) => (id === undefined || id === s.id) && normalize(s.cwd) === key)
        .map((s) => s.id),
    )
    if (
      !ids.size ||
      [...ids].some((value) => !isSavedSession(value)) ||
      restored.some((s) => ids.has(s.id) || (!id && normalize(s.cwd) === key))
    )
      return
    const targets = new Set<Workspace>()
    for (const tab of tabs) {
      if (ids.has(tab.forkSource)) return
      if (!ids.has(tab.id) && (id !== undefined || normalize(tab.cwd) !== key)) continue
      // Also protect unsaved local work in tabs that have no transcript yet.
      if (tab.blocksRestart || tab.fork || (!ids.has(tab.id) && (tab.started || tab.sideHistory.length)))
        return
      targets.add(tab)
    }
    return { ids, targets, project: id === undefined ? key : '' }
  }
  canRemoveSession(id: string) {
    const session = savedSessions.find((s) => s.id === id)
    return !!session && !!this.removal(session.cwd, id)
  }
  canRemoveProject(cwd: string) {
    return !!this.removal(cwd)
  }
  deleteSession(session: Session) {
    return this.recycle(session.cwd, session)
  }
  deleteProject(cwd: string) {
    return this.recycle(cwd)
  }
  private async recycle(cwd: string, session?: Session) {
    const plan = this.removal(cwd, session?.id)
    if (!plan) return
    const count = plan.ids.size
    const message = session
      ? t(
          `将「${session.title}」的本地 Claude Code 会话记录移到回收站？项目文件不受影响。`,
          `Move the local Claude Code transcript for “${session.title}” to the Recycle Bin? Project files will be kept.`,
        )
      : t(
          `从 CCG 移除以下项目，并将全部 ${count} 个本地会话移到回收站？\n\n${cwd}\n\n包括置顶和已归档的会话。项目文件夹和其中的文件将保留。`,
          `Remove this project from CCG and move all ${count} local ${count === 1 ? 'chat' : 'chats'} to the Recycle Bin?\n\n${cwd}\n\nThis includes pinned and archived chats. The project folder and its files will be kept.`,
        )
    if (
      !(await confirm(message, {
        title: session
          ? t('删除会话', 'Delete chat')
          : t('删除项目及全部会话', 'Delete project and all chats'),
        kind: 'warning',
        okLabel: t('移到回收站', 'Move to Recycle Bin'),
        cancelLabel: t('取消', 'Cancel'),
      }))
    )
      return
    // A new chat or a background turn can start during the native dialog.
    const current = this.removal(cwd, session?.id)
    if (!current || current.ids.size !== count || [...plan.ids].some((id) => !current.ids.has(id)))
      return active.fail(t('会话状态已变化，未删除。', 'Chat state changed. Nothing was deleted.'))
    const { ids, targets } = current
    recycling = current
    let failure: unknown
    try {
      await Promise.all([...targets].map((tab) => tab.disconnect()))
      if (session) await invoke('recycle_session', { id: session.id, cwd })
      else await invoke('recycle_project', { ids: [...ids], cwd })
    } catch (error) {
      // Windows can abort a batch partway through. Retire only records
      // that actually disappeared and keep the remaining tabs usable.
      failure = error
      if (!session) await active.refresh()
      for (const s of savedSessions) ids.delete(s.id)
    } finally {
      recycling = undefined
    }
    if (ids.size) {
      ++historySeq
      navigation.historyLoading = false
      savedSessions = savedSessions.filter((s) => !ids.has(s.id))
      if (!session && ids.size === count)
        saveProjectOrder(projectOrder.filter((key) => key !== current.project))
      forgetImageNames(ids)
      for (const id of ids) {
        setArchived(id, false)
        setPinned(id, false)
        try {
          setDetails(id)
        } catch {
          /* The underlying chat has already been removed. */
        }
        saveSystemPrompts(id, [])
      }
      const removed = (tab: Workspace) => ids.has(tab.id) || (ids.size === count && targets.has(tab))
      for (const tab of targets) if (removed(tab)) tab.acknowledge()
      if (!session && ids.size === count && normalize(navigation.scope) === current.project)
        navigation.scope = ''
      parked = parked.filter((tab) => !removed(tab))
      // The removed tab is already disconnected. Replace it in the same
      // render as its row, without parking it or navigating away from history.
      const next = removed(active) ? new Workspace() : undefined
      if (next) {
        next.booting = false
        next.key = ++viewKey
        if (session) {
          next.initChat(cwd, active)
          next.folderTab = active.folderTab
        }
        active = next
      }
      retiring = true
      try {
        await tick()
      } finally {
        retiring = false
      }
      // Starting a CLI takes the native window thread. An explicit action
      // can still connect immediately, or navigate away before the warmup.
      if (desktop && next) {
        const generation = next.generation
        afterDisclosure(() => {
          if (active === next && generation === next.generation) next.prepare()
        })
      }
    }
    if (targets.has(active)) active.ensureConnected()
    if (failure) active.fail(failure)
  }
  async choose(s: Session) {
    if (this.loading) return
    if (!this.isCurrent(s.id)) await this.enter(s.cwd, s)
    else this.ensureConnected()
    if (historyIsDrawer(innerWidth)) this.historyOpen = false
  }
  private initChat(cwd: string, previous?: Workspace, model?: ModelSelection) {
    this.cwd = cwd
    this.view = 'chat'
    this.toolbar = previous?.toolbar
    this.restorePermission(
      previous?.status === 'ready' || previous?.confirmedModel.model
        ? previous.permission
        : previous?.modeOverride,
    )
    if (previous) {
      // An empty effort is an explicit automatic choice.
      this.model = previous.model || previous.confirmedModel.model
      this.effort = previous.effort
    } else {
      this.restoreModel(model)
      this.effort = projectEffort(cwd, load) || this.effort
    }
  }
  private async loadConversation(s?: Session, recovery?: UpdateTask) {
    const saved = s && isSavedSession(s.id) ? s : undefined
    this.id = this.initialId = saved?.id || ''
    this.promptKeys = readSystemPrompts(this.id)
    this.updated = s?.updated ?? Date.now()
    this.title = saved?.title || ''
    this.key = ++viewKey
    if (recovery && recovery.id === this.id && normalize(recovery.cwd) === normalize(this.cwd)) {
      this.restorePermission(recovery.permission)
      this.restoreModel(recovery)
    }
    if (s && draftsReady) await this.restoreInput(s)
  }
  private loadTranscript(events: any[]) {
    this.events = restoreTaskProgress(events).concat(this.events)
    this.checkpoints = this.checkpointList(this.events)
    this.restoreFailure()
  }
  private async resumeUpdatedTasks(tasks: UpdateTask[]) {
    // A fresh project launch can bypass the history index. Match real saved
    // IDs and directories only, never titles, draft slots or the newest chat.
    if (!savedSessions.length) await this.refresh()
    for (const task of tasks) {
      try {
        const row = librarySessions.find(
          (s) => s.id === task.id && normalize(s.cwd) === normalize(task.cwd),
        )
        if (!row || !(await invoke<boolean>('is_project_folder', { path: row.cwd })))
          throw new Error('Session unavailable')
        let tab = tabs.find((w) => w.id === row.id)
        if (!tab) {
          // Build a parked workspace without navigating, moving focus, or
          // clearing a draft in the chat the updater restored in front.
          tab = new Workspace()
          tab.booting = false
          tab.initChat(row.cwd)
          await tab.loadConversation(row, task)
          tab.loadTranscript(await invoke<any[]>('read_session', { id: row.id }))
          if (tabs.some((w) => w.id === row.id)) continue
        }
        if (!tab.canResumeUpdate(task)) continue
        if (!tabs.includes(tab)) parked = [...parked, tab]
        tab.resumeAfterUpdate(task)
      } catch {
        active.fail(
          t('更新后未能恢复会话', 'Could not resume chat after update') + ' · ' + basename(task.cwd),
        )
      }
    }
  }
  private canResumeUpdate(task: UpdateTask) {
    return (
      this.view === 'chat' &&
      this.id === task.id &&
      normalize(this.cwd) === normalize(task.cwd) &&
      this.checkpoints.at(-1)?.id === task.checkpoint &&
      this.idleConnection &&
      !this.fork &&
      !this.awaitingFollowUp &&
      resumableAfterUpdate(this.events, task.checkpoint)
    )
  }
  private resumeAfterUpdate(task: UpdateTask) {
    void this.connectForSend('continue', () => {
      if (this.canResumeUpdate(task)) void this.sendContinuation()
    })
  }
  async enter(cwd: string, target?: Session | { prompt: string }, recovery?: UpdateTask) {
    const s = target && 'id' in target ? target : undefined
    const prompt = target && 'prompt' in target ? target.prompt : ''
    if (
      recycling &&
      (this.removing || (s && recycling.ids.has(s.id)) || recycling.project === normalize(cwd))
    )
      return
    if (!cwd) return this.fail(t('原工作目录不可用', 'Working directory unavailable'))
    if (this.rewindPending || this !== active || this.view === 'native' || (s && this.isCurrent(s.id)))
      return
    const seq = ++this.launchSeq
    this.loading = true
    let opening: Workspace | undefined
    try {
      const project = normalize(cwd)
      const same = normalize(this.cwd) === project
      const previous = same && !target && this.view === 'chat' ? this : undefined
      if (previous?.pendingChoice) {
        await previous.pendingChoice
        if (seq !== this.launchSeq || active !== this) return
      }
      const resume = s && parked.find((w) => w.rowId === s.id)
      const next = resume || new Workspace()
      if (!resume) {
        opening = next
        next.booting = false
        next.initChat(cwd, previous, same ? undefined : projectModels.get(project))
        await next.loadConversation(s, recovery)
        // Overlap the CLI handshake with history I/O and loading the renderer.
        // The old workspace stays visible until the transcript is ready.
        if (seq !== this.launchSeq || active !== this) return
        if (prompt) next.draft.text = prompt
        else next.prepare()
        if (s && next.initialId) {
          const [events] = await Promise.all([
            invoke<any[]>('read_session', { id: s.id }),
            import('./fold/Timeline.svelte'),
          ])
          if (seq !== this.launchSeq || active !== this) return
          next.loadTranscript(events)
        }
      }
      // Store the leaving workspace's own record. A pending choice can still
      // finish in the background without writing to the new project's record.
      if (!same && this.view === 'chat' && this.confirmedModel.model)
        projectModels.set(normalize(this.cwd), this.confirmedModel)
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
          this.subtasks.size ||
          this.sideHistory.length ||
          this.sideFailed ||
          this.fork)
      parked = parked.filter((w) => w !== next)
      if (keep) {
        this.publishDraft()
        parked = [this, ...parked]
        this.releaseIdle()
      } else void this.disconnect()
      clearTimeout(next.idleTimer)
      ++this.documentSeq
      ++this.documentEpoch
      this.clearFileHint()
      for (const tab of this.documents) tab.takePreview()
      if (this.panel === 'settings') this.panel = ''
      active = next
      if (projectsLoaded) saveProjectOrder(addProjects(projectOrder, [cwd]))
      if (s && restored.length) restored = restored.filter((row) => row.id !== s.id)
      opening = undefined
      // Explicit navigation acknowledges the selected tab even when WebView2
      // has not yet delivered the native focus event after tray activation.
      next.acknowledge()
      if (this.scope && normalize(this.scope) !== normalize(cwd)) this.scope = ''
      if (historyIsDrawer(innerWidth)) this.historyOpen = false
      // Only an explicit instruction request should send on entry.
      if (prompt) void next.submit()
      else if (resume && next.status === 'off') {
        next.restorePermission()
        next.restoreModel(next.confirmedModel)
        next.prepare()
      } else if (resume && next.status === 'ready' && !next.initialSettings && !next.configuring)
        void next.syncSettings(true)
    } catch (e) {
      if (seq === this.launchSeq && active === this) this.fail(e)
    } finally {
      if (opening) void opening.disconnect()
      if (seq === this.launchSeq) this.loading = false
    }
  }
  toolbar = $state.raw<Toolbar>()
  private supportsEffort(level: string) {
    const option =
      this.models.find((m) => m.value === (this.model || this.actualModel)) ||
      this.models.find((m) => m.resolvedModel === this.actualModel)
    return option?.supportsEffort !== false && (option?.supportedEffortLevels?.includes(level) ?? true)
  }
  private selectedEffort() {
    // Ultracode is a separate CLI setting, not an --effort value.
    return (
      this.effort ||
      (this.actualEffort !== 'ultracode' && this.supportsEffort(this.actualEffort)
        ? this.actualEffort
        : '')
    )
  }
  private recordModel() {
    if (this.view !== 'chat' || !this.actualModel) return
    this.confirmedModel.model = this.model || this.actualModel
    this.confirmedModel.effort = this.selectedEffort()
  }
  private restoreModel(selection?: ModelSelection) {
    if (!selection?.model) return
    this.model = selection.model
    this.effort = selection.effort
  }
  private restorePermission(current?: string) {
    this.modeOverride = projectPermission(this.cwd, load, current)
    this.permission = this.modeOverride || 'default'
    this.toolbar ??= readToolbar(this.cwd, load)
  }
  get globalBypassConfirmed() {
    return globalBypassConfirmed(load)
  }
  get permissionLabel() {
    if (this.status === 'ready') return this.permission
    return this.modeOverride || this.toolbar?.permission || ''
  }
  rememberToolbar(model: string, effort: string) {
    if (!this.cwd || this !== active || this.status !== 'ready' || this.settingUp || !this.actualModel)
      return
    const snapshot = { model, effort, permission: this.permission }
    if (
      this.toolbar?.model === model &&
      this.toolbar.effort === effort &&
      this.toolbar.permission === this.permission
    )
      return
    this.toolbar = snapshot
    try {
      save('toolbar:' + normalize(this.cwd), JSON.stringify(snapshot))
    } catch {
      /* A display cache is optional. */
    }
  }
  private checkpointList(previous: any[]) {
    return previous
      .filter(
        (m) =>
          m.type === 'user' &&
          m.uuid &&
          !internalPrompt(m) &&
          !m.parent_tool_use_id &&
          !isInterruptMarker(this.promptText(m)) &&
          !/^<(task-notification|local-command-)/.test(this.promptText(m)) &&
          (this.promptText(m) || m.message?.content?.some?.((b: any) => b.type === 'image')),
      )
      .map((m) => {
        const prompt = editablePrompt(m, this.lang)
        return {
          id: m.uuid,
          title: promptLabel(prompt.text, prompt.files).slice(0, 80) || t('图片', 'Image'),
        }
      })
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
  private startSteer(id: string) {
    this.queuedInputs.delete(id)
    const event = this.pendingSteers.get(id)
    if (!this.pendingSteers.delete(id)) return false
    // A preceding reply was provisional while this input was waiting.
    // A merged result can take the input without a fresh message_start.
    this.interimReply = false
    if (event) this.append(event)
    return !!event
  }
  private finishSteers() {
    for (const id of this.pendingSteers.keys()) this.startSteer(id)
  }
  private cancelSteer(id: string) {
    // The CLI also emits "cancelled" for the interrupted, already-started turn.
    // Only inputs still waiting for their first start belong on the unsent shelf.
    if (!this.pendingSteers.has(id)) return
    if (!this.pendingSteers.get(id)) this.cancelledSends.add(id)
    this.pendingSteers.delete(id)
    this.queuedInputs.delete(id)
    this.pendingImageNames.delete(id)
    this.checkpoints = this.checkpoints.filter((entry) => entry.id !== id)
    const prompt = this.outgoing.get(id)
    this.outgoing.delete(id)
    if (prompt) this.unsent = [...this.unsent, prompt]
  }
  note(text: string) {
    this.append({ type: 'ccg_notice', text })
  }
  private interrupted(text = t('已中断', 'Interrupted')) {
    this.append({ type: 'ccg_notice', text, ccgInterrupted: true, timestamp: new Date().toISOString() })
  }
  async disconnect(sideError = '') {
    this.titleSeed = ''
    this.naming = false
    const generation = this.generation
    connections.delete(generation)
    this.generation = ++sequence
    this.outgoing.clear()
    this.sentNotes.clear()
    this.finishSteers()
    this.queuedInputs.clear()
    this.pendingImageNames.clear()
    this.flush()
    clearTimeout(this.idleTimer)
    clearTimeout(this.watchdog)
    const running = this.status !== 'off'
    this.status = 'off'
    this.landingPath = ''
    this.retriedStartup = false
    this.initialSettings = false
    this.waiting = []
    this.connectingSend = undefined
    this.configuring = false
    this.pendingChoice = undefined
    this.choice = {}
    this.effortRetried = false
    this.contextBusy = false
    this.mcpBusy = false
    this.pluginsPending = false
    this.tasks = {}
    this.managedHooks = undefined
    this.awaitingFollowUp = false
    this.interimReply = false
    if (this.sidePending) {
      this.sideFailed = this.sidePending
      this.sideError = sideError || t('侧聊连接已断开。', 'Side chat disconnected.')
      this.sideRetryEvent = null
      this.sidePending = ''
      this.sideId = ''
      this.notifyTab('question')
    }
    this.busy = false
    this.retryEvent = null
    this.interruptRequest = undefined
    this.mainApprovals = []
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(t('会话已断开', 'Session closed'))
    }
    this.pending.clear()
    if (running) await invoke('stop_cli', { generation }).catch(this.fail)
  }
  private prepare() {
    if (desktop) void this.connect()
  }
  private ensureConnected() {
    if (
      this.view === 'chat' &&
      this.status === 'off' &&
      !this.panel &&
      !this.fork &&
      !this.rewindPending &&
      !exiting
    )
      this.prepare()
  }
  private recordLandingVersion() {
    const version = this.caps.claude_code_version
    if (this.landingPath && typeof version === 'string' && version && !kernel.updating)
      kernel.recordLanding(this.landingPath, version)
  }
  async manageCli(action: 'open' | 'check' | 'install' | 'update') {
    const reconnect = kernel.missing || this.setupHint
    if (action === 'open' || action === 'check')
      await kernel.refresh(action === 'check' ? 'force' : 'cached')
    else await kernel.update(action === 'install')
    if (!reconnect || !kernel.info || kernel.missing || exiting) return
    // The settings panel may have closed or the current workspace changed.
    for (const tab of [active, ...parked]) tab.setupHint = false
    if (
      active.status === 'off' &&
      (active.view === 'history' || (active.view === 'chat' && !active.fork && !active.rewindPending))
    )
      active.prepare()
  }
  async connect(next?: () => void) {
    if (this.view === 'native' || this.removing || exiting) return
    if (this.status === 'ready') {
      next?.()
      return
    }
    if (!desktop) return
    if (next) this.waiting.push(next)
    if (this.status === 'starting') return
    const landing = this.view === 'history'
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
      if (landing) {
        const path = await invoke<string>('start_landing_cli', { generation })
        if (generation === this.generation) {
          this.landingPath = path
          this.recordLandingVersion()
        }
        return
      }
      this.connectedPrompts = this.promptKeys
      await invoke('start_cli', {
        promptKeys: this.promptKeys,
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
        if (e === 'missing') {
          kernel.markMissing()
          this.setupHint = true
        } else this.fail(e)
        await this.disconnect()
      }
    }
  }
  private connectForSend(kind: PendingSend['kind'], send: () => void) {
    const pending = { kind }
    this.connectingSend = pending
    return this.connect(() => {
      // A cancelled edit can be replaced while the same CLI is starting.
      if (this.connectingSend !== pending) return
      this.connectingSend = undefined
      send()
    })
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
      this.managedHooks = r?.managedHooks ?? undefined
      this.actualModel = r?.applied?.model || this.actualModel
      this.actualEffort = r?.applied?.ultracode ? 'ultracode' : r?.applied?.effort || ''
      if (r?.applied?.model) this.recordModel()
      if (this.actualEffort === this.effort) this.effortRetried = false
      this.configuredModel = r?.configuredModel || ''
      this.savedLevels = r?.levels || {}
      if (
        !this.effort &&
        this.actualModel &&
        this.actualEffort !== 'ultracode' &&
        !this.initialLevels.has(this.actualModel)
      )
        this.initialLevels.set(this.actualModel, this.actualEffort)
      this.bypassDisabled = r?.disableBypass === 'disable'
      if (!this.configuring && this.needsEffortSync()) await this.applyChoices()
    } catch {
      // Older CLI versions still report the model when the first turn starts.
    } finally {
      if (generation === this.generation && seq === this.prefSeq) this.initialSettings = false
    }
  }
  private cliAtLeast(patch: number) {
    const version = String(this.caps.claude_code_version || '')
      .split('.')
      .map(Number)
    return (
      version[0] > 2 ||
      (version[0] === 2 && (version[1] > 1 || (version[1] === 1 && version[2] >= patch)))
    )
  }
  async refreshContext(full = false) {
    const generation = this.generation,
      seq = ++this.contextSeq
    // Older CLIs ignore detail. Only the local summary is safe to request in the background.
    if (!full && !this.cliAtLeast(352)) return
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
  private setEffort(level: string) {
    return this.control({
      subtype: 'apply_flag_settings',
      settings: { effortLevel: level || this.savedLevel() },
    })
  }
  private needsEffortSync() {
    // Reassert once per mismatch. A policy or model cap can keep the applied
    // level below the selection even after a successful settings write.
    return (
      this.status === 'ready' &&
      !this.effortRetried &&
      !!this.effort &&
      !!this.actualEffort &&
      this.actualEffort !== 'ultracode' &&
      this.actualEffort !== this.effort &&
      this.supportsEffort(this.effort)
    )
  }
  async configure(key: 'model' | 'permission' | 'effort', value: string) {
    if (this.status !== 'ready') {
      void this.connect(() => void this.configure(key, value))
      return
    }
    // Coalesce rapid changes independently, even while the CLI is replying.
    if (key !== 'permission') this.choice = { ...this.choice, [key]: value }
    if (this.configuring) return
    await this.applyChoices(key === 'permission' ? value : undefined)
  }
  private applyChoices(permission?: string) {
    // A new chat waits for the whole batch, including manual choices queued
    // during an automatic effort correction.
    this.pendingChoice = this.commitChoices(permission)
    return this.pendingChoice
  }
  private async commitChoices(permission?: string) {
    const generation = this.generation
    this.configuring = true
    if (permission || this.choice.model !== undefined || this.choice.effort !== undefined)
      this.error = ''
    try {
      if (permission) {
        const r = await this.control({ subtype: 'set_permission_mode', mode: permission })
        if (generation !== this.generation) return
        this.permission = r?.mode || permission
        this.modeOverride = this.permission
        if (this.permission === permission) rememberPermission(permission, this.cwd, save)
      }
      let changedModel = false
      while (
        this.choice.model !== undefined ||
        this.choice.effort !== undefined ||
        this.needsEffortSync()
      ) {
        const { model, effort } = this.choice
        if (model !== undefined) {
          const previous = this.selectedEffort()
          const target = model && model !== 'default' ? model : this.configuredModel || 'default'
          const r = await this.control({ subtype: 'set_model', model: target })
          if (generation !== this.generation) return
          this.model = model === 'default' ? '' : model
          this.actualModel =
            r?.model || this.models.find((m) => m.value === model)?.resolvedModel || model
          this.effort = previous
          this.actualEffort = ''
          this.effortRetried = false
          this.recordModel()
          changedModel = true
          this.context = null
          this.summary = null
        } else if (effort !== undefined) {
          const level = effort === 'default' || effort === 'auto' ? '' : effort
          await this.setEffort(level)
          if (generation !== this.generation) return
          this.effortRetried = true
          this.effort = level
          this.actualEffort = level
          this.recordModel()
          rememberEffort(this.cwd, level, save)
        } else {
          // A failed automatic correction must not discard a new manual
          // selection that arrived while waiting for the CLI.
          this.effortRetried = true
          try {
            await this.setEffort(this.effort)
          } catch (e) {
            if (generation !== this.generation) return
            if (this.choice.model === undefined && this.choice.effort === undefined) this.fail(e)
            continue
          }
          if (generation !== this.generation) return
        }
        await this.syncSettings()
        if (generation !== this.generation) return
        if (model !== undefined && this.choice.model === model)
          this.choice = { effort: this.choice.effort }
        else if (model === undefined && this.choice.effort === effort)
          this.choice = this.choice.model === undefined ? {} : { model: this.choice.model }
      }
      if (changedModel) void this.refreshContext()
    } catch (e) {
      if (generation === this.generation) {
        this.choice = {}
        this.fail(
          permission
            ? t(
                'Claude Code 未允许切换到此权限模式，已保留当前模式。',
                'Claude Code did not allow this permission change. Your previous mode is still active.',
              )
            : e,
        )
      }
    } finally {
      if (generation === this.generation) {
        this.configuring = false
        this.pendingChoice = undefined
      }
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
  // A non-query append is stored by Claude Code as a non-user source. Drain
  // only between turns so a stop cannot discard a finished agent's report.
  private writeSubtaskNotes() {
    if (!this.pendingNotes.size || this.busy || this.stopping || this.status !== 'ready' || this.fork)
      return
    // Older builds may ignore shouldQuery. Never risk starting an unsolicited turn.
    if (!this.cliAtLeast(358)) return
    for (const [id, text] of this.pendingNotes) {
      this.pendingNotes.delete(id)
      this.sentNotes.add(id)
      void this.send({
        ...messageFor({ text, files: [] }, id, this.id),
        isSynthetic: true,
        shouldQuery: false,
      }).catch((error) => {
        if (this.sentNotes.delete(id)) this.fail(error)
      })
    }
  }
  private startSubtask(prompt: Prompt) {
    if (!prompt.text) {
      this.fail(t('请在 /subtask 后输入任务。', 'Enter a task after /subtask.'))
      return
    }
    if ((this.started && !this.id) || this.fork || this.loading) {
      this.fail(
        t(
          '请等当前会话就绪，再启动子代理。',
          'Wait for this chat to be ready before starting a subagent.',
        ),
      )
      return
    }
    const task = new Subtask(
      ++sequence,
      prompt,
      this.lang,
      () => this.report('action'),
      () => {
        connections.delete(task.generation)
        this.notifyTab('agents')
        this.append({
          type: 'ccg_subtask',
          id: task.id,
          text: task.row.title,
          status: task.row.status,
          output: task.row.output,
        })
        this.flush()
        if (task.row.status === 'completed' && typeof task.row.output === 'string' && task.row.output) {
          this.pendingNotes.set(task.id, subtaskNote(task.row.title || '', task.row.output))
          this.writeSubtaskNotes()
        }
        if (task.row.error) this.report('action', { error: true })
        else if (task.row.status === 'completed')
          this.completeIfIdle(String(task.row.output || ''), 'subtask')
        if (this !== active) this.releaseIdle()
      },
    )
    this.error = ''
    this.subtasks.set(task.id, task)
    connections.set(task.generation, task)
    task.start({
      cwd: this.cwd,
      resume: this.started ? this.id : null,
      model: this.model || null,
      permission: this.permission,
      effort: this.selectedEffort() || null,
      promptKeys: this.status === 'ready' ? (this.connectedPrompts ?? this.promptKeys) : this.promptKeys,
    })
    this.draft = { text: '', files: [] }
    this.publishDraft()
  }
  clearQuestions() {
    this.unread.delete('question')
    this.sideHistory = []
    this.sideDraft = ''
    this.sideLiteral = undefined
    this.publishDraft()
    this.sideError = ''
    this.sideFailed = ''
    this.sidePending = ''
    this.sideId = ''
    this.sideRetryEvent = null
  }
  askSide(question = this.sideDraft) {
    this.side = 'question'
    const text = question.trim()
    if (!text) return
    this.sideLiteral =
      question === this.sideDraft
        ? this.sideLiteral?.map((at) => at - question.indexOf(text))
        : undefined
    if (this.sidePending) {
      this.sideDraft = text
      return
    }
    this.sideDraft = text
    if (this.canReloadPrompts) void this.reloadPrompts()
    void this.connect(() => void this.runSide(text))
  }
  retrySide() {
    const question = this.sideFailed
    if (!question || this.sidePending || this.status === 'starting') return
    void this.connect(() => {
      if (this.sideFailed === question) void this.runSide(question, true)
    })
  }
  private async runSide(question: string, retry = false) {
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
    this.sideFailed = ''
    this.sideId = id
    this.sideRetryEvent = null
    this.sideStarted = Date.now()
    this.sidePending = question
    if (!retry && this.sideDraft.trim() === question) {
      this.sideDraft = ''
      this.sideLiteral = undefined
    }
    this.publishDraft()
    try {
      const r = await this.control(
        { subtype: 'side_question', question, history: this.sideHistory },
        id,
        300000,
      )
      if (this.sideId !== id) return
      if (typeof r?.response !== 'string' || !r.response.trim()) throw r?.error || new Error()
      // The CLI can return a successful control receipt for a synthetic
      // "(API error: ...)" reply. Only actual answers belong in side history.
      if (r.synthetic) throw new Error(r.response.trim().replace(/^\(([\s\S]*)\)$/, '$1'))
      this.sideHistory = [...this.sideHistory, { question, response: r.response }]
    } catch (error) {
      if (this.sideId !== id) return
      this.sideFailed = question
      this.sideError =
        failureDetail({ error }) ||
        (this.sideRetryEvent && retryCause(this.sideRetryEvent, this.lang)) ||
        t('Claude Code 未能回答这个侧问。', 'Claude Code could not answer this side question.')
    } finally {
      if (this.sideId === id) {
        this.notifyTab('question')
        this.sideId = ''
        this.sidePending = ''
        this.sideRetryEvent = null
        if (!this.sideError) this.completeIfIdle(this.sideHistory.at(-1)?.response, 'side')
        if (this !== active) this.releaseIdle()
      }
    }
  }
  async submit(queue = false) {
    if (this.removing || this.rewindPending) return
    const prompt = $state.snapshot(this.draft)
    if (!prompt.text.trim() && !prompt.files.length) return
    if (this.canReloadPrompts) void this.reloadPrompts()
    if (this.editing) {
      const edit = this.editing
      if (this.connectingSend || this.configuring) return
      if (!this.canRewind()) return
      await this.connectForSend('prompt', () => {
        if (this.editing !== edit) return
        void this.sendEdited(edit.id, prompt)
      })
      return
    }
    const subtask = subtaskCommand.exec(prompt.text.trim())
    if (subtask) {
      const text = prompt.text.trim().slice(subtask[0].length)
      const start = prompt.text.length - prompt.text.trimStart().length + subtask[0].length
      this.startSubtask({ text, files: prompt.files, literal: prompt.literal?.map((at) => at - start) })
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
      if ((this.draft.text && this.draft.text !== prompt.text) || this.draft.files.length) return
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
    await this.connectForSend('prompt', () => {
      this.draft = { text: '', files: [] }
      void this.turn(prompt)
    })
  }
  // A failed turn is already in the transcript. It must never be inserted
  // into the user's next draft or the automatically drained send queue.
  private restoreFailure() {
    this.failedPrompt = null
    const id = this.checkpoints.at(-1)?.id
    if (!id) return
    const last = this.events.findLast(
      (m) => mainTurnEvent(m) && ['assistant', 'user', 'result'].includes(m.type),
    )
    if (!turnFailed(last)) return
    // A failed continuation must never rewind and repeat the original request.
    const original = this.events.findLast(
      (m) => mainTurnEvent(m) && (m.uuid === id || isContinuation(m)),
    )
    if (original?.uuid === id) this.failedPrompt = { id, prompt: editablePrompt(original, this.lang) }
  }
  get hasFailedPrompt() {
    return !!this.failedPrompt && this.failedPrompt.id === this.checkpoints.at(-1)?.id
  }
  get canRetry() {
    return (
      this.hasFailedPrompt &&
      !this.busy &&
      !this.stopping &&
      !this.connectingSend &&
      !this.rewindPending &&
      !this.configuring &&
      !this.editing &&
      !this.removing &&
      !this.sidePending &&
      !this.fork &&
      !this.runningSubtasks &&
      !this.hasTasks() &&
      this.view === 'chat'
    )
  }
  async retryFailed() {
    const failed = this.failedPrompt
    if (!failed || !this.canRetry) return
    if (this.status !== 'ready') {
      await this.connectForSend('prompt', () => {
        if (failed === this.failedPrompt) void this.retryFailed()
      })
      return
    }
    const generation = this.generation
    this.rewindPending = true
    try {
      // The CLI keeps the failed input in context. Rewind the conversation
      // only, and leave the original bubble in place until delivery succeeds.
      if (!failed.rewound) await this.rewindLatest(failed.id)
      if (generation !== this.generation || this.failedPrompt !== failed) return
      failed.rewound = true
      await this.turn(failed.prompt, false, failed.id)
    } catch (e) {
      if (generation === this.generation)
        this.fail(failureDetail({ error: e }) || failureLabel('', this.lang))
    } finally {
      this.rewindPending = false
    }
  }
  get canContinue() {
    return (
      this.view === 'chat' &&
      !!this.id &&
      !!this.checkpoints.length &&
      this.idleConnection &&
      !this.awaitingFollowUp &&
      !this.hasFailedPrompt &&
      !this.panel &&
      !this.editing &&
      !this.fork &&
      !this.draft.text.trim() &&
      !this.draft.files.length &&
      unfinishedTurn(this.events)
    )
  }
  async continueTurn() {
    if (this !== active || !this.canContinue) return
    if (this.canReloadPrompts) void this.reloadPrompts()
    if (this.status !== 'ready') {
      const id = this.id
      await this.connectForSend('continue', () => {
        if (this.id === id) void this.continueTurn()
      })
      return
    }
    await this.sendContinuation()
  }
  private async sendContinuation() {
    const generation = this.generation
    this.beginTurn(false)
    try {
      // Use the current CLI conversation. This is never a draft, an editable
      // checkpoint or an outgoing user prompt eligible for recovery on exit.
      await this.send({
        ...messageFor({ text: continuationText, files: [] }, newId(), this.id),
        isSynthetic: true,
        shouldQuery: true,
      })
      if (generation === this.generation) setArchived(this.id, false)
    } catch (e) {
      if (generation !== this.generation) return
      this.fail(e)
      await this.disconnect()
    }
  }
  private beginTurn(steer: boolean) {
    this.retriedIdleExit = false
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
  }
  async turn(prompt: Prompt, steer = false, replaceId?: string) {
    this.beginTurn(steer)
    const uuid = newId()
    const generation = this.generation
    const message = messageFor(prompt, uuid, this.id, steer)
    const initialTitle = this.title
    const label = promptLabel(prompt.text, prompt.files).trim()
    if (!this.title) {
      this.title = (label || prompt.files[0]?.name || '').split(/[\r\n]/, 1)[0].slice(0, 72)
      // The separate CLI title request must not disclose local image names.
      if (autoTitle.value && !this.id && !this.fork)
        this.titleSeed = promptLabel(prompt.text).trim().slice(0, 1000)
    }
    this.outgoing.set(uuid, prompt)
    if (steer) this.pendingSteers.set(uuid, null)
    try {
      await this.send(message)
      if (generation !== this.generation || this.cancelledSends.has(uuid)) return
      if (replaceId) {
        const index = this.events.findLastIndex((m) => m.type === 'user' && m.uuid === replaceId)
        if (index >= 0) {
          this.closeTab('review')
          this.events = this.events.slice(0, index)
        }
        this.checkpoints = this.checkpoints.slice(0, -1)
      }
      this.failedPrompt = null
      this.sentPrompt = true
      setArchived(this.id, false)
      const names = imageNames(prompt.files)
      const ccgImageNames = names.some(Boolean) ? names : undefined
      const event = { ...message, ccgImageNames, timestamp: new Date().toISOString() }
      if (ccgImageNames) {
        imagePaths.set(
          event,
          prompt.files.filter((file) => file.data).map((file) => file.path),
        )
        if (this.id && !this.fork) rememberImageNames(this.id, uuid, ccgImageNames)
        else this.pendingImageNames.set(uuid, ccgImageNames)
      }
      // Don't split an active tool group until the CLI consumes this prompt.
      // A start frame can arrive before send() resolves.
      if (this.pendingSteers.has(uuid)) this.pendingSteers.set(uuid, event)
      else this.append(event)
      this.flush()
      this.checkpoints = [
        ...this.checkpoints,
        {
          id: uuid,
          title: (label || prompt.files[0]?.name || '').slice(0, 80),
        },
      ]
    } catch (e) {
      if (generation !== this.generation || this.cancelledSends.has(uuid)) return
      this.title = initialTitle
      this.fail(e)
      if (steer) {
        this.outgoing.delete(uuid)
        this.pendingSteers.delete(uuid)
        this.queuedInputs.delete(uuid)
        this.recover([prompt])
        return
      }
      if (!replaceId) this.recover([prompt])
      await this.disconnect()
    } finally {
      this.cancelledSends.delete(uuid)
    }
  }
  private recover(prompts: Prompt[]) {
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
    else if ((cmd === '/plugin' || cmd === '/plugins') && !arg) this.show('settings', 'plugins')
    else if (cmd === '/hooks' && !arg) this.show('settings', 'hooks')
    else if (cmd === '/rewind' || cmd === '/undo') this.show('rewind')
    else if (cmd === '/help') this.show('commands')
    else if (cmd === '/clear' || cmd === '/new') {
      this.draft = { text: '', files: [] }
      if (cmd === '/new') await this.newChat()
      else await this.enter(this.cwd)
    } else if (cmd === '/resume') {
      this.history(this.cwd)
    } else if (cmd === '/fork' || cmd === '/branch') {
      if (!this.id || !this.started) {
        this.fail(t('请先完成一轮对话，再创建分支。', 'Complete a turn before branching.'))
        return true
      }
      if (!this.idleConnection || this.awaitingFollowUp) {
        this.fail(
          t(
            '请等当前会话和后台任务结束后再创建分支。',
            'Wait for the chat and background tasks to finish before branching.',
          ),
        )
        return true
      }
      if (this.fork) return true
      this.error = ''
      this.fork = true
      await this.disconnect()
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
    if (!this.approvals.includes(req) || !approvalTimers.begin(req)) return
    try {
      const response = respond(req, allow, answers, reason, remember)
      if (req.ccgSubtask) {
        await this.subtasks.get(req.ccgSubtask)?.reply(req, response)
        return
      }
      await this.send(response)
      if (!this.mainApprovals.includes(req)) return
      const { tool_name, tool_use_id } = req.request
      if (tool_use_id && (!allow || timedTool(tool_name))) {
        // Declined calls stop immediately, including edits that have no timer.
        const decision = { type: 'ccg_tool_decision', tool_use_id, allow, ccgReceivedAt: Date.now() }
        if (!allow && this.busy) this.progress.consume(decision, decision.ccgReceivedAt)
        this.append(decision)
        this.flush()
      }
      this.mainApprovals = this.mainApprovals.filter((q) => q !== req)
    } catch (e) {
      this.fail(e)
    } finally {
      approvalTimers.sending.delete(req)
      // An unattended background chat may still have a pending attention badge.
      if (!this.approvals.length && this.notice !== 'done' && !this.noticeError) this.acknowledge()
    }
  }
  private async forceStop() {
    for (const id of this.pendingSteers.keys()) this.cancelSteer(id)
    await this.disconnect()
    this.interrupted(t('进程已终止。', 'Process stopped.'))
  }
  async insertSteer(id: string) {
    if (!this.busy || this.interruptRequest || !this.pendingSteers.has(id)) return
    await this.requestInterrupt(id)
  }
  async interrupt() {
    if (this.status === 'starting' || this.interruptRequest) return this.forceStop()
    if (!this.busy) return
    // An older CLI resumes its queue on a plain interrupt. Close just this
    // connection when it cannot cancel queued prompts atomically.
    if (this.pendingSteers.size && !this.meta?.capabilities?.includes('interrupt_cancel_queued_v1'))
      return this.forceStop()
    this.mainApprovals = []
    await this.requestInterrupt()
  }
  private async requestInterrupt(insert?: string) {
    const cancel = !insert && this.pendingSteers.size > 0
    const request = { insert }
    this.interruptRequest = request
    const generation = this.generation
    try {
      const receipt = await this.control({
        subtype: 'interrupt',
        ...(cancel && { cancel_queued: true }),
        ...(insert && { send_now: true, message_uuid: insert }),
      })
      if (generation !== this.generation) return
      if (
        insert &&
        this.interruptRequest === request &&
        receipt?.send_now &&
        receipt.send_now !== 'stopped'
      )
        this.interruptRequest = undefined
      if (cancel) {
        for (const id of receipt?.cancelled ?? []) this.cancelSteer(id)
        if (this.stopping && receipt?.still_queued?.some((id: string) => this.pendingSteers.has(id)))
          await this.forceStop()
      }
    } catch (e) {
      if (this.busy && this.interruptRequest === request && generation === this.generation) {
        if (cancel && this.pendingSteers.size) return this.forceStop()
        this.interruptRequest = undefined
        this.fail(e)
      }
    }
  }
  consume(m: any) {
    const main = mainTurnEvent(m)
    // Claude emits a synthetic user marker before the interrupted result.
    // Keep tool receipts, but never paint a stop notice during an insertion.
    if (
      main &&
      this.interruptRequest?.insert &&
      m.type === 'user' &&
      isInterruptMarker(this.promptText(m))
    ) {
      const content = m.message.content
      if (!Array.isArray(content) || content.length === 1) return
      m = {
        ...m,
        message: {
          ...m.message,
          content: content.filter((b) => b?.type !== 'text' || !isInterruptMarker(b.text)),
        },
      }
    }
    if (main && m.type === 'result' && this.sentNotes.size) {
      // Appends also get a zero-turn result. It must not finish a concurrent
      // prompt, change its retry state, drain the queue or signal completion.
      const ids: string[] = m.user_message_uuids ?? [m.user_message_uuid]
      const notesOnly = ids.length > 0 && ids.every((id) => this.sentNotes.has(id))
      for (const id of ids) this.sentNotes.delete(id)
      if (notesOnly) {
        if (turnFailed(m)) this.fail(failureDetail(m) || failureLabel(m.subtype, this.lang))
        return
      }
    }
    if (m.type === 'active_goal') {
      if (main) this.append(m)
      return
    }
    if (m.type === 'command_lifecycle') {
      const id = m.command_uuid
      if (!main || !this.outgoing.has(id)) return
      if (m.state === 'queued') this.queuedInputs.add(id)
      else if (m.state === 'cancelled') this.cancelSteer(id)
      else if (this.startSteer(id)) this.flush()
      return
    }
    if (m.type === 'result' && !main) return
    const requesting = m.type === 'system' && m.subtype === 'status' && m.status === 'requesting'
    if (!this.busy && main && (requesting || m.type === 'stream_event')) {
      // An autonomous turn supersedes a previous completion, including
      // one still awaiting the native foreground check.
      if (!this.waitingForInput && this.notice !== 'action') this.acknowledge()
      this.progress.reset(Date.now())
      this.busy = true
    }
    if (this.retryEvent && main && turnFailed(m))
      m = { ...m, ccgRetryCause: retryCause(this.retryEvent, this.lang) }
    if (
      this.retryEvent &&
      main &&
      (m.type === 'result' ||
        (m.type === 'assistant' && !turnFailed(m)) ||
        m.event?.type === 'content_block_delta' ||
        m.event?.type === 'content_block_start')
    )
      this.retryEvent = null
    // A task-only receipt needs its call ID resolved below before it can stop the clock.
    const taskReceipt = m.type === 'system' && m.subtype === 'task_notification'
    if (this.busy && m.type !== 'result' && !taskReceipt) this.progress.consume(m, Date.now())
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
        this.retriedStartup = false
        this.setupHint = false
        kernel.missing = false
        if (this.caps.current_permission_mode) this.permission = this.caps.current_permission_mode
        this.models = this.caps.models || []
        // The model catalogue default may differ from this project's applied model.
        this.initialSettings = true
        this.status = 'ready'
        this.writeSubtaskNotes()
        this.actualModel = this.models.find((m) => m.value === 'default')?.resolvedModel || ''
        void this.syncSettings()
        if (this.view === 'history') this.recordLandingVersion()
        else void this.refreshContext()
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
        this.mainApprovals = [...this.mainApprovals, m]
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
      this.mainApprovals = this.mainApprovals.filter((q) => q.request_id !== m.request_id)
      if (!this.approvals.length && this.notice !== 'done') this.acknowledge()
      return
    }
    if (['ccg_error', 'ccg_exit'].includes(m.type)) {
      if (this.status === 'off') return
      if (m.type === 'ccg_exit' && this.status === 'starting') {
        if (this.view === 'history' && m.compat === 'skip_landing') {
          // Local history and --version don't require a project or a live session.
          void this.disconnect()
          void kernel.refresh()
          return
        }
        if (this.view === 'chat' && m.compat === 'retry_without_forwarding' && !this.retriedStartup) {
          // No protocol output yet. Preserve pre-init actions, including the
          // first send, and run them only after the replacement CLI is ready.
          this.retriedStartup = true
          clearTimeout(this.watchdog)
          connections.delete(this.generation)
          this.status = 'off'
          void this.connect()
          return
        }
      }
      if (
        m.type === 'ccg_exit' &&
        this === active &&
        this.view === 'chat' &&
        this.status === 'ready' &&
        !this.hasActivity() &&
        !this.configuring &&
        !this.stopping &&
        !this.rewindPending &&
        !this.retriedIdleExit &&
        !this.fork
      ) {
        this.retriedIdleExit = true
        void this.disconnect()
        this.ensureConnected()
        return
      }
      const interrupted =
        !this.stopping && (this.busy || this.sidePending || this.hasTasks() || this.connectingSend)
      const sideOnly = this.sidePending && !this.busy && !this.connectingSend && !this.hasTasks()
      this.finishSteers()
      if (this.stopping) this.interrupted()
      else if (!sideOnly) {
        const last = this.buf.at(-1) ?? this.events.at(-1)
        const afterFailure = m.error && last?.type === 'result' && turnFailed(last)
        if ((interrupted || afterFailure) && this.view === 'chat')
          this.append({ ...m, ccgRetryCause: this.retryEvent && retryCause(this.retryEvent, this.lang) })
        else if (m.error || interrupted || this.status === 'starting')
          this.fail(failureDetail(m) || failureLabel(m.type, this.lang))
        const id = this.checkpoints.at(-1)?.id
        const prompt = id && this.outgoing.get(id)
        if (id && prompt) this.failedPrompt = { id, prompt }
        // Only undelivered input has no bubble from which it can be retried.
        const unsent = [...this.outgoing].filter(
          ([key, input]) =>
            input !== this.failedPrompt?.prompt && !this.checkpoints.some((c) => c.id === key),
        )
        if (unsent.length) this.recover(unsent.map(([, input]) => input))
      }
      void this.disconnect(sideOnly ? failureDetail(m) : '')
      if (interrupted) this.report('action')
      return
    }
    if (m.type === 'system') {
      if (m.subtype === 'session_title_changed' && main) {
        if ((!m.session_id || m.session_id === this.id) && typeof m.title === 'string')
          this.applyTitle(m.title)
        return
      }
      if (m.subtype === 'control_request_progress') {
        if (m.request_id === this.sideId && m.status === 'api_retry') this.sideRetryEvent = m
        return
      }
      if (main && m.subtype === 'compact_boundary') {
        if (this.activity === 'compacting') this.activity = ''
        this.context = null
        void this.refreshContext()
      }
      if (m.subtype === 'init' && main) {
        this.meta = m
        this.actualModel = m.model || this.actualModel
        if ('effort' in m) this.actualEffort = m.effort || ''
        if (m.model && !this.confirmedModel.model) this.recordModel()
        this.identifySession(m.session_id)
        void this.nameFirstTurn()
        this.fork = false
        this.forkSource = this.resumeAt = ''
        this.mcp = m.mcp_servers || []
      }
      if (m.permissionMode && main) this.permission = m.permissionMode
      if (m.subtype === 'status' && main) this.activity = m.status || ''

      if (m.subtype === 'api_retry' && main) this.retryEvent = m
      // Classify a Monitor/Workflow against its tool call in the same paint,
      // even when the stream buffer has not reached its 30 ms deadline yet.
      if (m.subtype === 'task_started' || m.subtype === 'background_tasks_changed') this.flush()
      const previous = this.tasks
      const next = updateTasks(previous, m)
      const foreground = next !== previous && this.busy && this.foregroundCommand
      this.tasks = next
      // A task receipt may precede its tool_result, or be the only receipt.
      if (foreground && !this.foregroundCommand) this.progress.heartbeat(Date.now())
      if (this.tasks !== previous && this.sideTabs.length > 1) {
        for (const id of taskUpdates(previous, this.tasks, this.jobs)) this.notifyTab(id)
      }
      // Task receipts are inputs to Claude's next turn. Only a reply can
      // complete the conversation, never a task or an empty task snapshot.
      if (this.tasks !== previous && this !== active) this.releaseIdle()
      if (
        ![
          'task_started',
          'task_progress',
          'task_notification',
          'compact_boundary',
          'local_command',
        ].includes(m.subtype)
      )
        return
      // A snapshot can be the only event linking a later receipt to its tool.
      const call = next[m.task_id]?.tool_use_id
      if (!m.tool_use_id && call) m = { ...m, tool_use_id: call }
      if (taskReceipt && this.busy) this.progress.consume(m, Date.now())
    }
    if (m.type === 'result') {
      const last = this.buf.at(-1) ?? this.events.at(-1)
      if (
        !turnFailed(m) &&
        last?.type === 'assistant' &&
        mainTurnEvent(last) &&
        turnFailed(last) &&
        (!m.result || failureDetail(m) === failureDetail(last))
      )
        m = { ...m, is_error: true }
      // A receipt closes the preceding output, even when it came from an
      // autonomous turn. Only its own prompts can become editable or retryable.
      const id = this.checkpoints.at(-1)?.id
      const prompt = id && this.outgoing.get(id)
      const insert = this.interruptRequest?.insert
      const answered = takeAnswered(this.outgoing, m, insert ? this.pendingSteers : undefined)
      for (const id of this.pendingSteers.keys()) if (!this.outgoing.has(id)) this.startSteer(id)
      for (const id of this.queuedInputs) if (!this.outgoing.has(id)) this.queuedInputs.delete(id)
      const wasBusy = this.busy
      const stopped = this.stopping
      const failed = turnFailed(m)
      this.busy = this.outgoing.size > 0
      this.interruptRequest = undefined
      if (insert && this.outgoing.has(insert)) {
        // Close the old stream, not the conversation. The CLI reports this
        // boundary as an error with zero usage, even after streaming tokens.
        // Batch it with the upcoming "started" so the status moves only once.
        const boundary = {
          type: 'result',
          ccgContinues: true,
          timestamp: m.timestamp ?? new Date().toISOString(),
        }
        this.append(boundary)
        const now = Date.now()
        this.progress.consume(boundary, now)
        this.progress.heartbeat(now)
        this.activity = ''
        this.interimReply = false
        this.mainApprovals = []
        this.identifySession(m.session_id)
        return
      }
      this.writeSubtaskNotes()
      // A shell can detach in the same batch as this result. Index its
      // tool receipt before deciding whether the response is final.
      if (this.buf.some((event) => event.type === 'user') && this.hasTasks()) this.flush()
      const pending = this.pendingWork
      const continues =
        this.busy || m.queued_turn_count > 0 || pending === 'continuation' || this.interimReply
      this.interimReply = false
      if (stopped) this.interrupted()
      else
        this.append({
          ...m,
          ccgContinues: continues,
          ccgPendingWork: pending,
          timestamp: m.timestamp ?? new Date().toISOString(),
        })
      this.flush()
      if (this.busy && !answered.length) return

      if (wasBusy) this.progress.consume(m, Date.now())
      this.identifySession(m.session_id)
      this.usage = m
      // Removing the last background row can precede Claude's automatic
      // follow-up. Wait for its result or an explicit new request.
      this.awaitingFollowUp = this.hasTasks() || (!stopped && !failed && continues)
      void this.syncSettings()
      void this.refreshContext()
      this.activity = ''
      this.mainApprovals = []
      if (failed && !stopped && id && prompt && answered.includes(prompt)) {
        this.failedPrompt = { id, prompt }
      } else if (wasBusy || !failed) this.failedPrompt = null
      if (stopped) this.acknowledge()
      else if (wasBusy) {
        if (failed) this.report('action')
        else this.completeIfIdle(m.result)
      }
      if (this.historyOpen && !this.busy) void this.refresh()
      if (this !== active) this.releaseIdle()
      if (!this.busy && !stopped && !failed && this.queue.length) {
        const [prompt, ...rest] = this.queue
        this.queue = rest
        void this.turn(prompt)
      }
      return
    }
    if (m.type === 'user' && m.isReplay) return
    if (this.stopping && turnFailed(m)) return
    // A worker can finish mid-sentence. Keep the same completion decision
    // for the streamed text, its receipt and the desktop notification.
    let timedProse = false
    if (main) {
      const frame = m.event
      const content = m.message?.content
      const stopReason = m.message?.stop_reason ?? frame?.delta?.stop_reason
      // A canonical tool call may arrive without a message_start frame or
      // stop_reason. Its next answer should not inherit an earlier wait.
      const toolCall =
        stopReason === 'tool_use' ||
        isToolUse(frame?.content_block?.type) ||
        (m.type === 'assistant' && Array.isArray(content) && content.some((b) => isToolUse(b?.type)))
      if (frame?.type === 'message_start' || toolCall) this.interimReply = false
      const prose =
        (frame?.delta?.type === 'text_delta' && frame.delta.text?.trim()) ||
        (frame?.content_block?.type === 'text' && frame.content_block.text?.trim()) ||
        (m.type === 'assistant' &&
          m.message?.model !== '<synthetic>' &&
          (typeof content === 'string' ||
            (Array.isArray(content) && content.some((b) => b?.type === 'text'))))
      // Some CLI streams omit written_at. Date the first visible text at
      // ingestion so the timeline can show elapsed work before the receipt.
      timedProse = !!prose && !m.written_at
      // A steer or worker can arrive after the last text delta.
      if (prose || stopReason === 'end_turn') {
        const pending = this.pendingWork
        if (pending) m = { ...m, ccgPendingWork: pending }
        if (pending === 'continuation' && !toolCall) this.interimReply = true
      }
    }
    if (
      ['user', 'assistant', 'stream_event', 'system', 'tool_progress', 'tool_use_summary'].includes(
        m.type,
      )
    ) {
      // The agent clock is replayed when its panel opens. Preserve the real
      // arrival of thinking blocks and deltas as well as the tool start.
      const timed =
        timedProse ||
        m.type === 'user' ||
        m.type === 'assistant' ||
        m.type === 'tool_progress' ||
        (m.type === 'stream_event' && m.parent_tool_use_id) ||
        isToolUse(m.event?.content_block?.type) ||
        m.event?.type === 'content_block_stop' ||
        m.subtype === 'task_started' ||
        m.subtype === 'task_notification'
      this.append(
        timed && !m.timestamp && m.ccgReceivedAt == null ? { ...m, ccgReceivedAt: Date.now() } : m,
      )
    }
  }
  private canRewind() {
    if (this.removing || this.running || this.rewindPending || this.fork || this.queue.length) {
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
    this.connectingSend = undefined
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
      await this.connectForSend('prompt', () => {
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
  private async rewindLatest(id: string) {
    const response = await this.control({ subtype: 'rewind_conversation', target_message_uuid: id })
    if (!response?.rewound)
      throw new Error(
        response?.reason === 'turn_running'
          ? t('当前请求尚未结束，请稍后重试。', 'Wait for the current turn to finish.')
          : response?.error ||
              t('Claude Code 无法回退到此处。', 'Claude Code could not rewind to this point.'),
      )
    return response
  }
  async rewindConversation(id: string, replacement?: Prompt) {
    this.flush()
    const index = this.events.findIndex((m) => m.type === 'user' && m.uuid === id)
    if (index < 0) throw new Error(t('找不到对应的消息', 'Prompt not found'))
    const original = this.events[index]
    const earlier = this.checkpoints.at(-1)?.id !== id
    const previous = this.events.slice(0, index)
    const prefill = editablePrompt(original, this.lang)
    // Replayed /goal commands store their change immediately before the
    // prompt, sometimes separated by a hidden CLI message.
    if (/^\/goal(?:\s|$)/.test(prefill.text)) {
      const change = previous.findLastIndex((m) => !internalPrompt(m))
      if (previous[change]?.type === 'active_goal' && previous[change].sentinel) previous.length = change
    }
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
      const response = await this.rewindLatest(id)
      // CLI prefill is text-only. The original multimodal blocks keep their positions.
      if (!prefill.files.length) prefill.text = response.prefillText ?? prefill.text
      this.events = previous
    }
    this.closeTab('review')
    this.failedPrompt = null
    this.checkpoints = this.checkpointList(this.events)
    this.draft = replacement ?? prefill
    if (!replacement) this.publishDraft()
    this.usage = {}
    this.context = null
    this.summary = null
    this.panel = ''
    if (!replacement) {
      // An inline edit already previews the retained history. Keep its
      // workspace, focused composer and side panel mounted through the send.
      this.key = ++viewKey
      if (earlier) this.prepare()
      else void this.refreshContext()
      requestAnimationFrame(() =>
        document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus(),
      )
    }
  }
  show(p: Panel | 'tasks' | 'status' | 'mcp', page: Workspace['settingsPage'] = 'general') {
    if (p === 'settings' && this.panel !== 'settings') this.settingsRequest = { page }
    if (p === 'rewind') return this.openRewind()
    if (p === 'status' && !this.info) void kernel.refresh()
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
    if (!this.canEnterNative) return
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
        this.identifySession(this.nativeId)
        this.events = restoreTaskProgress(events)
        this.checkpoints = this.checkpointList(events)
        this.restoreFailure()
        this.key = ++viewKey
      }
    } catch (e) {
      if (this.id) this.fail(e)
    } finally {
      this.view = 'chat'
      this.context = null
      this.summary = null
      this.effort = projectEffort(this.cwd, load)
      this.model = ''
      this.restorePermission()
      this.prepare()
      void drain()
    }
  }
}
let active = $state.raw(new Workspace())
const tabs = $derived([active, ...parked])
const status = $derived(sessionStatus(tabs, navigation.lang, notificationPreview.value))
export const ui = {
  get retiring() {
    return retiring
  },
  removing(id: string) {
    return recycling?.ids.has(id) ?? false
  },
  get blocksRestart() {
    return kernel.updating || !!recycling || tabs.some((w) => w.blocksRestart)
  },
  get mustFinishForUpdate() {
    return kernel.updating || !!recycling || tabs.some((w) => w.mustFinishForUpdate)
  },
  get restartContext() {
    const tasks = tabs.flatMap((w) => w.updateTask ?? [])
    if (active.view !== 'chat' || !active.cwd) return { tasks }
    return {
      tasks,
      cwd: active.cwd,
      sessionId: active.started && isSavedSession(active.id) ? active.id : undefined,
    }
  },
  get foreground() {
    return navigation.foreground
  },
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
let pendingNotice = ''
async function drain() {
  requested = true
  if (!ready || draining || active.view === 'native' || active.panel || onboarding.active) return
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
  if (pendingNotice && !active.panel && active.view !== 'native' && !active.rewindPending) {
    const tab = [active, ...parked].find((w) => String(w.key) === pendingNotice)
    pendingNotice = ''
    if (tab) void active.switchTo(tab)
  }
  if (requested) void drain()
}
