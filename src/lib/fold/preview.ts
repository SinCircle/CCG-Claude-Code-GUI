import { basename } from '../claude'
import { changeLines, fileTarget, toolInput } from './detail'
import type { Action, Lang } from './feed'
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
