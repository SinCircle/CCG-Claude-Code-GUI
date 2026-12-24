export type Release = { latest: string; available: boolean; checked: number }
export const settingsCacheTtl = 10 * 60 * 1000
export type Lifetime = number | 'today'

// Opening the app follows the local calendar, independent of the shorter
// Settings cache and the optional 12-hour automatic installation schedule.
export function freshCheck(checked: number, ttl: Lifetime, now = Date.now()) {
  if (!Number.isSafeInteger(checked) || checked > now) return false
  return ttl === 'today'
    ? new Date(checked).toDateString() === new Date(now).toDateString()
    : now - checked < ttl
}

export function releaseForVersion(
  installed: string,
  latest: string,
  checked = Date.now(),
): Release | undefined {
  const valid = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/
  if (!valid.test(installed) || typeof latest !== 'string' || !valid.test(latest)) return
  const local = installed.split('.').map(Number)
  const remote = latest.split('.').map(Number)
  const part = remote.findIndex((value, i) => value !== local[i])
  return { latest, available: part >= 0 && remote[part] > local[part], checked }
}

export function releaseCache(
  key: string,
  source: { version: string; path?: string; channel?: string | null },
) {
  return {
    read(now = Date.now(), ttl: Lifetime = settingsCacheTtl) {
      try {
        const entry = JSON.parse(localStorage.getItem(key) || 'null')
        if (
          entry?.version === source.version &&
          entry.path === source.path &&
          entry.channel === source.channel &&
          freshCheck(entry.checked, ttl, now)
        )
          return releaseForVersion(source.version, entry.latest, entry.checked)
      } catch {
        // Malformed data or unavailable storage must never block the updater.
      }
    },
    write(release?: Release) {
      try {
        if (!release) localStorage.removeItem(key)
        else {
          const { latest, checked } = release
          localStorage.setItem(key, JSON.stringify({ ...source, latest, checked }))
        }
      } catch {
        // The verified result remains usable for this session.
      }
    },
  }
}
