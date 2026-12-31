import { describe, expect, it } from 'vitest'
import { sessionStatus, traySessions, type SessionNotice } from './sessionStatus'

const tab = (notice: SessionNotice = '', running = false, waitingForInput = false) => ({
  notice,
  running,
  waitingForInput,
  noticeOrder: 0,
  title: '',
  cwd: '',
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
      windowNotice: '',
      next: running,
    })
    expect(sessionStatus([tab()], 'zh').label).toBe('')
  })

  it('prioritizes unread requests and combines notices before showing run counts', () => {
    const request = { ...tab('action', true, true), title: '确认计划' }
    const done = { ...tab('done'), title: '修复图表' }
    const readRequest = tab('', true, true)
    const sessions = [tab('', true), done, readRequest, request, tab('done')]
    expect(sessionStatus(sessions, 'zh')).toEqual({
      label: '2 个会话需要操作 · 2 个会话已完成',
      noticeLabel: '1 个会话需要操作 · 2 个会话已完成',
      windowNotice: '! 确认计划 · ✅ 修复图表 +1',
      next: request,
    })
    request.notice = ''
    expect(sessionStatus(sessions, 'en').noticeLabel).toBe('2 sessions completed')
    expect(sessionStatus(sessions, 'en').next).toBe(done)
    expect(sessionStatus([request], 'en')).toEqual({
      label: '1 session needs attention',
      noticeLabel: '',
      windowNotice: '',
      next: request,
    })
  })

  it('leads with the newest unread chat within each priority and clears read names', () => {
    const old = { ...tab('done'), noticeOrder: 1, title: 'Old chat' }
    const recent = { ...tab('done'), noticeOrder: 3, title: 'Render chart' }
    const request = { ...tab('action'), noticeOrder: 2, title: 'Check logs' }
    const tabs = [old, recent, request]
    expect(sessionStatus(tabs, 'en').windowNotice).toBe('! Check logs · ✅ Render chart +1')
    expect(sessionStatus([request], 'en').windowNotice).toBe('! Check logs · Needs attention')
    request.notice = ''
    expect(sessionStatus(tabs, 'en')).toMatchObject({
      windowNotice: '✅ Render chart · ✅ Old chat',
      next: recent,
    })
    recent.notice = ''
    expect(sessionStatus(tabs, 'en').windowNotice).toBe('✅ Old chat')
    old.notice = ''
    expect(sessionStatus(tabs, 'en').windowNotice).toBe('')
  })

  it('uses safe names, the project as fallback, and counts only with previews disabled', () => {
    const done = { ...tab('done'), title: 'New chat', cwd: 'D:\\Private\\绘图' }
    expect(sessionStatus([done], 'zh').windowNotice).toBe('✅ 绘图')
    done.title = 'password: secret'
    expect(sessionStatus([done], 'en').windowNotice).toBe('✅ 绘图')
    done.title = '图表展示\n正文'
    expect(sessionStatus([done], 'zh').windowNotice).toBe('✅ 图表展示')
    expect(sessionStatus([done], 'zh', false).windowNotice).toBe('1 个会话已完成')
    done.title = '图'.repeat(46) + '👩‍💻项目'
    expect(sessionStatus([done], 'zh').windowNotice).toBe('✅ ' + '图'.repeat(46) + '…')
  })
})
