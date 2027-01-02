import { invoke, isTauri } from '@tauri-apps/api/core'
import deepseek from '../deepseek/logo.svg'
import { pick, type Pictures, type Artwork } from './persona'

// Windows needs a square raster, even for a wide logo. Never send an image
// file or path to the native host. An empty buffer restores CCG's own icon.
async function pixels(art: Artwork) {
  if (art === 'claude') return new Uint8Array()
  const image = new Image()
  const url = art === 'deepseek' ? deepseek : URL.createObjectURL(art)
  try {
    image.src = url
    await image.decode()
    const ctx = new OffscreenCanvas(96, 96).getContext('2d')!
    const scale = 96 / Math.max(image.naturalWidth, image.naturalHeight)
    const w = image.naturalWidth * scale,
      h = image.naturalHeight * scale
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, (96 - w) / 2, (96 - h) / 2, w, h)
    return new Uint8Array(ctx.getImageData(0, 0, 96, 96).data.buffer)
  } finally {
    if (art instanceof Blob) URL.revokeObjectURL(url)
  }
}

let revision = 0
export function syncDesktopMark(still: Pictures) {
  if (!isTauri()) return
  const request = ++revision
  void pixels(pick(still))
    .then((rgba) => {
      if (revision === request) return invoke('set_persona_icon', rgba)
    })
    .catch((error) => console.warn('CCG desktop icon', error))
}
