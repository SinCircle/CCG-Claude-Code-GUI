import { describe, expect, it } from 'vitest'
import { menuAxis, menuIndex } from './context-menu'

describe('context menu placement', () => {
  it('opens beside the pointer whenever there is space', () => {
    expect(menuAxis(154, 184, 800)).toBe(154)
    expect(menuAxis(740, 184, 800)).toBe(556)
    expect(menuAxis(794, 184, 800)).toBe(609)
  })

  it('leaves a gap from both edges even on a narrow screen', () => {
    expect(menuAxis(1, 184, 800)).toBe(7)
    expect(menuAxis(199, 280, 300)).toBe(13)
    for (let point = 0; point <= 320; point++) {
      const start = menuAxis(point, 206, 320)
      expect(start).toBeGreaterThanOrEqual(7)
      expect(start + 206).toBeLessThanOrEqual(313)
    }
  })
})

describe('context menu keyboard navigation', () => {
  const disabled = { disabled: true }
  const items = [disabled, {}, disabled, {}, disabled]

  it('skips unavailable commands both ways, including when wrapping', () => {
    expect(menuIndex(items, -1, 'ArrowDown')).toBe(1)
    expect(menuIndex(items, -1, 'ArrowUp')).toBe(3)
    expect(menuIndex(items, 1, 'ArrowUp')).toBe(3)
    expect(menuIndex(items, 3, 'ArrowDown')).toBe(1)
    expect(menuIndex(items, 1, 'ArrowDown')).toBe(3)
    expect(menuIndex(items, 3, 'ArrowUp')).toBe(1)
    expect(menuIndex(items, 1, 'End')).toBe(3)
    expect(menuIndex(items, 3, 'Home')).toBe(1)
  })

  it('handles a completely disabled or empty menu', () => {
    expect(menuIndex([disabled, disabled], -1, 'ArrowDown')).toBe(-1)
    expect(menuIndex([], -1, 'Home')).toBe(-1)
  })
})
