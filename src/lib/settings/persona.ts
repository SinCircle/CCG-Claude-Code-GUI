export type Builtin = 'claude' | 'deepseek'
export type Artwork = Builtin | Blob
export type Pictures = Builtin | Blob[]
export type Slot = 'still' | 'motion'
export type Persona = {
  id: string
  name: string
  still: Pictures
  motion: Pictures
}
export type Library = { persona?: string; groups?: Persona[] }

export const builtins: Persona[] = [
  { id: 'claude', name: 'Claude', still: 'claude', motion: 'claude' },
  { id: 'deepseek', name: 'DeepSeek', still: 'deepseek', motion: 'deepseek' },
]

export function selectedPersona({ persona, groups }: Library) {
  return builtins.find((p) => p.id === persona) ?? groups?.find((p) => p.id === persona) ?? builtins[0]
}

export function pick(pool: Pictures, seed = Math.random()): Artwork {
  return typeof pool === 'string' ? pool : pool[Math.floor(seed * pool.length)]
}

export function validName(name: string) {
  return !!name && name.length <= 40 && !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(name)
}

export function nameTaken(name: string, groups: Persona[], except?: string) {
  const same = (p: Persona) => p.id !== except && p.name.toLowerCase() === name.toLowerCase()
  return builtins.some(same) || groups.some(same)
}

export function nextName(name: string, groups: Persona[]) {
  if (!nameTaken(name, groups)) return name
  let i = 2
  let next: string
  do {
    const suffix = ' (' + i++ + ')'
    next = name.slice(0, 40 - suffix.length).trimEnd() + suffix
  } while (nameTaken(next, groups))
  return next
}

export const maxPictures = 12
const maxBytes = 8 * 1024 * 1024
export function checkBudget(group: Pick<Persona, Slot>) {
  let size = 0
  for (const pool of [group.still, group.motion]) {
    if (typeof pool === 'string') continue
    if (!pool.length || pool.length > maxPictures) throw Error('persona_count')
    for (const image of pool) size += image.size
  }
  if (size > maxBytes) throw Error('persona_size')
}

// Check the canvas size before handing compressed data to the decoder. Only
// locally decoded images ever enter the group, including on a theme import.
export async function preparePicture(file: Blob, slot: Slot, expectedType?: string): Promise<Blob> {
  if (file.size > maxBytes) throw Error('persona_size')
  const head = new DataView(await file.slice(0, 24).arrayBuffer())
  const signature = String.fromCharCode(...new Uint8Array(head.buffer))
  const png = signature.startsWith('\x89PNG\r\n\x1a\n') && signature.slice(12, 16) === 'IHDR'
  if (!(png || /^GIF8[79]a/.test(signature)) || head.byteLength < 24) throw Error('persona_image')
  const type = png ? 'image/png' : 'image/gif'
  if (expectedType && expectedType !== type) throw Error('persona_image')
  const width = png ? head.getUint32(16) : head.getUint16(6, true)
  const height = png ? head.getUint32(20) : head.getUint16(8, true)
  if (!width || !height || width > 2048 || height > 2048) throw Error('persona_image')
  // Drop File.name, absolute paths and the OS-provided MIME type.
  const data = await file.arrayBuffer()
  const blob = new Blob([data], { type })
  try {
    const decoder = new ImageDecoder({ data, type })
    try {
      await decoder.tracks.ready
      const frames = decoder.tracks.selectedTrack?.frameCount ?? 0
      if (!frames || frames > 600 || width * height * frames > 80_000_000) throw Error()
      const { image } = await decoder.decode()
      try {
        // A GIF or APNG in the still slot must stay still, including when
        // the system requests reduced motion. Fit it without stretching.
        if (slot === 'motion' || (png && frames === 1)) return blob
        const scale = Math.min(1, 512 / Math.max(width, height))
        const canvas = new OffscreenCanvas(
          Math.max(1, Math.round(width * scale)),
          Math.max(1, Math.round(height * scale)),
        )
        canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
        return await canvas.convertToBlob()
      } finally {
        image.close()
      }
    } finally {
      decoder.close()
    }
  } catch {
    throw Error('persona_image')
  }
}

export function dataURL(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(Error('picture'))
    reader.readAsDataURL(blob)
  })
}

async function encode(group: Persona) {
  const pool = (value: Pictures) => (typeof value === 'string' ? value : Promise.all(value.map(dataURL)))
  return JSON.stringify({
    name: group.name,
    still: await pool(group.still),
    motion: await pool(group.motion),
  }).replaceAll('*', '\\u002a')
}

// This final comment travels with the theme. Never export unrelated groups,
// local identifiers, file names or the random sample currently on screen.
export const personaPrefix = '/* @ccg-persona 1 '
export async function packPersona(library: Library) {
  const group = selectedPersona(library)
  const json = builtins.includes(group) ? JSON.stringify(group.id) : await encode(group)
  return personaPrefix + json + ' */'
}

async function readPool(input: unknown, slot: Slot): Promise<Pictures> {
  if (input === 'claude' || input === 'deepseek') return input
  if (!Array.isArray(input) || !input.length || input.length > maxPictures) throw Error('persona_count')
  const pool: Blob[] = []
  for (const url of input) {
    const match =
      typeof url === 'string' && /^data:(image\/(?:gif|png));base64,([A-Za-z0-9+/]+={0,2})$/.exec(url)
    if (!match || match[2].length % 4) throw Error('persona_image')
    if (match[2].length > Math.ceil(maxBytes / 3) * 4) throw Error('persona_size')
    const decoded = atob(match[2])
    const bytes = new Uint8Array(decoded.length)
    for (let i = 0; i < bytes.length; i++) bytes[i] = decoded.charCodeAt(i)
    const image = await preparePicture(new Blob([bytes]), slot, match[1])
    pool.push(image)
  }
  return pool
}

export async function unpackPersona(json: string, groups: Persona[]): Promise<Library> {
  const parsed = JSON.parse(json)
  if (parsed === 'claude' || parsed === 'deepseek') return { persona: parsed, groups }
  const name = typeof parsed?.name === 'string' ? parsed.name.trim() : ''
  if (!validName(name)) throw Error('persona_name')
  const group = {
    id: crypto.randomUUID(),
    name,
    still: await readPool(parsed.still, 'still'),
    motion: await readPool(parsed.motion, 'motion'),
  }
  checkBudget(group)
  // Reimporting a shared theme should not duplicate a group or replace an
  // independently edited local preset with the same name.
  if (nameTaken(name, groups)) {
    const incoming = await encode(group)
    for (const other of groups) {
      const suffix = / \(\d+\)$/.exec(other.name)?.[0]
      if (
        other.name !== name &&
        (!suffix || other.name !== name.slice(0, 40 - suffix.length).trimEnd() + suffix)
      )
        continue
      if ((await encode({ ...other, name })) === incoming) return { persona: other.id, groups }
    }
    group.name = nextName(name, groups)
  }
  return { persona: group.id, groups: [...groups, group] }
}
