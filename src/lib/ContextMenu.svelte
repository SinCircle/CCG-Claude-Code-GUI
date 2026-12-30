<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { surface } from './motion'
  import {
    Archive,
    ArchiveRestore,
    ExternalLink,
    FileText,
    Download,
    ClipboardPaste,
    CodeXml,
    Copy,
    FolderOpen,
    Image as ImageIcon,
    Link2,
    MessageSquare,
    Pencil,
    Pin,
    PinOff,
    Quote,
    Redo2,
    Scissors,
    Search,
    Settings2,
    SquareDashed,
    SquarePen,
    TextQuote,
    Trash2,
    Undo2,
  } from 'lucide-svelte'
  import { ui, t } from './session.svelte'
  import ChatDetails from './ChatDetails.svelte'
  import type { Session } from './claude'
  let editingChat = $state.raw<Session>()
  import {
    archivedSessions,
    isSavedSession,
    pinnedSessions,
    setArchived,
    setPinned,
  } from './historyPreferences'
  import { canOpenDocument, isDirectoryPath, opensExternally } from './documentTypes'
  import { basename } from './claude'
  import { copyImage, editingActions, menuAxis, menuIndex, textField } from './context-menu'
  import { imageFilePath, zoomImage } from './inlineImages'

  import { currentComposer, dropInto } from './composerDrop'
  import { quoteSource } from './quoteSource'

  type Item = {
    id: string
    icon: typeof Copy
    label: string
    run: () => unknown
    shortcut?: string
    disabled?: boolean
    divider?: boolean
  }
  type Popup = {
    items: Item[]
    target: Element
    x: number
    y: number
    keyboard: boolean
    restore: () => void
  }
  let popup = $state.raw<Popup>()
  let node: HTMLElement
  let index = $state(-1)

  function close(restore = false) {
    const menu = popup
    popup = undefined
    if (restore) menu?.restore()
  }

  async function activate(item: Item) {
    if (!popup || item.disabled) return
    const { target } = popup
    close(true)
    if (!target.isConnected) return
    try {
      await item.run()
    } catch (error) {
      if (item.id === 'paste')
        ui.app.fail(t('无法读取剪贴板，请按 Ctrl+V 粘贴。', 'Use Ctrl+V to paste from the clipboard.'))
      else if (item.id === 'cut' || item.id.startsWith('copy'))
        ui.app.fail(t('无法写入剪贴板。', 'Unable to copy to the clipboard.'))
      else ui.app.fail(error)
    }
  }

  async function searchChats() {
    const app = ui.app
    if (!app.historyOpen) app.history(app.view === 'history' ? app.scope : '')
    await tick()
    const search = document.querySelector<HTMLInputElement>('.history .searchbox input')
    search?.focus()
    search?.select()
  }

  function open(target: Element, x: number, y: number, keyboard = false) {
    const app = ui.app
    const items: Item[] = []
    function add(
      id: string,
      icon: typeof Copy,
      label: string,
      run: Item['run'],
      shortcut = '',
      disabled = false,
      divider = false,
    ) {
      items.push({ id, icon, label, run, shortcut, disabled, divider: divider && !!items.length })
    }
    const write = (text: string) => () => navigator.clipboard.writeText(text)
    const reveal = (path: string) =>
      add('reveal-file', FolderOpen, t('在资源管理器中显示', 'Show in Explorer'), () =>
        app.revealDocument(path),
      )
    const previous = document.activeElement
    let restore = () => {
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus({ preventScroll: true })
    }
    // Listen in the bubble phase, after xterm has populated its copy buffer.
    const terminal = target.closest('.xterm')
    const field = terminal?.querySelector('textarea') || textField(target)
    const link = target.closest<HTMLElement>('[data-file-path]')?.dataset
    const path = link?.filePath
    const directory = path && (isDirectoryPath(path) || link.directory === 'true')
    const copyFile = (file: string) =>
      add(
        'copy-file',
        Copy,
        t('复制文件', 'Copy file'),
        () => app.transferFile('copy_file', file),
        '',
        false,
        true,
      )
    const selection = window.getSelection()
    const selected =
      !field &&
      selection?.rangeCount &&
      !selection.isCollapsed &&
      selection.getRangeAt(0).intersectsNode(target)
        ? selection
        : null
    if (selected) {
      const range = selected.getRangeAt(0).cloneRange()
      const text = selected.toString()
      if (text) {
        const composer = currentComposer()
        const editor = composer?.querySelector('textarea')
        if (
          text.trim() &&
          target.closest(
            '.timeline, .side-chat .log, .agents .detail > .answer, .agents .detail .prompt',
          ) &&
          composer &&
          editor &&
          !editor.closest('[inert]') &&
          !editor.readOnly
        ) {
          const source = quoteSource(range)
          if (source) add('quote', Quote, t('引用', 'Quote'), () => dropInto(composer, { source, text }))
        }
        add('copy', Copy, t('复制', 'Copy'), write(text), 'Ctrl+C')
        const focus = restore
        restore = () => {
          focus()
          if (range.commonAncestorContainer.isConnected) {
            selected.removeAllRanges()
            selected.addRange(range)
          }
        }
      }
    }
    // An inline image reference selects its label on right-click. Keep
    // the bitmap available alongside copying or quoting that selection.
    if (!field) {
      const chartCopy = target.closest('.preview')?.querySelector<HTMLButtonElement>('[data-copy-image]')
      if (chartCopy)
        add('copy-image', ImageIcon, t('复制为图片', 'Copy as image'), () => chartCopy.click())
      const image =
        target.closest<HTMLCanvasElement>('.sheet > canvas') ??
        target.closest<HTMLImageElement>('.image-viewer img') ??
        zoomImage(target)
      if (image && !chartCopy) {
        const label =
          image instanceof HTMLCanvasElement
            ? t('复制此页为图片', 'Copy page as image')
            : t('复制图片', 'Copy image')
        add('copy-image', ImageIcon, label, () => copyImage(image))
        if (image instanceof HTMLImageElement && (!path || selected)) {
          const source = imageFilePath(image)
          if (source) {
            reveal(source)
            if (!path) copyFile(source)
          }
        }
      }
    }
    if (path && selected && !directory) copyFile(path)
    if (path && !selected) {
      if (directory) {
        add('open-folder', FolderOpen, t('在资源管理器中打开', 'Open in Explorer'), () =>
          app.openDocument(path),
        )
      } else if (!opensExternally(path)) {
        add('preview-file', FileText, t('在侧栏预览', 'Preview in side panel'), () =>
          app.openDocument(path, Number(link.fileLine) || undefined),
        )
      }
      if (canOpenDocument(path)) {
        add('open-default', ExternalLink, t('用默认应用打开', 'Open with default app'), () =>
          app.openExternal(path),
        )
      }
      if (!directory) {
        reveal(path)
        copyFile(path)
      }
      add(
        'copy-filename',
        TextQuote,
        directory ? t('复制文件夹名', 'Copy folder name') : t('复制文件名', 'Copy file name'),
        write(basename(path)),
        '',
        false,
        !!directory,
      )
    } else if (field) {
      const actions = editingActions(field, !!terminal)
      restore = actions.restore
      const writable = !field.readOnly
      if (writable && !terminal) {
        add(
          'undo',
          Undo2,
          t('撤销', 'Undo'),
          () => document.execCommand('undo'),
          'Ctrl+Z',
          !document.queryCommandEnabled('undo'),
        )
        add(
          'redo',
          Redo2,
          t('重做', 'Redo'),
          () => document.execCommand('redo'),
          'Ctrl+Y',
          !document.queryCommandEnabled('redo'),
        )
        add('cut', Scissors, t('剪切', 'Cut'), actions.cut, 'Ctrl+X', !actions.selection, true)
      }
      add(
        'copy',
        Copy,
        t('复制', 'Copy'),
        write(actions.selection),
        terminal ? '' : 'Ctrl+C',
        !actions.selection,
      )
      if (writable) add('paste', ClipboardPaste, t('粘贴', 'Paste'), actions.paste, 'Ctrl+V')
      if (!terminal)
        add(
          'select-all',
          SquareDashed,
          t('全选', 'Select all'),
          () => field.select(),
          'Ctrl+A',
          !field.value,
          true,
        )
    } else {
      const link = target.closest<HTMLAnchorElement>('a[href]')
      if (link) add('copy-link', Link2, t('复制链接', 'Copy link'), write(link.href))
      const snippet = target
        .closest('.snippet')
        ?.querySelector<HTMLButtonElement>('.snippet-title button')
      // Delegate to the existing copy control. Tool output may only render
      // the first part of the text, and code blocks can include line numbers.
      const block = target
        .closest('[data-copy-block]')
        ?.querySelector<HTMLButtonElement>('button[data-copy]')
      if (snippet) add('copy-code', CodeXml, t('复制代码', 'Copy code'), () => snippet.click())
      else if (block) add('copy-content', Copy, t('复制内容', 'Copy content'), () => block.click())
      else {
        const text = target.closest('pre, code, .tool-row .detail')?.textContent
        if (text) add('copy-content', Copy, t('复制内容', 'Copy content'), write(text))
      }
      const message = target.closest(
        '.timeline article, .side-chat .answer, .side-chat .question, .agents .detail > .answer, .agents .detail .prompt',
      )
      const copy = message?.querySelector<HTMLButtonElement>('button[data-copy]')
      const edit = message?.querySelector<HTMLButtonElement>(':scope > .actions .edit-message')
      if (copy) add('copy-message', TextQuote, t('复制消息', 'Copy message'), () => copy.click())
      else if (message?.matches('.question, .prompt'))
        add('copy-message', TextQuote, t('复制消息', 'Copy message'), write(message.textContent || ''))
      if (edit && !edit.disabled)
        add('edit-message', Pencil, t('编辑消息', 'Edit message'), () => edit.click())

      if (!items.length) {
        const text = target.closest<HTMLElement>(
          '.toast > div, .timeline .notice, .prose > *',
        )?.innerText
        if (text) add('copy', Copy, t('复制', 'Copy'), write(text))
      }

      const row =
        target.closest('.history .session')?.querySelector<HTMLButtonElement>('.main') ||
        target.closest<HTMLButtonElement>('.recent-item')
      const project = target.closest('.history .project')
      const folder =
        project?.querySelector<HTMLButtonElement>('.folder') ||
        target.closest<HTMLButtonElement>('.history .scope, .composer [data-menu=project]')
      // The CLI can assign an ID while preconnecting, before it saves a transcript.
      const id = row?.dataset.sessionId
      const saved = id && isSavedSession(id) ? app.allSessions.find((s) => s.id === id) : undefined
      const session = id ? app.sessions.find((s) => s.id === id) || saved : undefined
      const cwd = session?.cwd || folder?.title || row?.title.split('\n').at(-1)
      const archived = saved && archivedSessions.has(saved.id)
      if (row) {
        const title = session?.title || row.querySelector('.ellipsis')?.textContent || ''
        add(
          'resume',
          MessageSquare,
          t('恢复会话', 'Resume chat'),
          () => row.click(),
          '',
          row.disabled || app.loading,
        )
        if (session && isSavedSession(session.id) && !archived) {
          const pinned = pinnedSessions.has(session.id)
          add(
            pinned ? 'unpin' : 'pin',
            pinned ? PinOff : Pin,
            pinned ? t('取消置顶', 'Unpin chat') : t('置顶', 'Pin chat'),
            () => setPinned(session.id, !pinned),
          )
        }
        if (saved && session) {
          add('organize', Pencil, t('重命名与标签…', 'Rename and tag…'), () => {
            editingChat = session
          })
          add('export', Download, t('导出为 Markdown…', 'Export Markdown…'), () =>
            app.exportChat(session),
          )
        }
        add('copy-title', Copy, t('复制标题', 'Copy title'), write(title), '', !title)
      }
      if (cwd) {
        const create = project?.querySelector<HTMLButtonElement>('.create')
        add(
          'new-here',
          SquarePen,
          t('在此项目新建会话', 'New chat in project'),
          () => (create ? create.click() : app.enter(cwd)),
          '',
          app.loading,
          true,
        )
        add('explore', FolderOpen, t('在资源管理器中打开', 'Show in Explorer'), () =>
          app.exploreProject(cwd),
        )
        add('copy-path', Copy, t('复制项目路径', 'Copy project path'), write(cwd))
        if (project)
          add(
            'delete-project',
            Trash2,
            t('删除项目及全部会话…', 'Delete project and all chats…'),
            () => app.deleteProject(cwd),
            '',
            !app.canRemoveProject(cwd),
            true,
          )
      }
      if (saved) {
        add(
          archived ? 'unarchive' : 'archive',
          archived ? ArchiveRestore : Archive,
          archived ? t('取消归档', 'Unarchive chat') : t('归档会话', 'Archive chat'),
          () => setArchived(saved.id, !archived),
          '',
          false,
          true,
        )
        add(
          'delete-session',
          Trash2,
          t('删除会话…', 'Delete chat…'),
          () => app.deleteSession(saved),
          '',
          !app.canRemoveSession(saved.id),
        )
      }
      if (!items.length && !app.panel && app.view !== 'native') {
        add('new', SquarePen, t('新会话', 'New chat'), () => app.newChat(), 'Ctrl+N', app.loading)
        add('search', Search, t('搜索会话', 'Search chats'), searchChats, 'Ctrl+K')
        add(
          'settings',
          Settings2,
          t('设置', 'Settings'),
          () => app.show('settings'),
          'Ctrl+,',
          false,
          true,
        )
      }
    }
    index = -1
    popup = items.length ? { items, target, x, y, keyboard, restore } : undefined
  }

  function highlight(next: number) {
    index = next
    const current = node?.querySelectorAll<HTMLButtonElement>('button')[index]
    if (!current) return
    current.focus({ preventScroll: true })
    current.scrollIntoView({ block: 'nearest' })
  }

  function position(element: HTMLElement, menu: Popup) {
    node = element
    // A modal dialog makes its siblings inert. Put the menu inside the
    // current modal and use the top layer to avoid its overflow clipping.
    menu.target.closest('dialog[open]')?.append(element)
    if (typeof element.showPopover === 'function') {
      element.popover = 'manual'
      element.showPopover()
    }
    const x = menuAxis(menu.x, element.offsetWidth, innerWidth)
    const y = menuAxis(menu.y, element.offsetHeight, innerHeight)
    element.style.left = x + 'px'
    element.style.top = y + 'px'
    if (menu.keyboard) highlight(menuIndex(menu.items, -1, 'Home'))
    return { destroy: () => element.remove() }
  }

  function context(event: MouseEvent) {
    if (event.defaultPrevented) return
    event.preventDefault()
    const target = event.target
    if (!(target instanceof Element) || (popup && node?.contains(target))) return
    open(target, event.clientX, event.clientY)
  }

  function keydown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
    const target = event.target
    const { key } = event
    if (!popup) {
      if (
        (key === 'ContextMenu' || (key === 'F10' && event.shiftKey)) &&
        target instanceof Element &&
        !target.closest('.xterm')
      ) {
        event.preventDefault()
        const rect = target.getBoundingClientRect()
        open(target, rect.left + 12, rect.bottom, true)
      }
      return
    }
    event.preventDefault()
    event.stopImmediatePropagation()
    if (key === 'Escape' || key === 'Tab') close(true)
    else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) {
      highlight(menuIndex(popup.items, index, key))
    } else if ((key === 'Enter' || key === ' ') && popup.items[index]) {
      void activate(popup.items[index])
    } else if (event.ctrlKey && !event.altKey && !event.shiftKey) {
      const item = popup.items.find((i) => i.shortcut === 'Ctrl+' + key.toUpperCase())
      if (item) void activate(item)
    }
  }

  function pointer(event: Event) {
    if (!popup) return
    if (node?.contains(event.target as Node)) {
      if (event.type === 'pointerdown') event.stopPropagation()
      return
    }
    close()
  }

  function preserve(event: MouseEvent) {
    const target = event.target
    if (!(target instanceof Element)) return
    if (popup && node?.contains(target)) {
      if (target.closest('button')) event.preventDefault()
    } else if (event.button === 2 && !target.closest('.xterm')) {
      const field = textField(target)
      if (field && field === document.activeElement && field.selectionStart !== field.selectionEnd)
        event.preventDefault()
    }
  }

  onMount(() => {
    const controller = new AbortController()
    const signal = controller.signal
    const capture = { capture: true, signal }
    window.addEventListener('contextmenu', context, { signal })
    window.addEventListener('keydown', keydown, capture)
    window.addEventListener('pointerdown', pointer, capture)
    window.addEventListener('focusin', pointer, capture)
    window.addEventListener('mousedown', preserve, capture)
    window.addEventListener('wheel', pointer, capture)
    window.addEventListener('blur', () => close(), { signal })
    window.addEventListener('resize', () => close(true), { signal })
    return () => controller.abort()
  })
</script>

{#if editingChat}<ChatDetails session={editingChat} close={() => (editingChat = undefined)} />{/if}

{#if popup}
  {#key popup}
    <div
      class="context-menu"
      role="menu"
      aria-label={t('快捷菜单', 'Context menu')}
      use:position={popup}
      transition:surface|global={'context'}
    >
      {#each popup.items as item, i (item.id)}
        {#if item.divider}<div class="divider" role="separator"></div>{/if}
        <button
          type="button"
          role="menuitem"
          tabindex="-1"
          data-action={item.id}
          disabled={item.disabled}
          class:current={index === i}
          onpointermove={() => {
            if (index !== i) index = item.disabled ? -1 : i
          }}
          onclick={() => activate(item)}
        >
          <item.icon size={15} /><span class="ellipsis">{item.label}</span>
          {#if item.shortcut}<kbd>{item.shortcut}</kbd>{/if}
        </button>
      {/each}
    </div>
  {/key}
{/if}

<style>
  .context-menu {
    position: fixed;
    inset: auto;
    z-index: 1000;
    margin: 0;
    padding: 4px;
    border: 1px solid var(--line);
    border-radius: 12px;
    color: var(--ink);
    background: var(--panel);
    box-shadow: var(--menu-shadow);
    width: max-content;
    min-width: min(184px, calc(100vw - 14px));
    max-width: calc(100vw - 14px);
    max-height: calc(100vh - 14px);
    overflow: auto;
    overscroll-behavior: contain;
    user-select: none;
  }
  button {
    display: flex;
    width: 100%;
    min-height: 30px;
    padding: 5px 9px;
    border-radius: 7px;
    font-size: 13px;
    text-align: left;
    justify-content: flex-start;
    gap: 9px;
    transition: none;
  }
  button :global(svg) {
    color: var(--muted);
  }
  button:hover {
    background: transparent;
  }
  button.current {
    background: var(--hover);
  }
  button.current[data-action^='delete-'],
  button.current[data-action^='delete-'] :global(svg) {
    color: var(--red);
  }
  button:focus-visible {
    outline: none;
  }
  button:disabled {
    opacity: 0.43;
  }
  kbd {
    font-size: 11.5px;
    border: none;
    padding: 0 0 0 15px;
    margin-left: auto;
  }
  .divider {
    height: 1px;
    margin: 4px 7px;
    background: var(--line);
  }
  @media (forced-colors: active) {
    button.current {
      outline: 1px solid Highlight;
      outline-offset: -2px;
    }
  }
</style>
