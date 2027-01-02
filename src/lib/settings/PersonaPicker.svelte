<script lang="ts">
  import { tick } from 'svelte'
  import { prefersReducedMotion } from 'svelte/motion'
  import { ImagePlus, Pencil, Plus, Shuffle, Trash2, X } from 'lucide-svelte'
  import { t } from '../session.svelte'
  import { disclose } from '../motion'
  import Mark from '../Mark.svelte'
  import Modal from '../Modal.svelte'
  import Choice from './Choice.svelte'
  import { appearance } from './personalization.svelte'
  import {
    builtins,
    checkBudget,
    maxPictures,
    nameTaken,
    nextName,
    pick,
    preparePicture,
    validName,
    type Library,
    type Persona,
    type Pictures,
    type Slot,
  } from './persona'

  let {
    disabled,
    change,
    reason,
  }: {
    disabled: boolean
    change: (next: Library) => Promise<boolean>
    reason: (e: unknown) => string
  } = $props()
  const current = $derived(appearance.persona)
  const groups = $derived(appearance.value.groups ?? [])
  const choices = $derived([...builtins, ...groups])
  const custom = $derived(groups.some((p) => p.id === current.id))
  const options = $derived([
    ...choices.map((p) => [p.id, p.name]),
    ['new', t('新建形象…', 'New avatar…')],
    ...(custom ? [['edit', t('编辑当前形象…', 'Edit current avatar…')]] : []),
  ])
  const slots: Slot[] = ['still', 'motion']
  let original = $state.raw<Persona>()
  let draft = $state.raw<Persona>()
  let name = $state('')
  let nameField = $state<HTMLInputElement>()
  let panel: HTMLDivElement
  const inputs: Partial<Record<Slot, HTMLInputElement>> = {}
  let replacing: number | undefined
  let uploads = $state.raw<Partial<Record<Slot, Blob[]>>>({})
  let removing = $state(false)
  let loading = $state(false)
  let error = $state('')
  const locked = $derived(disabled || loading)
  const editing = $derived(!!draft && draft.id === current.id)
  const nameError = $derived(
    !name.trim()
      ? ''
      : !validName(name.trim())
        ? reason(Error('persona_name'))
        : nameTaken(name.trim(), groups, draft?.id)
          ? t('这个名称已被使用，请换一个。', 'That name is already in use.')
          : '',
  )

  export function open() {
    return !!draft
  }
  export function pending() {
    return loading
  }
  export function dirty() {
    return draft && (name !== original?.name || draft !== original)
  }

  async function choose(key: string) {
    if (locked) return
    if (key !== 'new' && key !== 'edit') {
      await change({ persona: key })
      return
    }
    error = ''
    original =
      key === 'edit'
        ? current
        : {
            ...(custom ? builtins[0] : current),
            id: crypto.randomUUID(),
            name: nextName(t('我的形象', 'My avatar'), groups),
          }
    uploads = {}
    for (const slot of slots) {
      const pool = original[slot]
      if (Array.isArray(pool)) uploads[slot] = pool
    }
    draft = original
    name = original.name
    await tick()
    nameField?.focus({ preventScroll: true })
    nameField?.select()
  }
  export function close() {
    draft = original = undefined
    removing = false
    error = ''
    void tick().then(() =>
      panel.querySelector<HTMLButtonElement>('.choice')?.focus({ preventScroll: true }),
    )
  }
  async function save() {
    if (!draft || locked || !name.trim() || nameError) return
    const item = { ...draft, name: name.trim() }
    if (
      await change({
        persona: item.id,
        groups: editing ? groups.map((p) => (p.id === item.id ? item : p)) : [...groups, item],
      })
    )
      close()
  }
  async function remove() {
    removing = false
    if (
      editing &&
      (await change({ persona: 'claude', groups: groups.filter((p) => p.id !== current.id) }))
    )
      close()
  }
  function setPool(slot: Slot, pool: Pictures) {
    if (!draft) return
    const updated = { ...draft, [slot]: pool }
    try {
      checkBudget(updated)
    } catch (e) {
      error = reason(e)
      return
    }
    if (Array.isArray(pool)) uploads = { ...uploads, [slot]: pool }
    error = ''
    draft = updated
  }
  function without(slot: Slot, images: Blob[], at: number) {
    const rest = images.filter((_, i) => i !== at)
    if (!rest.length) uploads = { ...uploads, [slot]: undefined }
    setPool(slot, rest.length ? rest : 'claude')
  }
  function select(slot: Slot, at?: number) {
    const field = inputs[slot]
    if (!field) return
    replacing = at
    field.multiple = at === undefined
    field.click()
  }
  async function add(slot: Slot, input: HTMLInputElement) {
    const files = Array.from(input.files ?? [])
    const at = replacing
    replacing = undefined
    input.multiple = true
    input.value = ''
    if (!draft || locked || !files.length) return
    const images = [...(uploads[slot] ?? [])]
    loading = true
    error = ''
    try {
      if (images.length + files.length - Number(at !== undefined) > maxPictures)
        throw Error('persona_count')
      for (const file of files) {
        const image = await preparePicture(file, slot)
        if (at === undefined) images.push(image)
        else images[at] = image
        checkBudget({ ...draft, [slot]: images })
      }
      setPool(slot, images)
    } catch (e) {
      error = reason(e)
    } finally {
      loading = false
    }
  }
</script>

{#snippet leading(id: string, highlight: boolean)}
  {@const group = choices.find((p) => p.id === id)}
  {#if group}
    {@const play = highlight && !prefersReducedMotion.current}
    <Mark size={18} preview={pick(play ? group.motion : group.still, 0)} active={play} />
  {:else if id === 'new'}
    <Plus size={18} />
  {:else}
    <Pencil size={17} />
  {/if}
{/snippet}

<div class="settings-row persona" bind:this={panel}>
  <div class="line">
    <span class="settings-label">{t('形象', 'Avatar')}</span>
    {#if draft}
      <input
        class="name"
        bind:this={nameField}
        bind:value={name}
        aria-label={t('形象名称', 'Avatar name')}
        placeholder={t('形象名称', 'Avatar name')}
        aria-invalid={!!nameError}
        disabled={locked}
        maxlength="40"
        onkeydown={(e) => {
          if (e.isComposing) return
          if (e.key === 'Enter') void save()
        }}
      />
    {:else}
      <Choice
        label={t('形象', 'Avatar')}
        value={current.id}
        {options}
        {leading}
        divider={choices.length}
        {disabled}
        {choose}
      />
    {/if}
  </div>
  {#if draft}
    {@const item = draft}
    <div
      class="details"
      transition:disclose
      onoutroend={() => {
        if (!draft) uploads = {}
      }}
    >
      {#each slots as slot}
        {@const pool = item[slot]}
        {@const images = uploads[slot] ?? []}
        {@const motion = slot === 'motion'}
        {@const label = motion ? t('动态图', 'Animated') : t('静态图', 'Static')}
        {@const addLabel = t('添加' + label, 'Add ' + label.toLowerCase() + ' images')}
        <div class="line pool" data-pool={slot}>
          <div class="caption">
            <span>{label}</span>
            {#if Array.isArray(pool) && pool.length > 1}
              <span class="shuffle">
                <Shuffle size={13} />{t(pool.length + ' 张随机', 'Shuffle ' + pool.length)}
              </span>
            {/if}
          </div>
          <div class="tiles" role="group" aria-label={label}>
            {#each builtins as b}
              <button
                type="button"
                class="tile"
                title={b.name}
                aria-label={b.name}
                aria-pressed={b.id === pool}
                disabled={locked}
                onclick={() => setPool(slot, b[slot])}
              >
                <Mark preview={pick(b[slot])} active={motion} size={21} />
              </button>
            {/each}
            {#each images as file, i (file)}
              {@const selected = pool === images}
              {@const removeLabel = t(
                '移除' + label + ' ' + (i + 1),
                'Remove ' + label.toLowerCase() + ' image ' + (i + 1),
              )}
              {@const actionLabel = selected
                ? t(
                    '替换' + label + ' ' + (i + 1),
                    'Replace ' + label.toLowerCase() + ' image ' + (i + 1),
                  )
                : t('使用已添加的' + label, 'Use uploaded ' + label.toLowerCase() + ' images')}
              <div class="uploaded">
                <button
                  class="tile"
                  aria-pressed={selected}
                  title={actionLabel}
                  aria-label={actionLabel}
                  disabled={locked}
                  onclick={() => (selected ? select(slot, i) : setPool(slot, images))}
                >
                  <Mark preview={file} active={motion} size={26} />
                </button>
                {#if selected}
                  <button
                    class="cross"
                    title={removeLabel}
                    aria-label={removeLabel}
                    disabled={locked}
                    onclick={() => without(slot, images, i)}
                  >
                    <X size={12} />
                  </button>
                {/if}
              </div>
            {/each}
            <button
              class="tile add"
              disabled={locked || images.length >= maxPictures}
              title={addLabel}
              aria-label={addLabel}
              onclick={() => select(slot)}
            >
              <ImagePlus size={17} />
            </button>
            <input
              hidden
              type="file"
              accept="image/png,image/gif,.png,.gif"
              multiple
              bind:this={inputs[slot]}
              onchange={(e) => add(slot, e.currentTarget)}
            />
          </div>
        </div>
      {/each}
      <div class="settings-note">
        {t(
          '支持 PNG 和 GIF。选择多张时，每次显示随机选一张。',
          'Choose PNG or GIF files. With multiple images, one is picked at random each time.',
        )}
      </div>
      {#if nameError || error}<div role="alert" class="settings-error">{nameError || error}</div>{/if}
      <div class="actions">
        {#if editing}
          <button
            class="icon delete"
            title={t('删除形象', 'Delete avatar')}
            aria-label={t('删除形象', 'Delete avatar')}
            disabled={locked}
            onclick={() => (removing = true)}
          >
            <Trash2 size={15} />
          </button>
        {/if}
        <button class="settings-action" disabled={locked} onclick={close}>{t('取消', 'Cancel')}</button>
        <button
          class="settings-action primary"
          disabled={locked || !!nameError || !name.trim()}
          onclick={save}
        >
          {editing ? t('保存', 'Save') : t('保存并使用', 'Save and use')}
        </button>
      </div>
    </div>
  {/if}
</div>
{#if removing}
  <Modal title={t('删除这个形象？', 'Delete this avatar?')} cancel={() => (removing = false)}>
    <div class="settings-note">
      {current.name} · {t('删除后将使用 Claude。', 'CCG will switch to Claude.')}
    </div>
    {#snippet actions()}
      <button class="secondary" onclick={() => (removing = false)}>{t('取消', 'Cancel')}</button>
      <button class="primary danger" onclick={remove}>{t('删除', 'Delete')}</button>
    {/snippet}
  </Modal>
{/if}

<style>
  :global(.settings-list) .settings-row.persona {
    display: block;
  }
  .line,
  .tiles,
  .caption,
  .actions,
  .shuffle {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .line {
    justify-content: space-between;
    min-width: 0;
  }
  .line :global(.choice) {
    max-width: min(65%, 280px);
  }
  .name {
    width: min(58%, 240px);
    min-width: 0;
    height: 31px;
    border-radius: 8px;
    box-shadow: inset 0 0 0 1px var(--line);
    padding: 0 10px;
    font: var(--ui-font);
  }
  .name:focus {
    box-shadow: inset 0 0 0 1.5px var(--accent);
  }
  .pool {
    padding-top: 14px;
  }
  .caption {
    font: var(--ui-font);
    flex-wrap: wrap;
    gap: 4px 10px;
  }
  .shuffle {
    font: var(--meta-font);
    color: var(--muted);
    gap: 4px;
  }
  .tiles {
    flex-wrap: wrap;
    justify-content: end;
    gap: 9px;
    max-width: 70%;
  }
  .tile {
    width: 36px;
    height: 36px;
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 10px;
  }
  .tile:hover {
    background: var(--hover);
  }
  .tile[aria-pressed='true'] {
    outline: 1.5px solid var(--accent);
    outline-offset: 1px;
  }
  .add {
    border-style: dashed;
    color: var(--muted);
    background: none;
  }
  .uploaded {
    position: relative;
  }
  .uploaded :global(img) {
    border-radius: 5px;
  }
  .cross {
    display: grid;
    place-items: center;
    position: absolute;
    top: -6px;
    right: -6px;
    background: var(--ink);
    color: var(--bg);
    border-radius: 50%;
    width: 17px;
    height: 17px;
    opacity: 0;
    pointer-events: none;
    transition: opacity 130ms var(--ease-out);
  }
  .uploaded:is(:hover, :focus-within) .cross {
    opacity: 1;
    pointer-events: auto;
  }
  @media (hover: none) {
    .cross {
      opacity: 1;
      pointer-events: auto;
    }
  }
  .details .settings-note {
    margin-top: 14px;
  }
  .actions {
    margin-top: 14px;
    justify-content: flex-end;
    gap: 7px;
  }
  .delete {
    margin-right: auto;
    color: var(--muted);
  }
  .delete:hover {
    color: var(--red);
  }
  @container settings (max-width:440px) {
    .pool {
      align-items: flex-start;
      flex-wrap: wrap;
    }
    .caption {
      min-height: 36px;
    }
    .tiles {
      max-width: 100%;
    }
  }
</style>
