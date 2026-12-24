import { releaseCache, releaseForVersion, type Lifetime, type Release } from './releaseCheck'

export type { Release }
export type CliInfo = { path: string; version: string; channel?: 'latest' | 'stable' | null }
const key = 'cf:cliUpdateCheck'

export function installedVersion(info: CliInfo) {
  return info.version.replace(/\s*\(Claude Code\)$/i, '').trim()
}

export function releaseFor(info: CliInfo, latest: string, checked = Date.now()): Release | undefined {
  if (info.channel) return releaseForVersion(installedVersion(info), latest, checked)
}

function cliCache(info: CliInfo) {
  return releaseCache(key, { version: installedVersion(info), path: info.path, channel: info.channel })
}

export function cachedRelease(info: CliInfo, now = Date.now(), ttl?: Lifetime): Release | undefined {
  if (info.channel) return cliCache(info).read(now, ttl)
}

export function saveRelease(info: CliInfo, release?: Release) {
  cliCache(info).write(release)
}
