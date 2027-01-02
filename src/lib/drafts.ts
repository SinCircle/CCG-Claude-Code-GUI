import { normalize, type Attachment, type Prompt, type Session } from './claude'
import { promptLabel } from './mentions'

export type Draft = Prompt & { cwd: string; id: string; side: string; sideLiteral?: number[] }
type Record = Omit<Draft, 'files'> & { updated: number; title: string; count: number }
const index = new Map<string, Record>()
const pending = new Set<Promise<void>>()
let db: IDBDatabase | undefined
export const draftKey = (cwd: string, id: string) => JSON.stringify([normalize(cwd), id])

function request<T>(req: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

// Keep image data out of the startup index and out of transactions on text edits.
export async function loadDrafts() {
  if (db) return
  const open = indexedDB.open('ccg-local-drafts', 1)
  open.onupgradeneeded = () => {
    open.result.createObjectStore('drafts')
    open.result.createObjectStore('files')
  }
  db = await request(open)
  const rows: Record[] = await request(db.transaction('drafts').objectStore('drafts').getAll())
  for (const row of rows) index.set(draftKey(row.cwd, row.id), row)
}

export function draftSessions(): Session[] {
  return [...index.values()].map(({ id, cwd, updated, title }) => ({ id, cwd, updated, title }))
}
export function lastDraft() {
  return index.get(localStorage.getItem('cf:currentDraft') || '')
}
let activeKey: string | undefined
export function rememberActive(key: string) {
  if (activeKey === key) return
  if (key) localStorage.setItem('cf:currentDraft', key)
  else localStorage.removeItem('cf:currentDraft')
  activeKey = key
}

export async function readDraft(cwd: string, id: string): Promise<Draft | undefined> {
  const key = draftKey(cwd, id)
  const row = index.get(key)
  if (!row || !db) return
  const files: Attachment[] = row.count
    ? await request(db.transaction('files').objectStore('files').get(key))
    : []
  if (!Array.isArray(files) || files.length !== row.count)
    throw new Error('Draft attachments unavailable')
  return {
    cwd,
    id,
    text: row.text,
    side: row.side,
    files,
    literal: row.literal,
    sideLiteral: row.sideLiteral,
  }
}

export function draftRecord(d: Draft, title: string, updated: number): Record | undefined {
  const { cwd, id, text, side, files } = d
  if (!cwd || !id || !(text || side || files.length)) return
  return {
    cwd,
    id,
    text,
    side,
    literal: d.literal,
    sideLiteral: d.sideLiteral,
    count: files.length,
    updated,
    title: title || (promptLabel(text, files).trim() || files[0]?.name || side.trim()).slice(0, 72),
  }
}

export function storeDraft(d: Draft, title: string, previous: string, filesChanged: boolean) {
  const key = draftKey(d.cwd, d.id)
  const row = draftRecord(d, title, Date.now())
  if (!db || (!row && !index.has(previous) && !index.has(key))) return
  const tx = db.transaction(['drafts', 'files'], 'readwrite')
  const records = tx.objectStore('drafts')
  const files = tx.objectStore('files')
  if (previous && previous !== key) {
    records.delete(previous)
    files.delete(previous)
    index.delete(previous)
  }
  if (row) {
    records.put(row, key)
    if (filesChanged || previous !== key) {
      if (row.count) files.put(d.files, key)
      else files.delete(key)
    }
    index.set(key, row)
  } else {
    records.delete(key)
    files.delete(key)
    index.delete(key)
  }
  const result = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
  })
  pending.add(result)
  return result.finally(() => pending.delete(result))
}

export async function flushDrafts() {
  await Promise.allSettled([...pending])
}
export function sameFiles(a: Attachment[], b: Attachment[]) {
  return (
    a.length === b.length &&
    a.every(
      (file, i) =>
        file.data === b[i].data &&
        file.path === b[i].path &&
        file.name === b[i].name &&
        file.originalName === b[i].originalName,
    )
  )
}
