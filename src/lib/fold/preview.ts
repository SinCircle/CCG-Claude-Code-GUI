import { basename } from '../claude'
import { changeLines, fileTarget, toolInput } from './detail'
import type { Action, Lang } from './feed'
import { imageExtension, localFile } from './fileLinks'
export { fileTitle as previewTitle } from './detail'

export function previewFile(item: Action, cwd: string, input = toolInput(item)) {
  const path = fileTarget(item, input)
  if (!path) return
  const name = basename(path)
  if (!cwd || /^(?:[a-z]:|[\\/~])/i.test(path)) return { name, path }
  const separator = cwd.includes('\\') ? '\\' : '/'
  const base = cwd.replace(/[\\/]+$/, '')
  return { name, path: base + separator + path.replace(/[\\/]/g, separator) }
}

// Never read ahead of Claude Code's permission decision or show a denied image.
export function readImageFile(item: Action, cwd: string) {
  if (item.role !== 'tool' || item.name !== 'Read' || !item.done || item.error) return
  const file = previewFile(item, cwd)
  if (file && imageExtension.test(file.name) && localFile(file.path)) return file
}

// The status owns the destination. The diff only needs its lines and hidden count.
export function writePreview(item: Action, cwd: string, input = toolInput(item)) {
  const lines = changeLines(item, input)
  return {
    file: previewFile(item, cwd, input),
    lines,
    hidden: Math.max(0, (item.writeTail?.dropped ?? 0) + lines.length - 7),
  }
}

export function previewCount(hidden: number, lang: Lang) {
  return lang === 'zh' ? '另有 ' + hidden + ' 行' : hidden + ' more lines'
}
