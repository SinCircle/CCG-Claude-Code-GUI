import { describe, expect, it } from 'vitest'
import { sessionStatus, type SessionNotice } from './sessionStatus'

const tab = (notice: SessionNotice = '', running = false, waitingForInput = false) => ({
  notice,
  running,
  waitingForInput,
})

describe('window activity', () => {
  it('uses running counts without creating notifications', () => {
    const running = tab('', true)
    expect(sessionStatus([running, tab('', true), tab()], 'en')).toEqual({
      label: '2 sessions running',
      unread: false,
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
      unread: true,
      next: request,
    })
    request.notice = ''
    expect(sessionStatus(sessions, 'en').next).toBe(done)
    expect(sessionStatus([request], 'en')).toEqual({
      label: '1 session needs attention',
      unread: false,
      next: request,
    })
  })
})
