import type { Attachment, Lang } from './claude'
import type { DraftEdit, mentions, MentionPart } from './mentions'

type Editor = {
  view: ReturnType<typeof mentions>
  lang: Lang
  images?: Attachment[]
  apply: (edit: DraftEdit) => void
  suggest?: () => void
}

// The mirror is transparent to pointer events so the native textarea keeps
// selection, scrolling and IME input. Only a click on the same run edits it.
export function referenceEditor(area: HTMLTextAreaElement, editor: Editor) {
  const events = new AbortController()
  const { signal } = events
  let pressed: { part: MentionPart; x: number; y: number } | undefined

  function mirror() {
    return area.parentElement?.querySelector<HTMLElement>('.mirror')
  }
  function syncScroll() {
    const layer = mirror()
    if (layer) layer.scrollTop = area.scrollTop
  }
  function hit(event: MouseEvent) {
    if (!editor.view.files.length) return
    const layer = mirror()
    if (!layer) return
    for (const mark of layer.querySelectorAll('mark')) {
      // A wrapped label has several disjoint hit areas.
      for (const rect of mark.getClientRects()) {
        const { clientX: x, clientY: y } = event
        if (x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom) {
          const part = editor.view.files.find((p) => p.start === Number(mark.dataset.start))
          if (part) return { part, title: mark.title }
        }
      }
    }
  }
  function plain(part: MentionPart) {
    // A pasted bitmap has no text equivalent. Never discard its pixels.
    if (part.image) return editor.images?.[part.image - 1]?.path
    return part.quote?.text ?? part.href ?? (part.path && part.path + (part.suffix ?? ''))
  }
  function clear() {
    pressed = undefined
    area.title = ''
    area.style.removeProperty('cursor')
  }
  function hover(event: MouseEvent) {
    if (pressed && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 4)
      pressed = undefined
    if (event.buttons) return
    const target = hit(event)
    const editable = target && !area.readOnly && plain(target.part) !== undefined
    const hint = editor.lang === 'zh' ? '单击转为纯文本' : 'Click to convert to plain text'
    area.title = target ? target.title + (editable ? '\n' + hint : '') : ''
    area.style.cursor = editable ? 'pointer' : ''
  }
  function down(event: PointerEvent) {
    pressed = undefined
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    const part = hit(event)?.part
    if (part) pressed = { part, x: event.clientX, y: event.clientY }
  }
  function click(event: MouseEvent) {
    const part = pressed?.part
    pressed = undefined
    // WebView2 can retain the old selection through the entire click when
    // pressing inside selected text. Use the actual drag gesture instead.
    if (part && !area.readOnly && !event.defaultPrevented && hit(event)?.part === part) {
      const text = plain(part)
      if (text !== undefined) {
        clear()
        editor.apply(editor.view.replace(part.start, part.end, text, true))
        return
      }
    }
    const at = area.selectionStart
    if (at === area.selectionEnd) {
      const inside = editor.view.files.find((p) => p.start < at && p.end > at)
      if (inside) {
        const edge = at - inside.start < inside.end - at ? inside.start : inside.end
        area.setSelectionRange(edge, edge)
      }
    }
    editor.suggest?.()
  }
  area.addEventListener('pointerdown', down, { signal })
  area.addEventListener('mousemove', hover, { signal })
  area.addEventListener('click', click, { signal })
  area.addEventListener('mouseleave', clear, { signal })
  area.addEventListener('scroll', syncScroll, { signal })
  return {
    update(next: Editor) {
      if (next.view !== editor.view) clear()
      editor = next
      syncScroll()
    },
    destroy: () => events.abort(),
  }
}
