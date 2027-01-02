import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApprovalTimers } from './approvalTimers'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

function host(...approvals: object[]) {
  return { approvals, reply: vi.fn(async () => {}) }
}

it('denies only an untouched head request and gives the next request its full time', () => {
  const clocks = new ApprovalTimers()
  const first = {},
    next = {}
  const tab = host(first, next)
  clocks.sync([tab], 120)
  expect(clocks.deadlines.get(first)).toBe(Date.now() + 120_000)
  expect(clocks.deadlines.has(next)).toBe(false)
  vi.advanceTimersByTime(119_999)
  expect(tab.reply).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(tab.reply).toHaveBeenCalledExactlyOnceWith(
    first,
    false,
    undefined,
    expect.stringContaining('120s'),
  )
  clocks.sync([tab], 120)
  expect(vi.getTimerCount()).toBe(0)
  tab.approvals.shift()
  clocks.sync([tab], 120)
  expect(clocks.deadlines.get(next)).toBe(Date.now() + 120_000)
})

it('preserves elapsed time across tab changes and remembers interaction even after a remount', () => {
  const clocks = new ApprovalTimers()
  const main = { request_id: '1' }
  const sub = { request_id: '1', ccgSubtask: 'child' }
  const a = host(main)
  const b = host(sub)
  clocks.sync([a, b], 120)
  vi.advanceTimersByTime(30_000)
  clocks.interact(main)
  clocks.sync([b, a], 120)
  vi.advanceTimersByTime(90_000)
  expect(b.reply).toHaveBeenCalledExactlyOnceWith(sub, false, undefined, expect.any(String))
  clocks.sync([], 0)
  clocks.sync([a], 30)
  vi.advanceTimersByTime(180_000)
  expect(a.reply).not.toHaveBeenCalled()
})

it('never sends a stale denial after cancel, disconnect, disable or replacement', () => {
  const clocks = new ApprovalTimers()
  const tab = host({})
  clocks.sync([tab], 30)
  clocks.sync([tab], 0)
  vi.advanceTimersByTime(30_000)
  clocks.sync([tab], 30)
  tab.approvals = [{}]
  vi.advanceTimersByTime(30_000)
  clocks.sync([tab], 30)
  clocks.sync([], 30)
  expect(vi.getTimerCount()).toBe(0)
  expect(tab.reply).not.toHaveBeenCalled()
})

it('honors setting changes and locks manual confirmation against the final tick', () => {
  const clocks = new ApprovalTimers()
  const req = {}
  const tab = host(req)
  clocks.sync([tab], 30)
  vi.advanceTimersByTime(29_999)
  clocks.sync([tab], 120)
  vi.advanceTimersByTime(119_999)
  expect(clocks.begin(req)).toBe(true)
  expect(clocks.begin(req)).toBe(false)
  vi.advanceTimersByTime(1)
  expect(tab.reply).not.toHaveBeenCalled()
  expect(clocks.deadlines.size).toBe(0)
})
