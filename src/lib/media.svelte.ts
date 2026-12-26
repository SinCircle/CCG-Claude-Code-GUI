import { convertFileSrc, invoke } from '@tauri-apps/api/core'
import { mediaKind } from './documentTypes'

type Lease = { path: string; id: string }
const tracks = new Set<Track>()

function release(id: string) {
  void invoke('release_media', { id }).catch(() => {})
}

export function mediaTime(seconds: number) {
  const n = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0
  const two = (v: number) => String(v).padStart(2, '0')
  const minutes = Math.floor(n / 60)
  return (
    (minutes >= 60 ? Math.floor(minutes / 60) + ':' + two(minutes % 60) : minutes) + ':' + two(n % 60)
  )
}

// The playback owner lives above the keyed chat. Both the dialog and the
// transcript move the same video element, preserving its decoder and position.
class Player {
  active = $state.raw<Track>()
  view = $state.raw<Track>()
  parking?: HTMLElement
  volume = $state(1)
  muted = $state(false)
  private intent = 0

  async open(cwd: string, path: string, current: () => boolean) {
    const intent = ++this.intent
    const track = await prepare(cwd, path, false, () => current() && intent === this.intent)
    if (!track) return
    if (track.video) this.expand(track)
    else track.toggle()
  }

  select(track: Track) {
    ++this.intent
    const previous = this.active
    if (previous === track) return
    previous?.element.pause()
    this.active = track
    previous?.releaseIfUnused()
  }

  expand(track: Track) {
    ++this.intent
    if (this.active !== track) this.active?.element.pause()
    const old = this.view
    this.view = track
    old?.releaseIfUnused()
  }

  collapse() {
    const old = this.view
    this.view = undefined
    old?.releaseIfUnused()
  }

  stop() {
    ++this.intent
    const track = this.active
    if (!track) return
    track.element.pause()
    track.seek(0)
    this.active = undefined
    track.releaseIfUnused()
  }

  sound(level: number, muted = level === 0) {
    this.volume = level
    this.muted = muted
    if (this.active) this.active.setVolume()
  }
}

export const player = new Player()

export class Track {
  readonly element: HTMLMediaElement
  readonly video: boolean
  readonly path: string
  readonly id: string
  embedded = false
  private inline?: HTMLElement
  private fullscreen?: HTMLElement
  time = $state(0)
  duration = $state(0)
  ratio = $state(16 / 9)
  playing = $state(false)
  waiting = $state(false)
  failed = $state(false)

  constructor({ path, id }: Lease) {
    this.path = path
    this.id = id
    this.video = mediaKind(path) === 'video'
    const el = document.createElement(this.video ? 'video' : 'audio')
    this.element = el
    el.preload = 'metadata'
    if (el instanceof HTMLVideoElement) {
      el.playsInline = true
      el.disablePictureInPicture = true
    }
    el.onloadedmetadata = el.ondurationchange = () => {
      this.duration = Number.isFinite(el.duration) ? el.duration : 0
      if (el instanceof HTMLVideoElement && el.videoWidth && el.videoHeight)
        this.ratio = el.videoWidth / el.videoHeight
    }
    el.ontimeupdate = el.onseeked = () => (this.time = el.currentTime)
    el.onwaiting = () => (this.waiting = !el.paused)
    el.onplaying = el.onpause = () => {
      this.waiting = false
      this.playing = !el.paused
    }
    el.onplay = () => {
      if (el.paused) return
      if (player.active !== this) el.pause()
      else this.playing = true
    }
    el.onended = () => {
      if (el.ended && player.active === this) player.stop()
    }
    el.onerror = () => {
      this.failed = true
      this.waiting = this.playing = false
    }
    el.src = convertFileSrc(id, 'ccgmedia')
    tracks.add(this)
  }

  setVolume() {
    this.element.volume = player.volume
    this.element.muted = player.muted
  }

  toggle() {
    const el = this.element
    if (!el.paused) {
      el.pause()
      return
    }
    if (this.failed) return
    player.select(this)
    this.setVolume()
    this.waiting = true
    void el.play().catch((e) => {
      if (player.active !== this || e.name === 'AbortError') return
      this.waiting = this.playing = false
      if (e.name !== 'NotAllowedError') this.failed = true
    })
  }

  seek(seconds: number) {
    if (!this.duration) return
    this.time = this.element.currentTime = Math.max(0, Math.min(seconds, this.duration))
  }

  // Reattach before the browser's end-of-task pause check, even when the
  // original conversation or a folded process is removed from the DOM.
  private place() {
    if (!this.video) return
    const node = this.fullscreen ?? this.inline ?? player.parking
    if (node && node !== this.element.parentNode) node.append(this.element)
  }

  attach(node: HTMLElement, fullscreen: boolean) {
    const key = fullscreen ? 'fullscreen' : 'inline'
    this[key] = node
    this.place()
    return {
      destroy: () => {
        if (this[key] !== node) return
        this[key] = undefined
        if (tracks.has(this)) this.place()
      },
    }
  }

  releaseIfUnused() {
    if (this.embedded || player.active === this || player.view === this || !tracks.delete(this)) return
    this.element.pause()
    this.element.remove()
    this.element.removeAttribute('src')
    this.element.load()
    release(this.id)
  }
}

// Always let the native reader check permission first. A manually opened
// file outside this project must never grant an automatic preview access.
export async function prepare(cwd: string, path: string, inline: boolean, current: () => boolean) {
  const lease = await invoke<Lease>('prepare_media', { cwd, path, inline })
  if (!current()) {
    release(lease.id)
    return
  }
  // A second visible occurrence needs its own idle poster. Prefer the live
  // player when reopening the same file from a link or a restored chat.
  const existing = [player.active, ...tracks].find(
    (track) => track?.path === lease.path && (!inline || !track.embedded) && !track.failed,
  )
  if (existing) release(lease.id)
  const track = existing ?? new Track(lease)
  if (inline) track.embedded = true
  return track
}
