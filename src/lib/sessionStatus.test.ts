import { describe, expect, it } from 'vitest'
import { sessionStatus, traySessions, type SessionNotice } from './sessionStatus'

const tab = (notice: SessionNotice = '', running = false, waitingForInput = false) => ({
  notice,
  running,
  waitingForInput,
})

describe('window activity', () => {
  it('routes the five most relevant tray actions by stable workspace key', () => {
    const rows = Array.from({ length: 8 }, (_, key) => ({
      ...tab('', key !== 7),
      key,
      lastActivity: key,
      title: '',
      cwd: 'C:\\Projects\\ccg',
    }))
    rows[0].notice = 'done'
    rows[1].waitingForInput = true
    rows[1].title = 'Review'
    rows[2].notice = 'action'
    const menu = traySessions(rows, 'zh')
    expect(menu.map((row) => row.key)).toEqual(['2', '1', '0', '6', '5'])
    expect(menu[1]).toEqual({ key: '1', title: 'Review', state: 'action' })
    expect(menu[2]).toEqual({ key: '0', title: 'ccg', state: 'done' })
    expect(traySessions([rows[7]], 'en')).toEqual([])
  })
  it('uses running counts without creating notifications', () => {
    const running = tab('', true)
    expect(sessionStatus([running, tab('', true), tab()], 'en')).toEqual({
      label: '2 sessions running',
      noticeLabel: '',
      next: running,
    })
    expect(sessionStatus([tab()], 'zh').label).toBe('')
  })

  it('prioritizes unread requests and combines notices before showing run counts', () => {
    const request = tab('action', true, true)
    const done = tab('done')
    const readRequest = tab('', true, true)
    const sessions = [tab('', true), done, readRequest, request, tab('done')]
    expect(sessionStatus(sessions, 'zh')).toEqual({
      label: '2 个会话需要操作 · 2 个会话已完成',
      noticeLabel: '1 个会话需要操作 · 2 个会话已完成',
      next: request,
    })
    request.notice = ''
    expect(sessionStatus(sessions, 'en').noticeLabel).toBe('2 sessions completed')
    expect(sessionStatus(sessions, 'en').next).toBe(done)
    expect(sessionStatus([request], 'en')).toEqual({
      label: '1 session needs attention',
      noticeLabel: '',
      next: request,
    })
  })
})
