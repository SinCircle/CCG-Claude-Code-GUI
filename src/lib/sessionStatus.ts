import type { Lang } from './claude'
import { noticeTopic, type ActionKind } from './noticeText'

export type SessionNotice = 'done' | 'action' | ''
type Tab = {
  notice: SessionNotice
  running: boolean
  waitingForInput: boolean
  title: string
  cwd: string
}
type TrayTab = Tab & { key: number; lastActivity: number }
type WindowTab = Tab & { noticeOrder: number; attentionKind?: ActionKind }

const needsAction = (tab: Tab) => tab.waitingForInput || tab.notice === 'action'

// Keep drafts and transcript content out of the tray. Order the bounded list
// only on lifecycle changes, never on token or elapsed-time updates.
export function traySessions(tabs: TrayTab[], lang: Lang) {
  const rows = []
  for (const tab of tabs) {
    const state: 'action' | 'done' | 'running' | null = needsAction(tab)
      ? 'action'
      : tab.notice === 'done'
        ? 'done'
        : tab.running
          ? 'running'
          : null
    if (!state) continue
    const project = tab.cwd.split(/[\\/]/).filter(Boolean).pop()
    const title = tab.title.trim() || project || (lang === 'zh' ? '新会话' : 'New chat')
    rows.push({ key: String(tab.key), title, state, updated: tab.lastActivity })
  }
  const rank = { action: 0, done: 1, running: 2 }
  return rows
    .sort((a, b) => rank[a.state] - rank[b.state] || b.updated - a.updated)
    .slice(0, 5)
    .map(({ key, title, state }) => ({ key, title, state }))
}

// Windows may show just the first few characters. Put the state and name
// first, leaving the full counts to the tray and the screen reader.
const titleMarks = { done: '✅', action: '❗', question: '❓', error: '❌' }

function windowNotice(unread: WindowTab[], lang: Lang) {
  if (!unread.length) return ''
  const zh = lang === 'zh'
  const names = unread.slice(0, 2).map((tab) => {
    const topic = noticeTopic(tab.title, tab.cwd, unread.length === 1 ? 48 : 18)
    const kind = needsAction(tab) ? (tab.attentionKind ?? 'action') : 'done'
    return titleMarks[kind] + ' ' + (topic || (zh ? '新会话' : 'New chat'))
  })
  return names.join(' · ') + (unread.length > 2 ? ' +' + (unread.length - 2) : '')
}

function privateWindowNotice(actions: number, done: number) {
  // Hide both names and the reason for a request when previews are off.
  return [actions && titleMarks.action + ' ' + actions, done && titleMarks.done + ' ' + done]
    .filter(Boolean)
    .join(' · ')
}

export function sessionStatus<T extends WindowTab>(tabs: T[], lang: Lang, preview = true) {
  const actions = tabs.filter(needsAction)
  const newest = (a: T, b: T) => b.noticeOrder - a.noticeOrder
  const unreadActions = actions.filter((w) => w.notice).sort(newest)
  const done = tabs.filter((w) => !w.waitingForInput && w.notice === 'done').sort(newest)
  const running = tabs.filter((w) => w.running && !w.waitingForInput)
  const count = (n: number, zh: string, en: string) =>
    n ? (lang === 'zh' ? n + ' 个会话' + zh : n + ' session' + (n === 1 ? ' ' : 's ') + en) : ''
  const updates = (requests: number) =>
    [
      count(requests, '需要操作', requests === 1 ? 'needs attention' : 'need attention'),
      count(done.length, '已完成', 'completed'),
    ]
      .filter(Boolean)
      .join(' · ')
  const noticeLabel = updates(unreadActions.length)
  const unread = [...unreadActions, ...done]
  return {
    label: updates(actions.length) || count(running.length, '运行中', 'running'),
    noticeLabel,
    windowNotice: preview
      ? windowNotice(unread, lang)
      : privateWindowNotice(unreadActions.length, done.length),
    next: unread[0] || actions[0] || running[0],
  }
}
