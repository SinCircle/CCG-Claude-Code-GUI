import type { TimeMarkerMode } from './fold/time'

// These belong to CCG, shared across workspaces and separate from Claude's settings.
function preference<T extends string | number | boolean>(
  key: string,
  options: readonly T[],
  fallback: T,
) {
  const encode = (value: T) => String(typeof value === 'boolean' ? Number(value) : value)
  const saved = localStorage.getItem(key)
  let value = $state<T>(options.find((option) => encode(option) === saved) ?? fallback)
  return {
    options,
    get value() {
      return value
    },
    set value(next: T) {
      if (!options.includes(next) || next === value) return
      value = next
      localStorage.setItem(key, encode(next))
    },
  }
}

export const chatWidth = preference('cf:chatWidth', [736, 840, 1040], 840)
export const messageSize = preference('cf:messageSize', [13, 14, 16], 14)
export const timeMarkers = preference<TimeMarkerMode>('cf:timeMarkers', ['off', 'auto', 'turn'], 'auto')
export const autoTitle = preference('cf:autoTitle', [true, false], true)
export const approvalTimeout = preference<number>('cf:approvalTimeout', [0, 30, 60, 120, 300, 600], 120)
export const notifications = preference('cf:notifications', [true, false], true)
export const notifyOtherChats = preference('cf:notifyOtherChats', [true, false], true)
export const notificationSound = preference('cf:notificationSound', [true, false], true)
export const notificationPreview = preference('cf:notificationPreview', [true, false], true)
