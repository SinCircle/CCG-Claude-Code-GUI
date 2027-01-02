<script lang="ts">
  import { tick, type Snippet } from 'svelte'
  import { invoke } from '@tauri-apps/api/core'
  import {
    Check,
    FileCode2,
    ImagePlus,
    Monitor,
    Sun,
    Moon,
    Pipette,
    RotateCcw,
    Download,
    Upload,
    X,
    Undo2,
  } from 'lucide-svelte'
  import Modal from '../Modal.svelte'
  import Segmented from '../Segmented.svelte'
  import PersonaPicker from './PersonaPicker.svelte'
  import { ui, t } from '../session.svelte'
  import {
    appearance,
    defaults,
    checkImage,
    packStyle,
    unpackStyle,
    storeAppearance,
    type Appearance,
  } from './personalization.svelte'
  import { presets, parseStyle, withColor, withPreset, paletteFor, template } from './styleFile'

  let { heading }: { heading: Snippet<[Snippet?]> } = $props()
  const app = $derived(ui.app)
  const current = $derived(appearance.value)
  const dark = $derived(appearance.dark)
  const colors = $derived(paletteFor(current.css, dark))
  const options = $derived(presets.map((p) => ({ ...p, colors: paletteFor(p.css, dark) })))
  const active = $derived(presets.find((p) => p.css === current.css))
  const file = $derived(current.css ? parseStyle(current.css) : null)
  const title = $derived(
    active
      ? t(active.zh, active.en)
      : file?.name === 'My theme' && !file.author
        ? t('我的样式', 'My theme')
        : file?.name,
  )
  const labels = $derived({
    bg: t('背景色', 'Background'),
    accent: t('强调色', 'Accent'),
    ink: t('正文颜色', 'Text color'),
  })
  let wallpaper: HTMLInputElement, importer: HTMLInputElement
  let editor = $state<HTMLTextAreaElement>()
  let personas = $state.raw<ReturnType<typeof PersonaPicker>>()
  let pending = $state(false)
  let previous = $state.raw<Appearance>()
  let editing = $state(false)
  let source = $state('')
  let error = $state('')
  let status = $state('')
  $effect(() => {
    if (!status) return
    const timer = window.setTimeout(() => (status = ''), 1800)
    return () => clearTimeout(timer)
  })
  let ask = $state<(leave: boolean) => void>()
  let strength = $derived(current.strength)
  const locked = $derived(pending || !appearance.ready)
  const themeLocked = $derived(locked || editing || personas?.open())
  const dirty = $derived((editing && source !== (current.css || template)) || !!personas?.dirty())

  export function busy() {
    return pending || !!personas?.pending() || dirty
  }
  export async function canLeave() {
    if (pending || personas?.pending() || ask) return false
    if (!dirty) return true
    return new Promise<boolean>((resolve) => (ask = resolve))
  }
  export async function escape() {
    if (!personas?.open()) return false
    if (await canLeave()) personas?.close()
    return true
  }
  function answer(leave: boolean) {
    ask?.(leave)
    ask = undefined
  }
  function reason(e: unknown) {
    switch (e instanceof Error ? e.message : String(e)) {
      case 'header':
        return t(
          '首行应为 /* @ccg-style 1 | 名称 | 作者 */',
          'Start with /* @ccg-style 1 | Name | Author */',
        )
      case 'rules':
        return t(
          '请检查 CSS 语法。仅支持本地、非嵌套的样式规则。',
          'Check the CSS. Only local, flat rules are supported.',
        )
      case 'selector':
        return t(
          '选择器不在样式规范中，请使用 :root 或支持的对话区域。',
          'Use :root or a supported chat selector.',
        )
      case 'color':
        return t(
          '配色变量须使用支持的名称和六位十六进制颜色。',
          'Use a supported palette token and a six-digit hex color.',
        )
      case 'property':
        return t('样式属性或值不受支持。', 'Unsupported CSS property or value.')
      case 'contrast':
        return t(
          '文字与底色过于接近，请提高对比度。',
          'Increase the contrast between text and background.',
        )
      case 'size':
        return t(
          'CSS 上限为 64 KB，整个样式文件上限为 24 MB。',
          'Use up to 64 KB of CSS and 24 MB per file.',
        )
      case 'persona_image':
        return t(
          '请使用可正常打开的 PNG 或 GIF，长宽不超过 2048 像素。',
          'Choose a valid PNG or GIF up to 2048 pixels per side.',
        )
      case 'persona_size':
        return t('每个形象的图片总大小不能超过 8 MB。', 'Use up to 8 MB of images per avatar.')
      case 'persona_count':
        return t('静态图和动态图各可选择 1 至 12 张。', 'Choose 1 to 12 images for each slot.')
      case 'persona_name':
        return t('形象名称应为 1 至 40 个字符。', 'Enter a name with 1 to 40 characters.')
      case 'conflict':
        return t('该名称已被使用，请换一个文件名。', 'That name is in use. Choose another filename.')
      case 'style_extension':
        return t('请使用 .ccg.css 扩展名。', 'Choose a .ccg.css file.')
      case 'picture':
        return t(
          '请选择 8 MB、2500 万像素以内的 PNG、JPEG 或 WebP 图片。',
          'Choose a PNG, JPEG or WebP up to 8 MB and 25 megapixels.',
        )
      default:
        return t(
          '操作失败，已保留原设置。请检查文件或可用空间。',
          'Your settings are unchanged. Check the file and available space.',
        )
    }
  }
  async function run(task: () => Promise<void>) {
    if (pending || !appearance.ready) return false
    pending = true
    status = error = ''
    try {
      await task()
      return true
    } catch (e) {
      error = reason(e)
      return false
    } finally {
      pending = false
    }
  }
  async function change(value: Appearance) {
    const old = current
    await storeAppearance(value)
    previous = old
  }
  function update(next: Partial<Appearance>) {
    return run(() => change({ ...current, ...next }))
  }
  async function pickColor(key: string, field: HTMLInputElement) {
    await run(() => change({ ...current, css: withColor(current.css, dark, key, field.value) }))
    field.value = colors[key]
  }
  function choose(part: 'bg' | 'accent', css: string) {
    return run(async () => {
      const next = withPreset(current.css, part, css)
      if (next !== current.css) await change({ ...current, css: next })
    })
  }
  async function openEditor(text = current.css || template) {
    status = error = ''
    source = text
    editing = true
    await tick()
    editor?.focus()
  }
  function cancelEditor() {
    editing = false
    source = error = status = ''
  }
  function applySource() {
    void run(async () => {
      const css = source.trim() + '\n'
      parseStyle(css)
      await change({ ...current, css })
      cancelEditor()
    })
  }
  function readFile(input: HTMLInputElement) {
    const selected = input.files?.[0]
    input.value = ''
    if (!selected) return
    void run(async () => {
      if (input === wallpaper) {
        await checkImage(selected)
        await change({ ...current, picture: selected })
      } else {
        await change(await unpackStyle(selected, current))
      }
    })
  }
  function exportFile() {
    void run(async () => {
      if (
        await invoke<boolean>('export_style', {
          css: await packStyle(current),
        })
      )
        status = t('已导出样式', 'Style exported')
    })
  }
</script>

{#snippet picker(key: 'bg' | 'accent' | 'ink')}
  {@const custom = !options.some((p) => p.colors[key] === colors[key])}
  {@const hint = dark ? t('调整深色模式', 'Edit dark mode') : t('调整浅色模式', 'Edit light mode')}
  <label class="picker" title={hint + ' · ' + colors[key]}>
    {#if key === 'ink' || custom}
      <span class="color" style:background-color={colors[key]}></span>{colors[key].toUpperCase()}
    {:else}
      <Pipette size={14} />{t('自定义', 'Custom')}
    {/if}
    <input
      aria-label={labels[key]}
      type="color"
      disabled={locked || editing}
      value={colors[key]}
      onchange={(e) => pickColor(key, e.currentTarget)}
    />
  </label>
{/snippet}

{#snippet actions()}
  <div class="buttons">
    {#if previous && !editing}
      <button
        class="icon"
        title={t('撤销上次更改', 'Undo last change')}
        aria-label={t('撤销上次更改', 'Undo last change')}
        disabled={themeLocked}
        onclick={() =>
          run(async () => {
            if (previous) await storeAppearance(previous)
            previous = undefined
          })}
      >
        <Undo2 size={16} />
      </button>
    {/if}
    <button
      class="settings-action"
      disabled={themeLocked}
      onclick={() => run(() => change({ ...defaults, groups: current.groups }))}
    >
      <RotateCcw size={14} />{t('恢复默认', 'Reset')}
    </button>
  </div>
{/snippet}
{@render heading(actions)}
<input
  hidden
  type="file"
  accept="image/png,image/jpeg,image/webp"
  bind:this={wallpaper}
  onchange={() => readFile(wallpaper)}
/>
<input hidden type="file" accept=".css" bind:this={importer} onchange={() => readFile(importer)} />
{#if appearance.failed}
  <p role="alert" class="settings-error">
    {t(
      '未能读取本机样式，可恢复默认后重试。',
      'Could not load the local style. Reset it and try again.',
    )}
  </p>
{/if}
<div class="settings-list">
  <div class="settings-row mode">
    <span class="settings-label">{t('外观', 'Theme')}</span>
    <Segmented
      label={t('外观', 'Theme')}
      value={app.theme}
      options={[
        { value: 'system', label: t('系统', 'System'), icon: Monitor },
        { value: 'light', label: t('浅色', 'Light'), icon: Sun },
        { value: 'dark', label: t('深色', 'Dark'), icon: Moon },
      ]}
      onchange={(v) => app.setTheme(v)}
    />
  </div>
  <PersonaPicker
    bind:this={personas}
    disabled={pending || !appearance.ready || editing}
    change={update}
    {reason}
  />
  <div class="settings-row surfaces">
    <div class="surface-head">
      <span class="settings-label">{labels.bg}</span>
      {@render picker('bg')}
    </div>
    <div class="presets" role="group" aria-label={labels.bg}>
      {#each options as option}
        {@const chosen = colors.bg === option.colors.bg}
        <button
          class="swatch"
          data-preset={option.id}
          disabled={locked || editing}
          aria-pressed={chosen}
          onclick={() => choose('bg', option.css)}
        >
          <span
            class="mini"
            aria-hidden="true"
            style:background-color={option.colors.bg}
            style:--text={option.colors.ink}
            style:--chip={option.colors.hover}
          >
            <span></span><i></i><i></i>
          </span>
          <span class="swatch-name">
            {t(option.zh, option.en)}
            {#if chosen}<Check size={13} strokeWidth={2.4} />{/if}
          </span>
        </button>
      {/each}
    </div>
  </div>
  <div class="settings-row palette">
    <span class="settings-label">{labels.accent}</span>
    <div class="picks" role="group" aria-label={labels.accent}>
      {#each options as option}
        {@const name = t(option.accent[0], option.accent[1])}
        <button
          class="accent"
          data-accent={option.id}
          title={name}
          aria-label={name}
          aria-pressed={colors.accent === option.colors.accent}
          disabled={locked || editing}
          onclick={() => choose('accent', option.css)}
        >
          <span class="color" style:background-color={option.colors.accent}></span>
        </button>
      {/each}
      {@render picker('accent')}
    </div>
  </div>
  <div class="settings-row">
    <span class="settings-label">{labels.ink}</span>
    {@render picker('ink')}
  </div>
  <div class="settings-row backdrop">
    {#if current.picture}<div
        class="style-sample"
        style:--ccg-veil={100 - strength + '%'}
        aria-hidden="true"
      >
        Aa
      </div>{/if}
    <div class="copy">
      <div class="settings-label">{t('对话背景图', 'Chat wallpaper')}</div>
    </div>
    <div class="buttons">
      <button class="settings-action" disabled={locked} onclick={() => wallpaper.click()}>
        <ImagePlus size={15} />{current.picture ? t('更换', 'Change') : t('选择图片', 'Choose image')}
      </button>
      {#if current.picture}<button
          class="icon"
          title={t('移除图片', 'Remove image')}
          aria-label={t('移除图片', 'Remove image')}
          disabled={locked}
          onclick={() => update({ picture: undefined })}
        >
          <X size={15} />
        </button>{/if}
    </div>
  </div>
  {#if current.picture}
    <div class="settings-row">
      <label for="ccg-strength" class="settings-label">{t('图片不透明度', 'Image opacity')}</label>
      <div class="buttons">
        <input
          id="ccg-strength"
          type="range"
          min="3"
          max="40"
          disabled={locked}
          bind:value={strength}
          onchange={(e) =>
            update({ strength: e.currentTarget.valueAsNumber }).then(
              () => (strength = current.strength),
            )}
        />
        <output for="ccg-strength">{strength}%</output>
      </div>
    </div>
  {/if}
</div>

<div class="settings-toolbar">
  <h2>{t('样式文件', 'Style file')}</h2>
  <button class="settings-action secondary" disabled={themeLocked} onclick={() => importer.click()}>
    <Download size={14} />{t('导入', 'Import')}
  </button>
  <button class="settings-action secondary" disabled={themeLocked} onclick={exportFile}>
    <Upload size={14} />{t('导出', 'Export')}
  </button>
</div>
<div class="settings-list">
  {#if editing}
    <div class="code">
      <div class="settings-note">
        {t(
          '使用 .ccg.css v1 格式。修改配色变量或对话样式，应用后生效。',
          'Edit .ccg.css v1 palette tokens or chat styles, then apply.',
        )}
      </div>
      <textarea
        bind:this={editor}
        aria-label="CSS"
        bind:value={source}
        readonly={pending}
        spellcheck="false"
        wrap="off"
        onkeydown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
            e.preventDefault()
            e.stopPropagation()
            applySource()
          }
        }}></textarea>
      <div class="buttons">
        <button class="settings-action" disabled={pending} onclick={cancelEditor}>
          {t('取消', 'Cancel')}
        </button>
        <button class="settings-action primary" disabled={locked} onclick={applySource}>
          {t('应用样式', 'Apply style')}
        </button>
      </div>
    </div>
  {:else}
    <div class="settings-row file">
      <FileCode2 size={18} />
      <div class="copy">
        <div class="settings-label">{title}</div>
        <div class="settings-note">
          {file?.author || (active ? 'CCG' : t('自定义', 'Custom'))} · .ccg.css v1
        </div>
      </div>
      <button class="settings-action" disabled={themeLocked} onclick={() => openEditor()}>
        {t('编辑 CSS', 'Edit CSS')}
      </button>
    </div>
  {/if}
</div>
{#if error}<div class="settings-error" role="alert">{error}</div>{:else if status}<div
    class="settings-note feedback"
    role="status"
  >
    {status}
  </div>{/if}
{#if ask}
  <Modal title={t('放弃未保存的修改？', 'Discard unsaved changes?')} cancel={() => answer(false)}>
    <div class="settings-note">{personas?.open() ? t('形象', 'Avatar') : 'CSS'}</div>
    {#snippet actions()}
      <button class="secondary" onclick={() => answer(false)}>{t('继续编辑', 'Keep editing')}</button>
      <button class="primary danger" onclick={() => answer(true)}>
        {t('放弃修改', 'Discard changes')}
      </button>
    {/snippet}
  </Modal>
{/if}

<style>
  .settings-list .settings-row.surfaces {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 11px;
  }
  .surface-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .presets {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 12px;
  }
  .swatch {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    justify-content: stretch;
    min-width: 0;
    gap: 6px;
    padding: 0;
    background: transparent;
    font: var(--ui-font);
    color: var(--muted);
  }
  .swatch-name,
  .buttons,
  .picks,
  .picker {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .swatch-name {
    justify-content: center;
    white-space: nowrap;
  }
  .swatch[aria-pressed='true'] {
    color: var(--ink);
    font-weight: 550;
  }
  .swatch :global(svg) {
    color: var(--accent-text);
  }
  .mini {
    display: grid;
    align-content: center;
    gap: 6px;
    min-height: 66px;
    width: 100%;
    padding: 10px 12%;
    border-radius: 12px;
    border: 1px solid color-mix(in srgb, var(--text) 14%, transparent);
  }
  .mini span {
    height: 16px;
    width: 53%;
    margin-left: auto;
    border-radius: 10px;
    background: var(--chip);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--text) 6%, transparent);
  }
  .mini i {
    height: 4px;
    width: 80%;
    border-radius: 4px;
    background: color-mix(in srgb, var(--text) 45%, transparent);
  }
  .mini i:last-child {
    width: 51%;
    background: var(--accent);
  }
  .swatch:hover .mini {
    border-color: var(--accent);
  }
  .swatch[aria-pressed='true'] .mini {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .picks {
    gap: 4px;
    flex-wrap: wrap;
    justify-content: end;
  }
  .picker {
    position: relative;
    min-height: 28px;
    font: var(--ui-font);
    color: var(--muted);
    cursor: pointer;
    border-radius: 6px;
    white-space: nowrap;
  }
  .picker:hover {
    color: var(--ink);
  }
  .picks .picker {
    margin-left: 12px;
  }
  .accent {
    width: 30px;
    height: 30px;
    padding: 0;
    border-radius: 50%;
    background: transparent;
    display: grid;
    place-items: center;
  }
  .accent:hover {
    background: var(--hover);
  }
  .color {
    display: block;
    width: 19px;
    height: 19px;
    border-radius: 50%;
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ink) 18%, transparent);
  }
  .accent[aria-pressed='true'] .color {
    outline: 1.5px solid var(--ink);
    outline-offset: 2px;
  }
  .picker:focus-within {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .picker input {
    position: absolute;
    inset: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    opacity: 0;
    cursor: pointer;
  }
  .copy {
    flex: 1;
    min-width: 0;
  }
  .file :global(svg) {
    color: var(--muted);
  }
  .style-sample {
    display: grid;
    place-items: center;
    flex: none;
    width: 60px;
    height: 43px;
    border-radius: 7px;
    box-shadow: inset 0 0 0 1px var(--line);
    font-weight: 550;
  }
  .buttons {
    justify-content: flex-end;
  }
  input[type='range'] {
    width: min(30cqw, 175px);
    accent-color: var(--accent);
  }
  output {
    min-width: 38px;
    text-align: right;
    font: var(--ui-font);
    font-variant-numeric: tabular-nums;
  }
  .code {
    padding: 14px var(--inset);
  }
  textarea {
    display: block;
    width: 100%;
    height: clamp(155px, 30vh, 320px);
    margin: 12px 0;
    padding: 12px 14px;
    resize: vertical;
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 9px;
    font: 13px/1.55 var(--mono);
    tab-size: 2;
  }
  .feedback {
    margin-top: 10px;
  }
  @container settings (max-width:510px) {
    .presets {
      gap: 8px;
    }
    .mini {
      min-height: 58px;
    }
    .picks {
      gap: 0;
    }
    .picks .picker {
      margin-left: 6px;
    }
    .palette,
    .mode,
    .backdrop {
      flex-wrap: wrap;
    }
    .backdrop .copy {
      flex-basis: 150px;
    }
  }
</style>
