<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { open } from '@tauri-apps/plugin-dialog'
  import { invoke } from '@tauri-apps/api/core'
  import { getCurrentWindow } from '@tauri-apps/api/window'
  import {
    Plus,
    ArrowUp,
    ChevronDown,
    Folder,
    Shield,
    FilePenLine,
    ListChecks,
    Bot,
    CircleSlash,
    ShieldOff,
    Square,
    File,
    Paperclip,
    X,
    FolderOpen,
    Check,
    ArrowUpToLine,
    History,
    AtSign,
    Command,
  } from 'lucide-svelte'
  import { ui, t, desktop } from './session.svelte'
  const app = $derived(ui.app)
  let { oncancel }: { oncancel: () => void } = $props()
  import ActivityBar from './ActivityBar.svelte'
  import ContextMeter from './ContextMeter.svelte'
  import { basename, modelName, type Attachment, type Model, type Prompt } from './claude'
  import { imageRef, orderImages } from './inlineImages'
  import ImageStrip from './ImageStrip.svelte'
  import { interruptKey, mainShortcut, plainEscape, PromptRecall } from './composer-keys'
  import { mentions, fileMention, mentionQuery } from './mentions'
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
  const CurrentModeIcon = $derived(permissionIcons[app.permission] ?? Shield)
  let area: HTMLTextAreaElement, root: HTMLElement
  let menu = $state(''),
    cursor = $state(0),
    dragging = $state(false)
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
  const efforts = $derived(
    active?.supportsEffort === false
      ? []
      : active?.supportedEffortLevels || ['low', 'medium', 'high', 'xhigh', 'max'],
  )
  function resolvedName(value: string) {
    return modelName(value).replace(
      /^claude-([a-z]+)-(\d+)-(\d+)(?:-\d+)?(\[1m\])?$/i,
      (_, family, major, minor, large) =>
        family.charAt(0).toUpperCase() +
        family.slice(1) +
        ' ' +
        major +
        '.' +
        minor +
        (large ? ' 1M' : ''),
    )
  }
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
  const modelLabel = $derived(
    app.settingUp
      ? t('正在初始化…', 'Setting up...')
      : app.status !== 'ready' && !app.actualModel
        ? t('选择模型', 'Model')
        : active && active.value !== 'default'
          ? named(active)
          : resolvedName(app.actualModel || app.meta.model || app.model || 'Claude Code'),
  )
  const effortLabel = $derived(app.settingUp ? '' : levels()[app.actualEffort] || app.actualEffort || '')
  let canSend = $derived(!!(app.draft.text.trim() || app.draft.files.length))
  let word = $state(''),
    position = $state(0)
  const recall = new PromptRecall(ui.app)
  let recalled: Prompt | undefined
  let escapeAt = -Infinity
  function cyclePermission() {
    const order = ['default', 'acceptEdits', 'plan']
    word = ''
    void action('permission', order[(order.indexOf(app.permission) + 1) % order.length])
  }
  function handleShortcut(e: KeyboardEvent) {
    const escape = plainEscape(e)
    const cycle = e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'm'
    if (!escape) escapeAt = -Infinity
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
  const view = $derived(mentions(app.draft.text, false, app.draft.files.length, app.lang))
  const commands = $derived(commandHints(builtin(), app.caps.commands || [], app.lang === 'zh'))
  const command = $derived(commands.find((x) => x.hint && app.draft.text.startsWith(x.label + ' ')))
  let dismissed = $state('')
  const showUsage = $derived(
    command &&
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
  // Preserve the list while refining a filename, but never offer a match from
  // another directory or let an older request replace the current results.
  let directory = ''
  $effect(() => {
    if (!word.startsWith('@')) {
      directory = ''
      files = []
      filesPending = false
      return
    }
    const cwd = app.cwd
    const query = word.slice(1).replaceAll('\\', '/')
    const folder = cwd + '/' + query.slice(0, query.lastIndexOf('/') + 1)
    if (directory !== folder) files = []
    directory = folder
    filesPending = true
    let canceled = false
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
    }, 70)
    return () => {
      canceled = true
      clearTimeout(timer)
    }
  })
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
      node.style.left = Math.max(0, Math.min(host.width - node.offsetWidth, left)) + 'px'
      node.style.bottom = host.bottom - rect.top + 6 + 'px'
      node.style.maxHeight = Math.max(100, Math.min(key === 'hint' ? 320 : 480, rect.top - 61)) + 'px'
    }
    const observer = new ResizeObserver(update)
    observer.observe(node)
    observer.observe(root)
    window.addEventListener('resize', update)
    void tick().then(update)
    return {
      update: (next: string) => {
        if (next === key) return
        key = next
        node.scrollTop = 0
        void tick().then(update)
      },
      destroy: () => {
        window.removeEventListener('resize', update)
        observer.disconnect()
      },
    }
  }
  function toggle(value: string) {
    menu = menu === value ? '' : value
    word = ''
    cursor = 0
    // A late connection must not reopen a dismissed or replaced menu.
    if (menu === 'model' && app.status === 'off') void app.connect()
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
    const list = root.querySelector<HTMLElement>('.floating.wide')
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
    await replaceSelection(space + value + (folder ? '' : ' '), prefix, position)
    if (folder) suggest()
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
  async function replaceSelection(value: string, start = area.selectionStart, end = area.selectionEnd) {
    const patch = view.replace(start, end, value)
    word = menu = dismissed = ''
    resetRecall()
    applyEdit(patch.text)
    await tick()
    if (!area) return
    area.focus()
    area.setSelectionRange(patch.caret, patch.caret)
  }
  function inputChanged() {
    resetRecall()
    const patch = view.edit(area.value, area.selectionStart)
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
  async function action(type: string, value: string) {
    if (
      type === 'permission' &&
      value === 'bypassPermissions' &&
      app.permission !== 'bypassPermissions'
    ) {
      menu = ''
      app.show('bypass')
      return
    }
    if (type === 'permission' || type === 'model' || type === 'effort') await app.configure(type, value)
    if (type === 'model') return
    menu = ''
    area?.focus()
  }
  function cancel() {
    if (app.rewindPending) return
    word = menu = ''
    resetRecall()
    oncancel()
  }
  async function send(queue = false) {
    if (app.rewindPending) return
    const cmd = app.draft.text.trim()
    if (queue && !canSend && app.queue.length) {
      if (app.stopping || app.status !== 'ready' || app.connectingSend || app.configuring) return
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
    const previous = recall.move(up ? 'up' : 'down', $state.snapshot(app.draft), app.events)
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
            (word === '/autocompact' && suggestions[cursor]?.hint)))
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
  async function attach(paths?: string[]) {
    menu = ''
    try {
      const draft = app.draft
      const start = area.selectionStart,
        end = area.selectionEnd
      const result = paths || (await open({ multiple: true }))
      if (!result || draft !== app.draft) return
      resetRecall()
      const inline: string[] = []
      const added: Attachment[] = []
      for (const path of result) {
        if (app.draft.files.some((f) => f.path === path)) continue
        const data = /\.(png|webp|jpg|jpeg|gif)$/i.test(path)
          ? await invoke<string>('image_data', { path })
          : undefined
        if (draft !== app.draft) return
        if (data) {
          added.push({ name: basename(path), path, data })
          inline.push(imageRef(app.draft.files.length + added.length))
        } else inline.push(fileMention(path))
      }
      app.draft.files.push(...added)
      if (inline.length)
        await replaceSelection(
          added.length === inline.length
            ? inline.join('')
            : (start && !/\s/.test(area.value[start - 1]) ? ' ' : '') + inline.join(' ') + ' ',
          start,
          end,
        )
      else area.focus()
    } catch (e) {
      app.fail(e)
    }
  }
  async function paste(e: ClipboardEvent) {
    const imgs = [...(e.clipboardData?.files || [])].filter((f) =>
      /^image\/(png|jpeg|webp|gif)$/.test(f.type),
    )
    if (!imgs.length || area.readOnly) return
    e.preventDefault()
    resetRecall()
    const draft = app.draft
    const valid = imgs.filter((img) => img.size <= 5242880)
    if (valid.length !== imgs.length) app.fail(t('图片不能大于 5 MB', 'Image larger than 5 MB'))
    if (!valid.length) return
    try {
      const added = await Promise.all(
        valid.map(
          (img) =>
            new Promise<Attachment>((resolve, reject) => {
              const reader = new FileReader()
              reader.onload = () => resolve({ name: img.name, data: String(reader.result) })
              reader.onerror = () => reject(reader.error)
              reader.readAsDataURL(img)
            }),
        ),
      )
      if (!area || draft !== app.draft || area.readOnly) return
      const insert = added.map((_, i) => imageRef(draft.files.length + i + 1)).join('')
      draft.files.push(...added)
      await replaceSelection(insert)
    } catch (e) {
      if (draft === app.draft) app.fail(e)
    }
  }
  onMount(() => {
    area.focus({ preventScroll: true })
    const off = desktop
      ? getCurrentWindow().onDragDropEvent((e) => {
          dragging = e.payload.type === 'enter' || e.payload.type === 'over'
          if (e.payload.type === 'drop') void attach(e.payload.paths)
        })
      : null
    return () => {
      void off?.then((f) => f())
    }
  })
</script>

<svelte:window onpointerdown={outside} onkeydown={handleShortcut} />
<div class="composer" bind:this={root} class:dragging>
  {#if menu || (word && suggestions.length)}
    <div
      class="floating"
      aria-busy={filesPending}
      class:wide={!!word}
      class:choice={menu === 'model'}
      use:positionMenu={word ? 'hint' : menu}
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
            {#if word.startsWith('@')}<File size={14} />{/if}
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
            aria-pressed={app.permission === value}
            disabled={app.configuring || (value === 'bypassPermissions' && app.bypassDisabled)}
            onclick={() => action('permission', value)}
          >
            <ModeIcon class="mode-icon" size={15} aria-hidden="true" />
            <div>{label}<small>{desc}</small></div>
            {#if app.permission === value}<Check size={14} aria-hidden="true" />{/if}
          </button>
        {/each}
      {:else if menu === 'model'}
        <div class="section-label">{t('模型', 'Model')}</div>
        {#each models as m}
          {@const selected = app.model
            ? m.value === app.model || (!models.some((x) => x.value === app.model) && active === m)
            : active === m}
          <button
            class="model-option"
            disabled={app.configuring}
            onclick={() => action('model', m.value)}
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
            <div class="steps">
              {#each efforts as level}
                <button
                  class:chosen={app.actualEffort === level}
                  aria-pressed={app.actualEffort === level}
                  disabled={app.configuring}
                  onclick={() => action('effort', level)}
                >
                  {levels()[level] || level}
                </button>
              {/each}
            </div>
          </div>
        {/if}
      {:else if menu === 'project'}
        <button
          title={app.cwd}
          onclick={() => {
            menu = ''
            invoke('explore', { cwd: app.cwd }).catch(app.fail)
          }}
        >
          <FolderOpen size={16} />{t('在资源管理器中打开', 'Show in Explorer')}
        </button>
        <button
          onclick={() => {
            menu = ''
            void app.pick()
          }}
        >
          <Folder size={16} />{app.events.length
            ? t('打开其他项目', 'Open another project')
            : t('切换项目', 'Switch project')}
        </button>
        <button
          onclick={() => {
            menu = ''
            void app.history(app.cwd)
          }}
        >
          <History size={16} />{t('项目历史', 'Project history')}
        </button>
      {:else if menu === 'more'}
        <button onclick={() => attach()}>
          <Paperclip size={16} />{t('添加图片或文件', 'Attach images or files')}
        </button>
        <button
          onclick={async () => {
            await replaceSelection(
              area.selectionStart && !/\s/.test(area.value[area.selectionStart - 1]) ? ' @' : '@',
            )
            suggest()
          }}
        >
          <AtSign size={16} />{t('引用项目文件', 'Mention project files')}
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
    </div>
  {/if}
  {#if showUsage && command}
    <div class="usage" role="note">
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
  <div class="shelf">
    <button data-menu="project" class="project" title={app.cwd} onclick={() => toggle('project')}>
      <Folder size={15} /><span class="ellipsis">{basename(app.cwd)}</span><ChevronDown size={12} />
    </button>
    <ActivityBar />
  </div>
  <div class="box">
    {#if app.draft.files.length}
      <ImageStrip files={app.draft.files} lang={app.lang} onremove={removeImage} />
    {/if}
    <div class="editor">
      {#if view.files.length}
        <div bind:this={mirror} class="mirror" aria-hidden="true">
          {#each view.parts as p}{#if p.path || p.image}<mark
                data-image={p.image}
                title={p.image ? app.draft.files[p.image - 1]?.name : p.path}
              >
                {p.label}
              </mark>{:else}{p.label}{/if}{/each}
        </div>
      {/if}
      <textarea
        bind:this={area}
        value={view.value}
        readonly={app.connectingSend || app.rewindPending}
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
        onpaste={paste}
        onclick={() => {
          snapCaret()
          suggest()
        }}></textarea>
    </div>
    <div class="bar">
      <button class="icon" data-menu="more" title={t('添加', 'Add')} onclick={() => toggle('more')}>
        <Plus size={18} />
      </button>
      <button
        title={t('权限模式', 'Permissions') + ' · Shift+Tab / Alt+M'}
        aria-keyshortcuts="Shift+Tab Alt+M"
        data-menu="permission"
        class="mode"
        class:highRisk={app.permission === 'bypassPermissions'}
        onclick={() => toggle('permission')}
      >
        <CurrentModeIcon class="mode-icon" size={15} aria-hidden="true" /><span class="ellipsis">
          {app.status === 'off' && app.permission === 'default'
            ? t('权限', 'Permissions')
            : permissions().find((p) => p[0] === app.permission)?.[1] || app.permission}
        </span>
      </button>
      <div class="spacer"></div>
      <ContextMeter hideTip={!!menu || !!word} />
      <button
        data-menu="model"
        class="model"
        aria-expanded={menu === 'model'}
        onclick={() => toggle('model')}
        title={[modelLabel, effortLabel].filter(Boolean).join(' · ')}
      >
        <span class="ellipsis">{modelLabel}</span>
        {#if effortLabel && app.status === 'ready' && active?.supportsEffort !== false}<span
            class="effort"
          >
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
        {#if canSend && app.busy}<button
            class="icon"
            onclick={() => send(true)}
            title={t('排队发送', 'Queue message') + '  Ctrl+Enter'}
          >
            <ArrowUpToLine size={17} />
          </button>
          {#if !app.stopping}
            <button class="icon steer" onclick={() => send()} title={t('补充指令', 'Steer') + '  Enter'}>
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
      {:else}
        <button
          class="send"
          disabled={!canSend || app.configuring || app.connectingSend || app.rewindPending || app.busy}
          title={t('发送', 'Send')}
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
  .bar .steer {
    background: var(--hover);
    color: var(--ink);
    border-radius: 50%;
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
  .dragging .box {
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
  mark {
    color: transparent;
    background: color-mix(in srgb, var(--ink) 8%, transparent);
    border-radius: 4px;
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--ink) 8%, transparent);
    box-decoration-break: clone;
    -webkit-box-decoration-break: clone;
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
  textarea::placeholder {
    color: var(--subtle);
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
  .bar .send {
    margin-left: 6px;
    background: var(--ink);
    color: var(--bg);
    border-radius: 50%;
    height: 29px;
    width: 29px;
    flex: none;
  }
  .bar .send:hover {
    opacity: 0.85;
  }
  .bar .send:disabled {
    opacity: 0.5;
  }
  .bar .send:not(:disabled) {
    box-shadow: 0 1px 4px #19160f12;
  }
  .bar .mode {
    color: var(--muted);
  }
  .bar .highRisk {
    color: var(--accent);
  }
  .bar .model {
    max-width: 46%;
    gap: 5px;
  }
  .bar .effort {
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
    animation: appear 0.11s;
  }
  .floating.wide {
    width: 100%;
    animation: none;
  }
  .floating::-webkit-scrollbar-track {
    margin: 9px 0;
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
  .floating .steps {
    display: flex;
    flex-wrap: wrap;
    gap: 2px;
    margin: 3px 4px 4px;
    background: var(--hover);
    border-radius: 10px;
    padding: 3px;
  }
  .floating .steps button {
    font-size: 12px;
    justify-content: center;
    flex: 1;
    width: auto;
    padding: 6px 5px;
    color: var(--muted);
    border-radius: 7px;
  }
  .steps button.chosen,
  .steps button:hover {
    background: var(--panel);
    color: var(--ink);
    box-shadow: 0 1px 3px #0001;
  }
  @container (max-width: 540px) {
    .bar button {
      padding: 0 4px;
    }
    .bar .model {
      max-width: 49%;
    }
    .bar .mode {
      max-width: 32%;
    }
    .bar .send {
      margin-left: 1px;
    }
  }
</style>
