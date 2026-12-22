// Keep appearance global across workspaces. Ignore stale or edited storage values.
function preference(key: string, options: readonly number[], fallback: number) {
  const saved = localStorage.getItem(key)
  let value = $state(options.find((n) => String(n) === saved) ?? fallback)
  return {
    options,
    get value() {
      return value
    },
    set value(next: number) {
      if (!options.includes(next) || next === value) return
      value = next
      localStorage.setItem(key, String(next))
    },
  }
}

export const chatWidth = preference('cf:chatWidth', [736, 840, 1040], 840)
export const messageSize = preference('cf:messageSize', [13, 14, 16], 14)
