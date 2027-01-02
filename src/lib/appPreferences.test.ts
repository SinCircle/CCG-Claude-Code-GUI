import { expect, it, vi } from 'vitest'

it('persists CCG preferences with per-option defaults and retains legacy values', async ({
  onTestFinished,
}) => {
  const saved = new Map([
    ['cf:timeMarkers', 'stale'],
    ['cf:chatWidth', '1040'],
    ['cf:notifications', '0'],
  ])
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
  })
  onTestFinished(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })
  const {
    approvalTimeout,
    timeMarkers,
    chatWidth,
    messageSize,
    notifications,
    autoTitle,
    notificationPreview,
    notificationSound,
  } = await import('./appPreferences.svelte')
  expect(timeMarkers.value).toBe('auto')
  expect(approvalTimeout.value).toBe(120)
  approvalTimeout.value = 0
  expect(chatWidth.value).toBe(1040)
  expect(messageSize.value).toBe(14)
  expect(notifications.value).toBe(false)
  expect(autoTitle.value && notificationPreview.value && notificationSound.value).toBe(true)
  notificationSound.value = false
  notificationPreview.value = false
  autoTitle.value = false
  timeMarkers.value = 'turn'
  expect(saved.get('cf:timeMarkers')).toBe('turn')
  vi.resetModules()
  const restored = await import('./appPreferences.svelte')
  expect(restored.approvalTimeout.value).toBe(0)
  expect(restored.timeMarkers.value).toBe('turn')
  expect(restored.autoTitle.value).toBe(false)
  expect(restored.notificationSound.value).toBe(false)
  expect(restored.notificationPreview.value).toBe(false)
})
