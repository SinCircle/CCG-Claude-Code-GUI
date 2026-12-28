import { basename, normalize } from './claude'
import type { Preview } from './documentTypes'

// A tab keeps its identity through a new link to the same file, including
// when that link has a different spelling or points to another line.
export class DocumentTab {
  readonly id: string
  readonly path: string
  readonly key: string
  request = $state.raw<{ seq: number; line?: number; initial?: Preview }>({ seq: 0 })

  constructor(
    readonly order: number,
    preview: Preview,
    line?: number,
  ) {
    this.id = 'document-' + order
    this.path = preview.path
    this.key = normalize(preview.path)
    this.request = { seq: order, line, initial: preview }
  }

  // The first read also decides whether the file is previewable. Only the
  // viewer consumes these bytes. A remount or reload must read it afresh.
  takePreview() {
    const preview = this.request.initial
    delete this.request.initial
    return preview
  }
}

// Use the shortest distinguishing parent suffix for matching filenames.
export function documentFolders(tabs: DocumentTab[]) {
  const groups = new Map<string, DocumentTab[]>()
  for (const tab of tabs) {
    const name = basename(tab.key)
    const group = groups.get(name) ?? []
    group.push(tab)
    groups.set(name, group)
  }
  const folders = new Map<DocumentTab, string>()
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const paths = group.map((tab) => tab.path.split(/[\\/]/).slice(0, -1))
    for (const [i, parts] of paths.entries()) {
      let depth = 1
      while (
        depth < parts.length &&
        paths.some(
          (other, j) =>
            j !== i &&
            normalize(other.slice(-depth).join('/')) === normalize(parts.slice(-depth).join('/')),
        )
      )
        depth++
      folders.set(group[i], parts.slice(-depth).join('/'))
    }
  }
  return folders
}
