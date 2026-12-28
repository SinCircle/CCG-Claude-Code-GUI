import { invoke } from '@tauri-apps/api/core'

export type PluginTab = 'list' | 'catalog' | 'markets'
export type Scope = 'user' | 'project' | 'local'
export type PluginChange = {
  action:
    | 'install'
    | 'enable'
    | 'disable'
    | 'uninstall'
    | 'update'
    | 'addMarket'
    | 'updateMarket'
    | 'removeMarket'
  target: string
  scope?: Scope
}
export type Plugin = {
  id: string
  displayName?: string
  description?: string
  source?: string
  scope?: string
  version?: string
  updateVersion?: string
  enabled?: boolean
  isMod?: boolean
  hasErrors?: boolean
}
export type Market = { name: string; source?: string; scope?: string }

export function scopeOf(scope?: string): Scope | undefined {
  if (scope === 'user' || scope === 'local' || scope === 'project') return scope
}

export function pluginRow(item: Plugin) {
  const [short, market] = item.id.split('@')
  const name = item.displayName || short
  const scope = scopeOf(item.scope)
  const builtin = market === 'builtin'
  const editable = !!scope && typeof item.enabled === 'boolean'
  return {
    ...item,
    name,
    market,
    scope,
    builtin,
    editable,
    removable: editable && !builtin && market !== 'skills-dir',
    key: item.id + ':' + item.scope,
    search: [item.id, name, item.description, item.isMod ? 'mod 模组' : '', item.source]
      .join(' ')
      .toLowerCase(),
  }
}

type Row = ReturnType<typeof pluginRow>

// Keep only the current workspace. Reopening settings must not spawn another
// CLI or parse thousands of catalog entries while the first request is alive.
let recent: PluginLibrary | undefined
let expiry: ReturnType<typeof setTimeout> | undefined
export function pluginLibraryFor(cwd: string) {
  clearTimeout(expiry)
  if (recent?.cwd !== cwd) recent = new PluginLibrary(cwd)
  return recent
}

export function releasePluginLibrary(library: PluginLibrary) {
  if (recent !== library) return
  clearTimeout(expiry)
  expiry = setTimeout(() => {
    recent = undefined
  }, 30_000)
}

type Page = { plugins: Row[]; markets: Market[] }
type CachedPage = { pending: Promise<Page>; page?: Page; expires: number }

function rows(items: Plugin[], installed: boolean) {
  const unique = new Map<string, Row>()
  for (const item of items) {
    const row = pluginRow(item)
    unique.set(row.key, row)
  }
  const result = Array.from(unique.values())
  // Match the preview's order. Built-ins only exist in the CLI response.
  if (installed)
    result.sort((a, b) => Number(a.builtin) - Number(b.builtin) || a.key.localeCompare(b.key))
  return result
}

export class PluginLibrary {
  constructor(readonly cwd: string) {}
  tab = $state<PluginTab>('list')
  plugins = $state.raw<Row[]>([])
  markets = $state.raw<Market[]>([])
  loading = $state(false)
  preview = $state(false)
  changing = $state.raw<PluginChange>()
  problem = $state('')
  private sequence = 0
  private pages = new Map<PluginTab, CachedPage>()

  private request<T>(request: { action: PluginTab | 'preview' } | PluginChange) {
    return invoke<T>('plugin_request', { cwd: this.cwd, request })
  }

  private async fetch(tab: PluginTab): Promise<Page> {
    if (tab === 'markets') return { markets: await this.request<Market[]>({ action: tab }), plugins: [] }
    const items = await this.request<Plugin[]>({ action: tab })
    return { plugins: rows(items, tab === 'list'), markets: [] }
  }

  private page(tab: PluginTab, refresh: boolean) {
    const cached = this.pages.get(tab)
    if (cached && (!cached.page || (!refresh && cached.expires > Date.now()))) return cached
    const entry: CachedPage = { pending: this.fetch(tab), expires: 0 }
    this.pages.set(tab, entry)
    entry.pending.then(
      (page) => {
        entry.page = page
        entry.expires = Date.now() + (tab === 'catalog' ? 300_000 : 30_000)
      },
      () => {
        if (this.pages.get(tab) === entry) this.pages.delete(tab)
      },
    )
    return entry
  }

  async load(tab = this.tab, refresh = false) {
    if (this.changing) return
    return this.read(tab, refresh)
  }

  private async read(tab: PluginTab, refresh: boolean) {
    const ticket = ++this.sequence
    if (tab !== this.tab) {
      this.plugins = []
      this.markets = []
      this.preview = false
    }
    this.tab = tab
    this.problem = ''
    const entry = this.page(tab, refresh)
    this.loading = !entry.page
    if (tab === 'list' && this.loading && !this.plugins.length) {
      void this.request<Plugin[]>({ action: 'preview' })
        .then((items) => {
          if (ticket !== this.sequence || !this.loading || !items?.length) return
          this.plugins = rows(items, true)
          this.preview = true
        })
        .catch(() => {}) // The CLI result is authoritative if the local index can't be read.
    }
    try {
      const data = entry.page ?? (await entry.pending)
      if (ticket !== this.sequence) return
      this.plugins = data.plugins
      this.markets = data.markets
      this.preview = false
    } catch (e) {
      if (ticket === this.sequence) {
        this.problem = String(e)
        if (this.preview) this.plugins = []
        this.preview = false
        if (tab === 'list') this.plugins = this.plugins.map((p) => ({ ...p, updateVersion: undefined }))
      }
    } finally {
      if (ticket === this.sequence) this.loading = false
    }
  }

  async change(op: PluginChange) {
    if (this.changing || this.loading) return
    this.changing = op
    this.problem = ''
    try {
      const result = await this.request<{ current: boolean }>(op)
      this.pages.delete('list')
      if (op.action === 'install' && this.tab === 'catalog') {
        this.plugins = this.plugins.filter((row) => row.id !== op.target)
        const page = this.pages.get('catalog')?.page
        if (page) page.plugins = this.plugins
      } else {
        if (op.action !== 'enable' && op.action !== 'disable') this.pages.delete('catalog')
        // Retain the visible rows and pending switch until the CLI confirms
        // the new state, including dependencies and higher-precedence settings.
        await this.read(this.tab, true)
      }
      return result
    } catch (e) {
      this.problem = String(e)
    } finally {
      this.changing = undefined
    }
  }
}
