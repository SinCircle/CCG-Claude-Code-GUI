import type { Lang } from './claude'
export type SessionNotice = 'done' | 'action' | ''
type Tab = { notice: SessionNotice; running: boolean; waitingForInput: boolean }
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
