import type { Lang } from './claude'
export type SessionNotice = 'done' | 'action' | ''
type Tab = { notice: SessionNotice; running: boolean; waitingForInput: boolean }
type TrayTab = Tab & { key: number; title: string; cwd: string; lastActivity: number }

// Keep drafts and transcript content out of the tray. Order the bounded list
// only on lifecycle changes, never on token or elapsed-time updates.
export function traySessions(tabs: TrayTab[], lang: Lang) {
  const rows = []
  for (const tab of tabs) {
    const state: 'action' | 'done' | 'running' | null =
      tab.waitingForInput || tab.notice === 'action'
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
export function sessionStatus<T extends Tab>(tabs: T[], lang: Lang) {
  const actions = tabs.filter((w) => w.waitingForInput || w.notice === 'action')
  const done = tabs.filter((w) => !w.waitingForInput && w.notice === 'done')
  const running = tabs.filter((w) => w.running && !w.waitingForInput)
  const count = (n: number, zh: string, en: string) =>
    n ? (lang === 'zh' ? n + ' 个会话' + zh : n + ' session' + (n === 1 ? ' ' : 's ') + en) : ''
  const updates = [
    count(actions.length, '需要操作', actions.length === 1 ? 'needs attention' : 'need attention'),
    count(done.length, '已完成', 'completed'),
  ].filter(Boolean)
  const label = updates.join(' · ') || count(running.length, '运行中', 'running')
  return {
    label,
    unread: tabs.some((w) => !!w.notice),
    next: actions.find((w) => w.notice) || done[0] || actions[0] || running[0],
  }
}
