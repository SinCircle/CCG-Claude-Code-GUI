const types: [RegExp, string, string][] = [
  [/^mindmap$/i, '思维导图', 'Mind map'],
  [/^(?:flowchart|graph)\s+(?:LR|RL|TD|TB|BT)\b/i, '流程图', 'Flowchart'],
  [/^sequenceDiagram$/i, '时序图', 'Sequence diagram'],
  [/^stateDiagram(?:-v2)?$/i, '状态图', 'State diagram'],
  [/^classDiagram$/i, '类图', 'Class diagram'],
  [/^erDiagram$/i, '实体关系图', 'Entity relationship diagram'],
]

export function diagramTitle(source: string, zh: boolean) {
  if (
    !source ||
    source.length > 8192 ||
    /%%\{|^\s*(?:click|classDef|style|linkStyle)\s|@import|url\s*\(/im.test(source)
  )
    return
  const lines = source.trim().split(/\r?\n/)
  if (lines.length > 120 || lines.some((line) => line.length > 512)) return
  const first = lines[0].trim()
  if (lines.length < 2 && !first.includes(';')) return
  return types.find(([pattern]) => pattern.test(first))?.[zh ? 1 : 2]
}

// Serialize layout off the UI thread. Bound both work per diagram and idle
// memory when a chat with many past diagrams is opened, closed or replaced.
let worker: Worker | undefined
let idle: number | undefined
let tail = Promise.resolve()
function stop() {
  worker?.terminate()
  worker = undefined
}
export function renderDiagram(source: string, signal: AbortSignal) {
  const task = tail.then(() => {
    if (signal.aborted) return ''
    clearTimeout(idle)
    const current = (worker ??= new Worker(new URL('./diagram.worker.ts', import.meta.url), {
      type: 'module',
    }))
    return new Promise<string>((resolve) => {
      const cancel = () => {
        stop()
        finish('')
      }
      const timeout = window.setTimeout(cancel, 6000)
      function finish(svg: string) {
        clearTimeout(timeout)
        signal.removeEventListener('abort', cancel)
        current.onmessage = current.onerror = null
        if (worker) idle = window.setTimeout(stop, 15000)
        resolve(svg)
      }
      current.onmessage = (event) => finish(event.data)
      current.onerror = cancel
      signal.addEventListener('abort', cancel, { once: true })
      current.postMessage(source)
    })
  })
  tail = task.then(
    () => {},
    () => {},
  )
  return task
}

// Use the desktop's actual theme, including OS changes. The result is an
// inert image, never markup inserted into the chat document.
export function diagramImage(svg: string) {
  const style = getComputedStyle(document.documentElement)
  // The production CSS minifier quotes family names with double quotes.
  // Keep those in a stylesheet, outside XML attributes and diagram labels.
  const palette = ['panel', 'ink', 'muted', 'accent', 'hover', 'line', 'sans', 'mono']
    .map((key) => '--ccg-' + key + ':' + style.getPropertyValue('--' + key).trim())
    .join(';')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
  const tinted = svg.replace('>', () => '><style>svg{' + palette + '}</style>')
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(tinted)
}
