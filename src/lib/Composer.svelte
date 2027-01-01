<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { open } from '@tauri-apps/plugin-dialog'
  import { invoke } from '@tauri-apps/api/core'
  import { quoteMention } from './referenceTokens'
  import { quotePaste } from './quotePaste'
  import { fileInput } from './fileInput'
  import { composerDrop, type ComposerItem } from './composerDrop'
  import {
    Plus,
    Play,
    ArrowUp,
    ChevronDown,
    ChevronRight,
    Folder,
    FolderPlus,
    GitFork,
    Shield,
    FilePenLine,
    ListChecks,
    LoaderCircle,
    Bot,
    CircleSlash,
    ShieldOff,
    Square,
    Paperclip,
    X,
    FolderOpen,
    Check,
    ArrowUpToLine,
    History,
    Files,
    Command,
  } from 'lucide-svelte'
  import { ui, t } from './session.svelte'
  const app = $derived(ui.app)
  let { oncancel }: { oncancel: () => void } = $props()
  import Segmented from './Segmented.svelte'
  import ContextMeter from './ContextMeter.svelte'
  import { disclose, surface } from './motion'
  import { anchorMenu } from './anchorMenu'
  import {
    basename,
    modelName,
    resolvedName,
    subtaskCommand,
    type Attachment,
    type Model,
    type Prompt,
    type Session,
  } from './claude'
  import { imageRef, orderImages } from './inlineImages'
  import { imageNames } from './imageNames'
  import References from './References.svelte'
  import ReferenceIcon from './ReferenceIcon.svelte'
  import ImageStrip from './ImageStrip.svelte'
  import { interruptKey, mainShortcut, plainEscape, PromptRecall } from './composer-keys'
  import { mentions, fileMention, mentionQuery, sessionMention } from './mentions'
  import { commandHints } from './commandHints'
  import { builtin, levels, permissions } from './actions'
  const permissionIcons: Record<string, typeof Shield> = {
    default: Shield,
    acceptEdits: FilePenLine,
    plan: ListChecks,
    auto: Bot,
    dontAsk: CircleSlash,
    bypassPermissions: ShieldOff,
  }
  const CurrentModeIcon = $derived(permissionIcons[app.permissionLabel] ?? Shield)
  let area: HTMLTextAreaElement, root: HTMLElement
  let menu = $state(''),
    cursor = $state(0)
  const projectMenu = $derived(menu === 'project' || menu === 'switch')
  const nestedProject = $derived(app.started && projectMenu)
  const menuAnchor = $derived(nestedProject ? 'more' : projectMenu ? 'project' : menu)
  let projectTrigger = $state<HTMLButtonElement>()
  let files = $state.raw<string[]>([])
  let filesPending = $state(false)
  let models = $derived(
    app.models
      .map((m) =>
        m.value === 'default' && app.configuredModel
          ? {
              ...m,
              resolvedModel:
                app.models.find((x) => x.value === app.configuredModel)?.resolvedModel ||
                app.configuredModel,
            }
          : m,
      )
      .filter(
        (m, _, list) =>
          m.value !== 'default' ||
          !list.some(
            (other) =>
              other.value !== 'default' &&
              !!m.resolvedModel &&
              (other.value === m.resolvedModel || other.resolvedModel === m.resolvedModel),
          ),
      ),
  )
  const active = $derived(
    models.find(
      (m) =>
        (m.resolvedModel === app.actualModel || m.value === app.actualModel) && m.value !== 'default',
    ) ||
      models.find((m) => m.resolvedModel === app.actualModel) ||
      models.find((m) => m.value === app.model),
  )
  const picking = $derived(models.find((m) => m.value === app.choice.model) ?? active)
  const efforts = $derived(
    picking?.supportsEffort === false
      ? []
      : picking?.supportedEffortLevels || ['low', 'medium', 'high', 'xhigh', 'max'],
  )
  function named(model: Model) {
    const { resolvedModel, displayName, value } = model
    if (value === 'default') return resolvedModel ? resolvedName(resolvedModel) : t('默认', 'Default')
    if (
      resolvedModel &&
      /^claude-[a-z]+-\d+-\d+/i.test(resolvedModel) &&
      displayName?.toLowerCase() === value.toLowerCase()
    )
      return resolvedName(resolvedModel)
    return displayName ? modelName(displayName) : resolvedName(resolvedModel || value)
  }
  const readyLabel = $derived(
    active && active.value !== 'default'
      ? named(active)
      : resolvedName(app.actualModel || app.meta.model || app.model || 'Claude Code'),
  )
  const readyEffort = $derived(app.effort || (active?.supportsEffort === false ? '' : app.actualEffort))
  const loading = $derived(app.settingUp || app.status !== 'ready')
  const modelLabel = $derived(
    loading
      ? app.toolbar?.model ||
          (app.settingUp ? t('正在初始化…', 'Setting up...') : t('选择模型', 'Model'))
      : readyLabel,
  )
  const effort = $derived(loading ? app.effort || app.toolbar?.effort || '' : readyEffort)
  const effortLabel = $derived(levels()[effort] || effort || '')
  const effortNote = $derived.by(() => {
    if (loading || app.configuring || !app.effort) return ''
    if (active?.supportsEffort === false)
      return t('当前模型不支持推理强度', 'This model does not support effort')
    if (!app.actualEffort)
      return t('Claude Code 未返回实际档位', 'Claude Code did not report an applied effort')
    if (app.actualEffort !== app.effort)
      return t('实际生效 ', 'Applied effort ') + (levels()[app.actualEffort] || app.actualEffort)
    return ''
  })
  $effect(() => {
    app.rememberToolbar(readyLabel, readyEffort)
  })
  const draftLocked = $derived(!!app.connectingSend || app.rewindPending)
  let reading = $state.raw<Promise<void>>()
  const canSend = $derived(!reading && !!(app.draft.text.trim() || app.draft.files.length))
  const delegating = $derived(!app.editing && subtaskCommand.test(app.draft.text.trimStart()))
  const delegateLabel = $derived(t('启动子代理', 'Start subagent'))
  let word = $state(''),
    position = $state(0)
  const recall = new PromptRecall(ui.app)
  let recalled: Prompt | undefined
  let escapeAt = -Infinity
  function cyclePermission() {
    if (app.configuring) return
    const order = ['default', 'acceptEdits', 'plan']
    word = ''
    changePermission(order[(order.indexOf(app.permissionLabel) + 1) % order.length])
  }
  function handleShortcut(e: KeyboardEvent) {
    if (app.approvals.length || !root || root.closest('[inert]')) return
    const escape = plainEscape(e)
    const cycle = e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'm'
    if (!escape) escapeAt = -Infinity
    if (
      menu &&
      !e.isComposing &&
      !e.defaultPrevented &&
      !app.panel &&
      e.target instanceof HTMLElement &&
      root.contains(e.target) &&
      e.target.closest('[data-menu], .floating')
    ) {
      const trigger = root.querySelector<HTMLButtonElement>('[data-menu="' + menuAnchor + '"]')
      if (menu === 'switch' && (escape || e.key === 'ArrowLeft')) {
        e.preventDefault()
        hideProjects()
        projectTrigger?.focus({ preventScroll: true })
        return
      }
      if (e.key === 'ArrowRight' && e.target === projectTrigger) {
        e.preventDefault()
        void showProjects(true)
        return
      }
      if (
        (nestedProject && (escape || e.key === 'ArrowLeft')) ||
        (menu === 'more' && e.key === 'ArrowRight' && e.target.matches('.project-entry'))
      ) {
        e.preventDefault()
        switchProjectMenu()
        return
      }
      const popup = e.target.closest('.floating') ?? root.querySelector('.floating:not([inert])')
      const items = Array.from(
        popup?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? [],
      ).filter((item) => item.closest('.floating') === popup)
      const at = items.indexOf(e.target as HTMLButtonElement)
      if (e.key === 'Tab' && (e.shiftKey ? at <= 0 : at === items.length - 1)) {
        menu = ''
        trigger?.focus({ preventScroll: true })
        return
      }
      if (escape && at >= 0) {
        e.preventDefault()
        menu = ''
        trigger?.focus({ preventScroll: true })
        return
      }
      if (
        items.length &&
        (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) ||
          (at < 0 && e.key === 'Tab' && !e.shiftKey))
      ) {
        e.preventDefault()
        const index =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? items.length - 1
              : e.key === 'ArrowUp'
                ? at < 0
                  ? items.length - 1
                  : (at - 1 + items.length) % items.length
                : (at + 1) % items.length
        items[index].focus()
        return
      }
    }
    if (!escape && !cycle && !interruptKey(e)) return
    if (app.panel || app.sideExpanded || app.view !== 'chat' || !mainShortcut(e)) {
      escapeAt = -Infinity
      return
    }
    if (cycle) {
      e.preventDefault()
      cyclePermission()
      return
    }
    if (escape && (menu || (word && (filesPending || suggestions.length)))) {
      e.preventDefault()
      escapeAt = -Infinity
      menu = word = ''
      area.focus()
      return
    }
    if (escape && showUsage && command && !app.busy && !app.editing) {
      e.preventDefault()
      dismissed = command.label
      return
    }
    if (escape && app.editing) {
      e.preventDefault()
      cancel()
      return
    }
    if (app.busy || (app.status === 'starting' && app.connectingSend)) {
      e.preventDefault()
      escapeAt = -Infinity
      if (!app.stopping) void app.interrupt()
      return
    }
    if (!escape || app.connectingSend) return
    e.preventDefault()
    if (e.timeStamp - escapeAt > 450) {
      escapeAt = e.timeStamp
      return
    }
    escapeAt = -Infinity
    if (!app.draft.text && !app.draft.files.length) {
      app.show('rewind')
      return
    }
    recall.remember($state.snapshot(app.draft))
    recalled = undefined
    app.draft = { text: '', files: [] }
    word = ''
    area.focus()
  }
  const names = $derived(imageNames(app.draft.files))
  const view = $derived(mentions(app.draft.text, false, app.draft.files.length, names))
  const commands = $derived(commandHints(builtin(), app.caps.commands || [], app.lang === 'zh'))
  const command = $derived(commands.find((x) => x.hint && app.draft.text.startsWith(x.label + ' ')))
  let dismissed = $state('')
  const showUsage = $derived(
    command &&
      !draftLocked &&
      !menu &&
      !word &&
      dismissed !== command.label &&
      !app.draft.text.includes('\n') &&
      app.draft.text.length < 170,
  )
  let suggestions = $derived.by(() => {
    if (word.startsWith('/'))
      return commands.filter((c) => c.label.toLowerCase().startsWith(word.toLowerCase()))
    if (word.startsWith('@')) return files.map((f) => ({ label: f, desc: '', hint: '' }))
    return []
  })
  // Keep the list mounted, but disabled, while resolving another path in this
  // project. Clearing it during the debounce replays the whole popup animation.
  let fileProject = ''
  $effect(() => {
    if (!word.startsWith('@')) {
      fileProject = ''
      files = []
      filesPending = false
      return
    }
    const cwd = app.cwd
    const query = word.slice(1).replaceAll('\\', '/')
    if (fileProject !== cwd) files = []
    fileProject = cwd
    filesPending = true
    let canceled = false
    const delay = query.endsWith('/') ? 0 : 70
    const timer = window.setTimeout(async () => {
      try {
        const result = await invoke<string[]>('project_files', { cwd, query })
        if (!canceled) files = result
      } catch (e) {
        if (!canceled) {
          files = []
          app.fail(e)
        }
      } finally {
        if (!canceled) filesPending = false
      }
    }, delay)
    return () => {
      canceled = true
      clearTimeout(timer)
    }
  })
  // On exit the next query may already be active. Use the departing panel's style.
  function menuSurface(node: HTMLElement) {
    return surface(node, node.classList.contains('wide') ? 'hint' : 'menu')
  }
  // Keep the popup against the control that opened it, including when a
  // textarea grows, a side panel opens, or the window is resized.
  function positionMenu(node: HTMLElement, key: string) {
    let trigger: HTMLElement | null
    const update = () => {
      if (!node.isConnected || !root) return
      trigger = root.querySelector<HTMLElement>(
        key === 'hint' ? 'textarea' : '[data-menu="' + key + '"]',
      )
      if (!trigger) return
      const host = root.getBoundingClientRect(),
        rect = trigger.getBoundingClientRect()
      const left =
        key === 'hint'
          ? 0
          : key === 'model'
            ? rect.right - host.left - node.offsetWidth
            : rect.left - host.left
      const x = Math.max(0, Math.min(host.width - node.offsetWidth, left))
      node.style.left = x + 'px'
      node.style.bottom = host.bottom - rect.top + 6 + 'px'
      node.style.maxHeight = Math.max(100, Math.min(key === 'hint' ? 320 : 480, rect.top - 61)) + 'px'
    }
    const observer = new ResizeObserver(update)
    observer.observe(node)
    observer.observe(root)
    window.addEventListener('resize', update)
    void tick().then(update)
    return {
      destroy: () => {
        window.removeEventListener('resize', update)
        observer.disconnect()
      },
    }
  }
  // Only a mouse selection arms dismissal. Opening across the gap, tabbing
  // through choices and tapping on a touchscreen must not close the picker.
  function trackChoice(node: HTMLElement, key: string) {
    if (key !== 'model') return
    let armed = false
    let timer: number | undefined
    const cancel = () => window.clearTimeout(timer)
    const events = new AbortController()
    const options = { signal: events.signal }
    node.addEventListener(
      'pointerdown',
      (e) => {
        armed =
          e.pointerType === 'mouse' &&
          e.button === 0 &&
          e.target instanceof Element &&
          !!e.target.closest('button')
      },
      options,
    )
    node.addEventListener(
      'keydown',
      () => {
        cancel()
        armed = false
      },
      options,
    )
    node.addEventListener('pointerenter', cancel, options)
    node.addEventListener(
      'pointerleave',
      (e) => {
        if (!armed || e.pointerType !== 'mouse' || node.inert) return
        cancel()
        timer = window.setTimeout(() => {
          if (menu !== 'model' || node.inert || node.matches(':hover')) return
          menu = ''
          if (node.contains(document.activeElement)) area?.focus({ preventScroll: true })
        }, 140)
      },
      options,
    )
    return {
      destroy() {
        cancel()
        events.abort()
      },
    }
  }
  function toggle(value: string, event?: MouseEvent) {
    menu = menuAnchor === value ? '' : value
    word = ''
    cursor = 0
    // A late connection must not reopen a dismissed or replaced menu.
    if (menu === 'model' && app.status === 'off') void app.connect()
    if (menu && event?.detail === 0)
      void tick().then(() => {
        if (menu !== value || !root) return
        const popup = root.querySelector('.floating:not([inert])')
        const selected = popup?.querySelector<HTMLButtonElement>('button[aria-pressed=true]:enabled')
        const first = selected || popup?.querySelector<HTMLButtonElement>('button:enabled')
        first?.focus()
      })
  }
  // Both pages share the same surface and the + anchor. Return focus to
  // the folder row when going back, or to the trigger when leaving the menu.
  async function switchProjectMenu() {
    const next = nestedProject ? 'more' : 'project'
    menu = next
    await tick()
    if (!root || menu !== next) return
    const item = next === 'more' ? '.project-entry' : 'button:enabled'
    root.querySelector<HTMLButtonElement>('.floating:not([inert]) ' + item)?.focus()
  }
  function closeProjectMenu() {
    root.querySelector<HTMLButtonElement>('[data-menu="' + menuAnchor + '"]')?.focus({
      preventScroll: true,
    })
    menu = ''
  }
  function hideProjects() {
    if (menu === 'switch') menu = 'project'
  }
  async function showProjects(focus = false) {
    menu = 'switch'
    if (!focus) return
    await tick()
    root?.querySelector<HTMLButtonElement>('.project-list button')?.focus({ preventScroll: true })
  }
  function projectList(list: HTMLElement) {
    const popup = anchorMenu(list, projectTrigger!, hideProjects, 'side')
    const group = list.parentElement!
    // Allow crossing the gap between surfaces without closing the submenu.
    let timer: number
    const stay = () => clearTimeout(timer)
    const leave = (event: PointerEvent) => {
      if (event.pointerType === 'mouse' && !list.matches(':focus-within'))
        timer = window.setTimeout(hideProjects, 180)
    }
    group.addEventListener('pointerleave', leave)
    group.addEventListener('pointerenter', stay)
    return {
      destroy() {
        stay()
        group.removeEventListener('pointerleave', leave)
        group.removeEventListener('pointerenter', stay)
        popup.destroy()
      },
    }
  }
  function outside(e: PointerEvent) {
    escapeAt = -Infinity
    // The textarea click handler updates the query after the caret has moved.
    if (e.target === area && word) return
    if (!root.contains(e.target as Node) || !(e.target as Element).closest('[data-menu],.floating')) {
      menu = ''
      word = ''
    }
  }
  function suggest() {
    if (draftLocked) return
    menu = ''
    position = area.selectionStart
    if (position !== area.selectionEnd) {
      word = ''
      return
    }
    const start = area.value.slice(0, position)
    const query = mentionQuery(start)
    const next = view.files.some((p) => p.start < position && p.end > position - query.length)
      ? ''
      : query
    if (next === word) return
    word = next
    cursor = 0
    const list = root.querySelector<HTMLElement>('.floating.wide:not([inert])')
    if (list) list.scrollTop = 0
  }
  function dismissMovedWord() {
    if (word && (area.selectionStart !== position || area.selectionEnd !== position)) word = ''
  }
  async function insert(label: string) {
    dismissMovedWord()
    if (filesPending || !word) return
    resetRecall()
    const folder = word.startsWith('@') && label.endsWith('/') && !label.includes(' ')
    const prefix = position - word.length
    const value = word.startsWith('/') ? label : folder ? '@' + label : fileMention(label)
    const space = word.startsWith('@') && prefix > 0 && !/\s/.test(area.value[prefix - 1]) ? ' ' : ''
    const suffix = folder || /\s/.test(area.value[position] || '') ? '' : ' '
    await replaceSelection(space + value + suffix, prefix, position, folder)
    if (folder) suggest()
  }
  function insertReference(text: string, start = area.selectionStart, end = area.selectionEnd) {
    const raw = app.draft.text
    const from = view.offset(start)
    const prefix = from && !/\s/.test(raw[from - 1]) ? ' ' : ''
    const suffix = /\s/.test(raw[view.offset(end, true)] || '') ? '' : ' '
    return replaceSelection(prefix + text + suffix, start, end)
  }
  function insertItem(item: ComposerItem) {
    if (area.readOnly) return
    if (Array.isArray(item)) return attach(item)
    if ('source' in item)
      return insertReference(quoteMention(item), area.value.length, area.value.length)
    return referenceSession(item)
  }
  async function referenceSession(session: Session) {
    const draft = app.draft
    try {
      const path = await invoke<string>('session_reference', { id: session.id })
      if (!area?.isConnected || draft !== app.draft || area.readOnly || root.inert) return
      const title = session.title.trim() || t('未命名会话', 'Untitled')
      await insertReference(sessionMention(title, path))
    } catch (e) {
      if (draft === app.draft) app.fail(e)
    }
  }
  function applyEdit(text: string) {
    const next = orderImages(text, app.draft.files)
    app.draft.text = next.text
    if (next.files !== app.draft.files) app.draft.files = next.files
  }
  function removeImage(n: number) {
    const ref = view.files.find((part) => part.image === n)
    if (ref) void replaceSelection('', ref.start, ref.end)
    else app.draft.files.splice(n - 1, 1)
  }
  async function replaceSelection(
    value: string,
    start = area.selectionStart,
    end = area.selectionEnd,
    browsing = false,
  ) {
    const patch = view.replace(start, end, value)
    if (!browsing) word = ''
    menu = dismissed = ''
    resetRecall()
    applyEdit(patch.text)
    await tick()
    if (!area) return
    area.focus()
    area.setSelectionRange(patch.caret, patch.caret)
  }
  function inputChanged(e: Event) {
    resetRecall()
    const patch = view.edit(
      area.value,
      area.selectionStart,
      e instanceof InputEvent && e.inputType === 'deleteContentForward',
    )
    applyEdit(patch.text)
    if (view.value !== area.value) {
      area.value = view.value
      area.setSelectionRange(patch.caret, patch.caret)
    }
    if (!command) dismissed = ''
    suggest()
  }
  let mirror = $state<HTMLElement>()
  function fileUnderPointer(e: MouseEvent) {
    if (!mirror) return
    const token = Array.from(mirror.querySelectorAll<HTMLElement>('mark')).find((el) =>
      Array.from(el.getClientRects()).some(
        (r) =>
          r.left <= e.clientX && r.right >= e.clientX && r.top <= e.clientY && r.bottom >= e.clientY,
      ),
    )
    area.title = token?.title || ''
  }
  function snapCaret() {
    const at = area.selectionStart
    if (at !== area.selectionEnd) return
    const part = view.files.find((p) => p.start < at && p.end > at)
    if (part) {
      const edge = at - part.start < part.end - at ? part.start : part.end
      area.setSelectionRange(edge, edge)
    }
  }
  function changePermission(value: string) {
    menu = ''
    if (
      value === 'bypassPermissions' &&
      (app.permission !== 'bypassPermissions' || !app.globalBypassConfirmed)
    ) {
      app.show('bypass')
      return
    }
    void app.configure('permission', value)
    area?.focus()
  }
  function cancel() {
    if (app.rewindPending) return
    word = menu = ''
    resetRecall()
    oncancel()
  }
  async function send(queue = false) {
    if (draftLocked || reading) return
    const cmd = app.draft.text.trim()
    if (queue && !canSend && app.queue.length) {
      if (app.stopping || app.status !== 'ready' || app.configuring) return
      const [first, ...rest] = app.queue
      app.queue = rest
      await app.turn(first, app.busy)
      area?.focus()
      return
    }
    if (canSend) resetRecall(true)
    if (!app.editing && ['/model', '/effort', '/permissions'].includes(cmd) && !app.draft.files.length) {
      app.draft.text = ''
      toggle(cmd === '/permissions' ? 'permission' : 'model')
      return
    }
    word = ''
    menu = dismissed = ''
    await app.submit(queue)
    if (app.side === 'question' && /^\/btw(?:\s|$)/i.test(cmd)) {
      await tick()
      document.querySelector<HTMLTextAreaElement>('.side-chat textarea')?.focus()
    } else area?.focus()
  }
  function resetRecall(forgetCleared = false) {
    escapeAt = -Infinity
    recalled = undefined
    recall.reset(forgetCleared)
  }
  async function browse(e: KeyboardEvent) {
    if (area.readOnly || area.selectionStart !== area.selectionEnd) return
    if (recall.active && recalled !== app.draft) resetRecall()
    const up = e.key === 'ArrowUp'
    if (!up && !recall.active) return
    // Leave cursor navigation intact in wrapped and multiline input. A
    // just-recalled multiline prompt can still be skipped with another ↑.
    const end = area.selectionStart === area.value.length
    const boundary = up ? area.selectionStart === 0 || (recall.active && end) : end
    if (
      !boundary &&
      (area.value.includes('\n') ||
        area.scrollHeight > parseFloat(getComputedStyle(area).lineHeight) * 1.85)
    )
      return
    const previous = recall.move(up ? 'up' : 'down', $state.snapshot(app.draft), app.inputEvents)
    if (previous || recall.active) e.preventDefault()
    if (!previous) return
    word = menu = ''
    app.draft = previous
    recalled = app.draft
    await tick()
    if (area) area.setSelectionRange(area.value.length, area.value.length)
  }
  async function keys(e: KeyboardEvent) {
    if (
      e.isComposing ||
      e.keyCode === 229 ||
      e.defaultPrevented ||
      e.altKey ||
      app.panel ||
      app.sideExpanded
    )
      return
    if (e.key === 'Tab' && e.shiftKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault()
      if (!e.repeat) cyclePermission()
      return
    }
    if (e.shiftKey) return
    if (!e.ctrlKey && !e.metaKey && area.selectionStart === area.selectionEnd && view.files.length) {
      const at = area.selectionStart,
        left = e.key === 'ArrowLeft',
        right = e.key === 'ArrowRight'
      const token = view.files.find((p) => (left ? p.end === at : right && p.start === at))
      if (token) {
        e.preventDefault()
        const to = left ? token.start : token.end
        area.setSelectionRange(to, to)
        word = ''
        return
      }
    }
    const queue = e.ctrlKey || e.metaKey
    if (!queue && filesPending && ['ArrowUp', 'ArrowDown', 'Enter', 'Tab'].includes(e.key)) {
      e.preventDefault()
      return
    }
    if (!queue && word && suggestions.length) {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault()
        cursor = (cursor + (e.key === 'ArrowUp' ? -1 : 1) + suggestions.length) % suggestions.length
        await tick()
        root.querySelector('.hint.selected')?.scrollIntoView({ block: 'nearest' })
        return
      }
      if (
        e.key === 'Tab' ||
        (e.key === 'Enter' &&
          (suggestions[cursor]?.label !== word ||
            (['/autocompact', '/subtask'].includes(word) && suggestions[cursor]?.hint)))
      ) {
        e.preventDefault()
        if (!e.repeat) await insert(suggestions[cursor]?.label || word)
        return
      }
    }
    if (!queue && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      await browse(e)
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      if (!e.repeat) await send(queue)
    }
  }
  // Read batches in drop/paste order, then resolve the numbers and current
  // selection together. The draft can change while image data is in flight.
  function addFiles(read: () => Promise<(Attachment | string)[]>) {
    const draft = app.draft
    const current = () => area?.isConnected && draft === app.draft && !draftLocked
    const batch = (reading ?? Promise.resolve())
      .then(async () => {
        if (!current()) return
        const items = await read()
        if (!current() || !items.length) return
        const added: Attachment[] = []
        const inline = items.map((item) => {
          if (typeof item === 'string') return fileMention(item)
          return imageRef(draft.files.length + added.push(item))
        })
        draft.files.push(...added)
        if (added.length === inline.length) await replaceSelection(inline.join(''))
        else await insertReference(inline.join(' '))
      })
      .catch((error) => {
        if (current()) app.fail(error)
      })
      .finally(() => {
        if (reading === batch) reading = undefined
      })
    reading = batch
    return batch
  }
  function attach(paths?: string[]) {
    menu = ''
    return addFiles(async () => {
      const result = paths ?? (await open({ multiple: true }))
      const items: (Attachment | string)[] = []
      for (const path of new Set(result ?? [])) {
        if (app.draft.files.some((f) => f.path === path)) continue
        const data = /\.(png|webp|jpg|jpeg|gif)$/i.test(path)
          ? await invoke<string>('image_data', { path })
          : undefined
        items.push(data ? { name: basename(path), path, data } : path)
      }
      return items
    })
  }
  function pasteImages(imgs: File[]) {
    const valid = imgs.filter((img) => img.size <= 5242880)
    if (valid.length !== imgs.length) app.fail(t('图片不能大于 5 MB', 'Image larger than 5 MB'))
    if (!valid.length) return
    return addFiles(() =>
      Promise.all(
        valid.map(
          (img) =>
            new Promise<Attachment>((resolve, reject) => {
              const reader = new FileReader()
              const originalName = /^image\.(png|jpe?g|webp|gif)$/i.test(img.name) ? undefined : img.name
              reader.onload = () =>
                resolve({ name: img.name, originalName, data: String(reader.result) })
              reader.onerror = () => reject(reader.error)
              reader.readAsDataURL(img)
            }),
        ),
      ),
    )
  }
  onMount(() => {
    area.focus({ preventScroll: true })
  })
</script>

<svelte:window onpointerdown={outside} onkeydown={handleShortcut} />
<div
  class="composer"
  bind:this={root}
  use:composerDrop={insertItem}
  inert={!!app.approvals.length || app.removing}
>
  {#if menu || (word && suggestions.length)}
    {#key word ? 'hint' : menuAnchor}
      <div
        class="floating"
        aria-busy={menu === 'model' ? app.configuring : filesPending}
        class:wide={!!word}
        class:choice={menu === 'model'}
        use:positionMenu={word ? 'hint' : menuAnchor}
        use:trackChoice={menu}
        transition:menuSurface|global
      >
        {#if word}
          {#each suggestions as item, i (item.label)}
            <button
              class="hint"
              class:selected={i === cursor}
              disabled={filesPending}
              onclick={() => insert(item.label)}
              title={[item.label, item.hint, item.desc].filter(Boolean).join(' ')}
            >
              {#if word.startsWith('@')}<ReferenceIcon path={item.label} />{/if}
              <span class="ellipsis">{item.label}</span>{#if item.hint}<small class="syntax ellipsis">
                  {item.hint}
                </small>{/if}<small class="ellipsis">{item.desc}</small>
            </button>
          {/each}
          {#if word.startsWith('/') && app.status === 'off'}<button
              onclick={() => {
                menu = ''
                word = ''
                app.draft.text = ''
                app.show('commands')
              }}
            >
              <Command size={15} />{t('获取本机命令和技能', 'Get local commands and skills')}
            </button>{/if}
        {:else if menu === 'permission'}
          {#each permissions() as [value, label, desc]}
            {@const ModeIcon = permissionIcons[value] ?? Shield}
            <button
              class="option"
              aria-pressed={app.permissionLabel === value}
              disabled={app.configuring || (value === 'bypassPermissions' && app.bypassDisabled)}
              onclick={() => changePermission(value)}
            >
              <ModeIcon class="mode-icon" size={15} aria-hidden="true" />
              <div>{label}<small>{desc}</small></div>
              {#if app.permissionLabel === value}<Check size={14} aria-hidden="true" />{/if}
            </button>
          {/each}
        {:else if menu === 'model'}
          <div class="section-label">{t('模型', 'Model')}</div>
          {#each models as m}
            {@const selected =
              app.choice.model !== undefined
                ? picking === m
                : app.model
                  ? m.value === app.model || (!models.some((x) => x.value === app.model) && active === m)
                  : active === m}
            <button
              class="model-option"
              aria-pressed={selected}
              onclick={() => app.configure('model', m.value)}
              title={named(m)}
            >
              <span class="ellipsis">{named(m)}</span>
              <span class="spacer"></span>{#if selected}<Check size={15} />{/if}
            </button>
          {:else}
            <p class="section-label">
              {app.status === 'starting' ? t('正在读取模型…', 'Loading models…') : modelLabel}
            </p>
          {/each}
          {#if efforts.length}
            <div class="strength">
              <div class="section-label">{t('推理强度', 'Reasoning effort')}</div>
              <Segmented
                variant="steps"
                label={t('推理强度', 'Reasoning effort')}
                value={app.choice.effort ?? effort}
                options={efforts.map((level) => ({ value: level, label: levels()[level] || level }))}
                onchange={(level) => app.configure('effort', level)}
              />
            </div>
          {/if}
        {:else if projectMenu}
          <button
            title={app.cwd}
            onclick={() => {
              closeProjectMenu()
              void app.exploreProject(app.cwd)
            }}
          >
            <FolderOpen size={16} />{t('在资源管理器中打开', 'Show in Explorer')}
          </button>
          <div>
            <button
              bind:this={projectTrigger}
              class="switch-project"
              aria-haspopup="menu"
              aria-expanded={menu === 'switch'}
              onpointerenter={(e) => e.pointerType === 'mouse' && showProjects()}
              onclick={(e) => showProjects(e.detail === 0)}
            >
              <Folder size={16} />{t('切换项目', 'Switch project')}
              <span class="spacer"></span><ChevronRight size={14} />
            </button>
            {#if menu === 'switch'}
              <div
                class="floating project-list"
                role="menu"
                aria-label={t('切换项目', 'Switch project')}
                use:projectList
                transition:surface={'context'}
              >
                {#each app.recentProjects as cwd (cwd)}
                  <button
                    role="menuitem"
                    title={cwd}
                    onclick={() => {
                      closeProjectMenu()
                      void app.switchProject(cwd)
                    }}
                  >
                    <Folder size={16} /><span class="ellipsis">{basename(cwd)}</span>
                  </button>
                {/each}
                {#if app.recentProjects.length}<div class="project-divider" role="separator"></div>{/if}
                <button
                  role="menuitem"
                  onclick={() => {
                    closeProjectMenu()
                    void app.pick(
                      t('新建项目 · 选择或创建文件夹', 'New project · Choose or create a folder'),
                    )
                  }}
                >
                  <FolderPlus size={16} />{t('新建项目', 'New project')}
                </button>
              </div>
            {/if}
          </div>
          <button
            onclick={() => {
              closeProjectMenu()
              void app.history(app.cwd)
            }}
          >
            <History size={16} />{t('项目历史', 'Project history')}
          </button>
        {:else if menu === 'more'}
          <button disabled={draftLocked} onclick={() => attach()}>
            <Paperclip size={16} />{t('添加图片或文件', 'Attach images or files')}
          </button>
          <button
            disabled={draftLocked}
            onclick={async () => {
              await replaceSelection(
                area.selectionStart && !/\s/.test(area.value[area.selectionStart - 1]) ? ' @' : '@',
              )
              suggest()
            }}
          >
            <Files size={16} />{t('引用项目文件', 'Mention project files')}
          </button>
          <button
            onclick={() => {
              menu = ''
              app.show('commands')
            }}
          >
            <Command size={16} />{t('命令与技能', 'Commands and skills')}
          </button>
        {/if}
        {#if app.started && menuAnchor === 'more'}
          <div class="project-divider"></div>
          <button
            class="project-entry"
            data-menu="project"
            title={app.cwd}
            aria-expanded={nestedProject}
            aria-label={(nestedProject ? t('返回', 'Back') : t('项目', 'Project')) + ' · ' + app.cwd}
            onclick={switchProjectMenu}
          >
            <Folder size={16} /><span class="ellipsis">{basename(app.cwd)}</span>
            <ChevronRight size={14} />
          </button>
        {/if}
      </div>
    {/key}
  {/if}
  {#if showUsage && command}
    <div class="usage" role="note" transition:disclose>
      <div class="syntax">{command.label} {command.hint}</div>
      {#if command.desc}<div class="usage-desc">{command.desc}</div>{/if}
      {#if command.options.length && !app.draft.text.slice(command.label.length).trim()}
        <div class="examples">
          {#each command.options as value}<button
              onclick={() => replaceSelection(value, command!.label.length + 1, area.value.length)}
            >
              {value}
            </button>{/each}
        </div>
      {/if}
      <button
        class="icon dismiss"
        aria-label={t('收起用法', 'Dismiss usage')}
        onclick={() => (dismissed = command!.label)}
      >
        <X size={14} />
      </button>
    </div>
  {/if}
  {#if !app.started}
    <div class="shelf-slot" out:surface={'hint'}>
      <div class="shelf">
        <button
          data-menu="project"
          aria-expanded={projectMenu}
          class="project"
          title={app.cwd}
          onclick={(event) => toggle('project', event)}
        >
          <Folder size={15} /><span class="ellipsis">{basename(app.cwd)}</span><ChevronDown size={12} />
        </button>
      </div>
    </div>
  {/if}
  {#if app.pendingBranch}
    <div class="branch-slot" transition:disclose>
      <div class="shelf branch">
        <GitFork size={15} aria-hidden="true" />
        <span role="status">
          {t('下一条消息将在新分支中发送', 'Your next message starts a new branch')}
        </span>
        <button
          class="icon"
          aria-label={t('取消分支', 'Cancel branch')}
          title={t('取消分支', 'Cancel branch')}
          disabled={!!app.connectingSend || app.busy || app.configuring}
          onclick={async () => {
            await app.cancelBranch()
            area?.focus()
          }}
        >
          <X size={14} />
        </button>
      </div>
    </div>
  {/if}
  <div class="box">
    {#if app.draft.files.length}
      <ImageStrip
        files={app.draft.files}
        {names}
        lang={app.lang}
        locked={draftLocked}
        onremove={removeImage}
      />
    {/if}
    <div class="editor">
      {#if view.files.length}
        <div bind:this={mirror} class="mirror" aria-hidden="true">
          <References parts={view.parts} editor />
        </div>
      {/if}
      <textarea
        bind:this={area}
        use:fileInput={{
          insert: insertReference,
          images: pasteImages,
          reuseImage: (image) => addFiles(async () => [image]),
          failed: () => app.fail(t('无法粘贴文件，请重试。', 'Could not paste files. Try again.')),
        }}
        use:quotePaste={insertReference}
        value={view.value}
        readonly={draftLocked}
        rows="1"
        placeholder={app.editing
          ? t('编辑消息…', 'Edit message…')
          : app.busy
            ? t('补充指令…', 'Steer Claude…')
            : t('给 Claude 发消息', 'Message Claude')}
        onkeydown={keys}
        onkeyup={(e) => !e.isComposing && dismissMovedWord()}
        oninput={inputChanged}
        onscroll={() => {
          if (mirror) mirror.scrollTop = area.scrollTop
        }}
        onmousemove={fileUnderPointer}
        onclick={() => {
          snapCaret()
          suggest()
        }}></textarea>
    </div>
    <div class="bar">
      <button
        class="icon"
        data-menu="more"
        aria-expanded={menuAnchor === 'more'}
        aria-busy={!!reading}
        title={reading ? t('正在读取附件', 'Reading attachments') : t('添加', 'Add')}
        onclick={(event) => toggle('more', event)}
      >
        {#if reading}<LoaderCircle class="spin" size={16} />{:else}<Plus size={18} />{/if}
      </button>
      <button
        title={t('权限模式', 'Permissions') + ' · Shift+Tab / Alt+M'}
        aria-keyshortcuts="Shift+Tab Alt+M"
        data-menu="permission"
        aria-expanded={menu === 'permission'}
        class="mode"
        class:highRisk={app.permissionLabel === 'bypassPermissions'}
        onclick={(event) => toggle('permission', event)}
      >
        <CurrentModeIcon class="mode-icon" size={15} aria-hidden="true" /><span class="ellipsis">
          {permissions().find((p) => p[0] === app.permissionLabel)?.[1] ||
            app.permissionLabel ||
            t('权限', 'Permissions')}
        </span>
      </button>
      <div class="spacer"></div>
      <ContextMeter hideTip={!!menu || !!word} />
      <button
        data-menu="model"
        class="model"
        aria-busy={app.settingUp}
        aria-expanded={menu === 'model'}
        onclick={(event) => toggle('model', event)}
        title={[modelLabel, effortLabel, effortNote].filter(Boolean).join(' · ')}
      >
        <span class="ellipsis">{modelLabel}</span>
        {#if effortLabel}<span class="effort">
            {effortLabel}
          </span>{/if}
        <ChevronDown size={12} />
      </button>
      {#if app.editing}
        <button
          class="cancel-edit"
          aria-keyshortcuts="Escape"
          title={t('取消编辑', 'Cancel edit') + '  Esc'}
          disabled={app.rewindPending}
          onclick={cancel}
        >
          {t('取消', 'Cancel')}
        </button>
      {/if}
      {#if !app.editing && (app.busy || app.connectingSend)}
        {#if canSend && app.busy}
          {#if !delegating}<button
              class="send-secondary"
              onclick={() => send(true)}
              title={t('排队发送', 'Queue message') + '  Ctrl+Enter'}
            >
              <ArrowUpToLine size={17} />
            </button>{/if}
          {#if !app.stopping}
            <button
              class="send-secondary"
              onclick={() => send()}
              title={(delegating ? delegateLabel : t('补充指令', 'Steer')) + '  Enter'}
            >
              <ArrowUp size={18} />
            </button>
          {/if}
        {/if}
        <button
          class="send"
          onclick={() => app.interrupt()}
          title={app.stopping ? t('强制停止', 'Force stop') : t('停止', 'Stop')}
        >
          <Square size={13} fill="currentColor" />
        </button>
      {:else if !reading && app.canContinue}
        <button
          class="send continue"
          title={t('继续', 'Continue')}
          aria-label={t('继续', 'Continue')}
          onclick={() => app.continueTurn()}
        >
          <Play size={15} fill="currentColor" />
        </button>
      {:else}
        <button
          class="send"
          disabled={!canSend || app.configuring || draftLocked || app.busy}
          title={delegating ? delegateLabel : t('发送', 'Send')}
          onclick={() => send()}
        >
          <ArrowUp size={18} />
        </button>
      {/if}
    </div>
  </div>
</div>

<style>
  .composer {
    position: relative;
    container-type: inline-size;
  }
  .shelf-slot,
  .branch-slot {
    display: flow-root;
  }
  /* Release the shelf's layout space as the first message takes its place. */
  .shelf-slot:global([inert]) {
    position: absolute;
    inset: auto 0 100%;
  }
  .shelf {
    display: flex;
    align-items: center;
    background: color-mix(in srgb, var(--hover) 75%, var(--bg));
    margin: 0 var(--shelf-inset) -14px;
    padding: 6px 8px 19px;
    border-radius: 16px 16px 0 0;
    user-select: none;
  }
  .project {
    min-width: 0;
    padding: 4px 7px;
    color: var(--muted);
    font-size: 13px;
    max-width: 85%;
    gap: 7px;
  }
  .branch {
    padding-left: 14px;
    color: var(--muted);
    gap: 7px;
    font: var(--ui-font);
  }
  .branch :global(.lucide-git-fork) {
    color: var(--accent-text);
  }
  .branch .icon {
    margin-left: auto;
    width: 24px;
    height: 24px;
  }
  .project-divider {
    margin: 4px 6px;
    border-top: 1px solid var(--line);
  }
  .project-entry span {
    max-width: 170px;
    margin-right: auto;
  }
  .project-entry :global(svg:last-child) {
    color: var(--muted);
    transition: rotate 170ms var(--ease-out);
  }
  .project-entry[aria-expanded='true'] :global(svg:last-child) {
    rotate: 180deg;
  }
  .box {
    position: relative;
    border: 1px solid var(--line);
    border-radius: 21px;
    background: color-mix(in srgb, var(--panel) 50%, var(--bg));
    box-shadow: var(--shadow);
    padding: 13px 9px 8px;
  }
  .box:focus-within {
    border-color: color-mix(in srgb, var(--muted) 7%, var(--line));
  }
  .composer:global([data-session-drop]) .box,
  .composer:global([data-file-drop]) .box {
    outline: 2px dashed var(--accent);
  }
  .editor {
    position: relative;
  }
  .mirror {
    position: absolute;
    inset: 0;
    pointer-events: none;
    white-space: pre-wrap;
    overflow-wrap: break-word;
    color: transparent;
    overflow: hidden !important;
  }
  textarea {
    position: relative;
  }
  textarea,
  .mirror {
    field-sizing: content;
    display: block;
    resize: none;
    padding: 0 5px;
    font-size: 14px;
    width: 100%;
    line-height: 1.6;
    min-height: 38px;
    max-height: 26vh;
    overflow: auto;
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 2px;
    padding-top: 7px;
  }
  .bar button {
    height: 31px;
    gap: 5px;
    font-size: 13px;
    padding: 0 7px;
    min-width: 0;
  }
  .bar .cancel-edit {
    flex: none;
    height: 29px;
    color: var(--ink);
    background: transparent;
    border: 1px solid color-mix(in srgb, var(--ink) 18%, transparent);
    padding-inline: 12px;
    border-radius: 999px;
    margin-left: 4px;
  }
  .bar .cancel-edit:hover {
    background: var(--hover);
  }
  .bar .send,
  .bar .send-secondary {
    border-radius: 50%;
    height: 29px;
    width: 29px;
    flex: none;
    padding: 0;
  }
  .bar .send-secondary {
    background: var(--hover);
    color: var(--ink);
  }
  .bar .send {
    margin-left: 6px;
    background: var(--ink);
    color: var(--bg);
  }
  .bar .send:hover,
  .bar .send-secondary:hover {
    opacity: 0.85;
  }
  .bar .send:disabled {
    opacity: 0.5;
  }
  .bar .send.continue {
    padding-left: 1px;
  }
  .bar .send:not(:disabled) {
    box-shadow: 0 1px 4px #19160f12;
  }
  .bar .mode {
    color: var(--muted);
    flex-shrink: 0;
  }
  .bar .highRisk {
    color: var(--accent-text);
  }
  .bar .effort {
    flex: none;
    color: var(--subtle);
  }
  .usage {
    position: relative;
    max-height: min(25vh, 180px);
    overflow: auto;
    padding: 8px 30px 9px 11px;
    margin: 0 13px 5px;
    background: var(--panel);
    border-radius: 12px;
    border: 1px solid var(--line);
    font-size: 12px;
    overflow-wrap: anywhere;
  }
  .usage .dismiss {
    position: absolute;
    top: 4px;
    right: 5px;
    color: var(--muted);
    width: 24px;
    height: 24px;
  }
  .syntax {
    font-family: var(--mono);
  }
  .usage-desc {
    color: var(--muted);
    margin-top: 3px;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    line-clamp: 2;
    -webkit-line-clamp: 2;
    overflow: hidden;
  }
  .examples {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 7px;
  }
  .examples button {
    font: inherit;
    font-family: var(--mono);
    padding: 3px 9px;
    border: 1px solid var(--line);
    border-radius: 7px;
  }
  .floating {
    position: absolute;
    z-index: 6;
    max-height: min(380px, 48vh);
    width: max-content;
    min-width: 216px;
    max-width: 100%;
    padding: 5px;
    background: var(--panel);
    border: 1px solid var(--line);
    box-shadow: var(--menu-shadow);
    border-radius: 14px;
    overflow: auto;
    overscroll-behavior: contain;
  }
  .floating.wide {
    width: 100%;
  }
  .switch-project[aria-expanded='true'] {
    background: var(--hover);
  }
  .floating.project-list {
    position: fixed;
    inset: auto;
    margin: 0;
    color: var(--ink);
    min-width: min(188px, calc(100vw - 14px));
    max-width: min(280px, calc(100vw - 14px));
  }
  .floating.choice {
    width: min(100%, 324px);
  }
  .floating button {
    font-size: 13.5px;
    display: flex;
    padding: 7px 10px;
    justify-content: flex-start;
    width: 100%;
    gap: 10px;
  }
  .floating button.option {
    display: grid;
    grid-template-columns: 15px minmax(0, 1fr) 14px;
    align-items: center;
    gap: 10px;
    text-align: left;
    white-space: normal;
    line-height: 19px;
  }
  .floating .option :global(.mode-icon) {
    color: var(--muted);
  }
  .composer :global(svg.mode-icon) {
    stroke-width: 1.5;
  }
  .floating button.option small {
    margin-top: 1px;
    line-height: 16px;
  }
  .hint span {
    flex-shrink: 0;
    max-width: 85%;
    font-family: var(--mono);
  }
  .floating small {
    font-size: 12px;
    color: var(--muted);
    display: block;
  }
  .floating .hint {
    font-size: 13px;
    padding: 6px 10px;
  }
  .floating .hint:disabled {
    opacity: 1;
    pointer-events: none;
  }
  .floating .hint span {
    font-family: var(--sans);
    font-weight: 500;
  }
  .floating .hint:focus-visible,
  .floating button:focus-visible {
    outline-offset: -2px;
  }
  .floating .hint small {
    font-size: 12.5px;
  }
  .floating .section-label {
    padding: 5px 10px;
    color: var(--muted);
    font-size: 12px;
    font-weight: 500;
  }
  .floating .strength {
    border-top: 1px solid var(--line);
    padding-top: 3px;
    margin-top: 4px;
  }
  @container (max-width: 540px) {
    .bar button {
      padding: 0 4px;
    }
    .bar .mode {
      flex-shrink: 1;
    }
    .bar .send {
      margin-left: 1px;
    }
  }
</style>
