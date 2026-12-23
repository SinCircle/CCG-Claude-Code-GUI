import type { Attachment } from './claude'

type Names = (string | undefined)[]
type Entry = { session: string; uuid: string; names: Names }
const key = 'cf:imageNames'
const limit = 256

// Original paths belong only to the live local message. Unlike the basenames
// below they never enter the CLI payload, saved history or local storage.
export const imagePaths = new WeakMap<object, Names>()

function filename(path?: string) {
  const name = typeof path === 'string' && path.split(/[\\/]/).at(-1)
  return name && name.length <= 255 && !/[\x00-\x1f:]/.test(name) ? name : undefined
}

// A clipboard placeholder or a translated display label is not a filename.
export function imageNames(files: Attachment[]): Names {
  return files.filter((file) => file.data).map((file) => filename(file.path || file.originalName))
}

// Native image blocks have no name. Keep only recent basenames on this device,
// with an empty slot for each unnamed image so mixed prompts stay in order.
function entries(): Entry[] {
  try {
    const rows = JSON.parse(localStorage.getItem(key) || '[]')
    if (!Array.isArray(rows)) return []
    return rows.slice(-limit).flatMap((row) => {
      const { session, uuid, names } = row || {}
      return typeof session === 'string' && typeof uuid === 'string' && Array.isArray(names)
        ? [{ session, uuid, names: names.map(filename) }]
        : []
    })
  } catch {
    return []
  }
}

function store(rows: Entry[]) {
  try {
    if (rows.length) localStorage.setItem(key, JSON.stringify(rows.slice(-limit)))
    else localStorage.removeItem(key)
  } catch {
    // Optional display metadata must never turn a successful send into a retry.
  }
}

export function rememberImageNames(session: string, uuid: string, names: Names) {
  const entry = { session, uuid, names: names.map(filename) }
  if (!session || !uuid || !entry.names.some(Boolean) || JSON.stringify(entry).length > 4096) return
  store([...entries().filter((row) => row.uuid !== uuid), entry])
}

export function forgetImageNames(sessions: ReadonlySet<string>) {
  const rows = entries()
  const kept = rows.filter((row) => !sessions.has(row.session))
  if (kept.length !== rows.length) store(kept)
}

export function restoredImageNames(event: any, count: number): Names | undefined {
  if (!count) return
  const id = event.attachment?.source_uuid || event.uuid
  const session = event.sessionId || event.session_id
  const names =
    event.ccgImageNames ??
    (id && entries().find((row) => row.uuid === id && (!session || row.session === session))?.names)
  if (Array.isArray(names) && names.length === count) return names.map(filename)
}
