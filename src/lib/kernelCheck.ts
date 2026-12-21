export type CliInfo = { path: string; version: string; channel?: 'latest' | 'stable' | null }
export type Release = { latest: string; available: boolean; checked: number }
const key = 'cf:cliUpdateCheck'
const ttl = 60 * 60 * 1000

export function installedVersion(info: CliInfo) {
  return info.version.replace(/\s*\(Claude Code\)$/i, '').trim()
}

export function releaseFor(info: CliInfo, latest: string, checked = Date.now()): Release | undefined {
  const installed = installedVersion(info)
  const valid = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/
  if (!info.channel || !valid.test(installed) || typeof latest !== 'string' || !valid.test(latest))
    return
  const local = installed.split('.').map(Number)
  const remote = latest.split('.').map(Number)
  const part = remote.findIndex((value, i) => value !== local[i])
  return { latest, available: part >= 0 && remote[part] > local[part], checked }
}

export function cachedRelease(info: CliInfo, now = Date.now()): Release | undefined {
  try {
    const entry = JSON.parse(localStorage.getItem(key) || 'null')
    if (
      entry?.path === info.path &&
      entry.version === installedVersion(info) &&
      entry.channel === info.channel &&
      Number.isSafeInteger(entry.checked) &&
      entry.checked <= now &&
      now - entry.checked < ttl
    )
      return releaseFor(info, entry.latest, entry.checked)
  } catch {
    // Malformed data or unavailable storage must never block the updater.
  }
}

export function saveRelease(info: CliInfo, release?: Release) {
  try {
    if (!release) localStorage.removeItem(key)
    else {
      const { latest, checked } = release
      localStorage.setItem(
        key,
        JSON.stringify({
          path: info.path,
          version: installedVersion(info),
          channel: info.channel,
          latest,
          checked,
        }),
      )
    }
  } catch {
    // The verified result remains usable for this settings view.
  }
}
