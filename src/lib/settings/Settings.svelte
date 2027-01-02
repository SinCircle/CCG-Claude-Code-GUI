<script lang="ts">
  import { onMount, untrack, type Snippet } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import {
    Settings2,
    Palette,
    SlidersHorizontal,
    ChartNoAxesColumn,
    Keyboard,
    Server,
    Puzzle,
    Webhook,
    BookOpen,
    FileText,
    TextQuote,
    Brain,
    Info,
    X,
  } from 'lucide-svelte'
  import { t, ui } from '../session.svelte'
  import { dailyUpdates } from '../dailyUpdates.svelte'
  import { onboarding } from '../onboarding.svelte'
  import { surface } from '../motion'
  import Toast from '../Toast.svelte'
  import Sidebar from '../Sidebar.svelte'
  import General from './General.svelte'
  import Appearance from './Appearance.svelte'
  import About from './About.svelte'
  import Shortcuts from './Shortcuts.svelte'
  import Files from './Files.svelte'
  import Mcp from './Mcp.svelte'
  import Plugins from './Plugins.svelte'
  import Hooks from './Hooks.svelte'
  import Preferences from './Preferences.svelte'
  import Usage from './Usage.svelte'

  const app = $derived(ui.app)
  const pages = $derived([
    {
      id: 'general',
      icon: Settings2,
      title: t('通用', 'General'),
      terms:
        '界面语言 外观 主题 时间分隔 无操作自动拒绝 超时 倒计时 审批 提问 自动生成会话标题 命名 系统通知 前台 其他会话 焦点 通知声音 提示音 显示通知预览 内容 静音 隐私 自动更新 版本 安装 资源管理器右键菜单 对话宽度 正文字号 字体 消息 新会话 默认项目文件夹 默认目录 路径 language theme appearance system notifications other chats foreground focus notification sound chime mute show notification previews privacy timestamps time markers timeout auto-deny unanswered requests question approval timer session title generate chat titles explorer context menu update cli install windows dark light chat width message text size font new chats default project folder directory path CCG GitHub release version',
    },
    {
      id: 'appearance',
      icon: Palette,
      title: t('个性化', 'Personalization'),
      terms:
        '样式 风格 主题 配色 背景色 强调色 正文颜色 背景图 壁纸 外观 文件 导入 导出 形象 图标 头像 静态图 动态图 随机图片 Claude DeepSeek PNG GIF Avatar icon animation CSS theme colors background accent text wallpaper styles appearance import export',
    },
    {
      id: 'keys',
      icon: Keyboard,
      title: t('快捷键', 'Keyboard shortcuts'),
      terms: '快捷键 keyboard shortcuts hotkeys',
    },
    {
      id: 'about',
      icon: Info,
      title: t('关于', 'About'),
      terms:
        'CCG 关于 版本 更新日志 更新记录 历史版本 首次启动引导 重新运行 安装 配置 第三方 许可 项目主页 仓库 反馈 问题 建议 about version changelog release notes updates setup OOBE onboarding first run licenses notices GitHub repository star issue bugs suggestions feedback',
    },
    {
      id: 'preferences',
      icon: SlidersHorizontal,
      title: t('对话偏好', 'Chat preferences'),
      terms:
        'Claude Code 偏好设置 回复语言 输出风格 CCG 精简 CCG Concise 主动推进 解释 学习 上下文与工具 自动压缩上下文 动态工作流 PowerShell 工具 命令 pwsh CLAUDE_CODE_USE_POWERSHELL_TOOL response language output style outputStyle proactive explanatory learning auto-compact context autoCompactEnabled dynamic workflows enableWorkflows',
    },
    {
      id: 'usage',
      icon: ChartNoAxesColumn,
      title: t('使用统计', 'Usage'),
      terms:
        '统计 使用量 用量 每日趋势 消息发送时段 活跃会话 工具调用 累计耗时 时长 模型用量 缓存 输入 输出 usage statistics stats activity history tokens cache models tools messages by hour sessions time spent duration',
    },
    {
      id: 'mcp',
      icon: Server,
      title: t('MCP 服务器', 'MCP servers'),
      terms: '服务器 工具 连接 mcp tools servers integrations',
    },
    {
      id: 'plugins',
      icon: Puzzle,
      title: t('插件', 'Plugins'),
      terms: '插件市场 扩展 安装 启用 停用 卸载 更新 模组 plugins mods extensions marketplace install',
    },
    {
      id: 'hooks',
      icon: Webhook,
      title: 'Hooks',
      terms: '钩子 自动化 触发器 事件 匹配 命令 hooks matcher event command http',
    },
    {
      id: 'skills',
      icon: BookOpen,
      title: t('技能', 'Skills'),
      terms: '技能 命令 skills slash SKILL.md',
    },
    {
      id: 'prompts',
      icon: TextQuote,
      title: t('系统提示词', 'System prompts'),
      terms: '额外提示词 附加 预设 导入 文本文件 extra prompts presets system prompts txt md',
    },
    {
      id: 'instructions',
      icon: FileText,
      title: 'CLAUDE.md',
      terms:
        '指令 规则 全局 项目 适配 提示词 进度 汇报 文件链接 CCG instructions prompt rules claude.local.md',
    },
    {
      id: 'memory',
      icon: Brain,
      title: t('记忆', 'Memory'),
      terms: '自动记忆 memory.md auto memory',
    },
  ] as const)
  type Page = (typeof pages)[number]['id']
  let current = $state<Page>(untrack(() => app.settingsPage))
  let visitedUsage = $state(false)
  let query = $state('')
  let area: HTMLElement
  let sidebar: ReturnType<typeof Sidebar>
  let editing = $state(false)
  let saved = $state(false)
  $effect(() => {
    if (!saved) return
    if (editing) {
      saved = false
      return
    }
    const timer = window.setTimeout(() => (saved = false), 1600)
    return () => clearTimeout(timer)
  })
  let files = $state.raw<ReturnType<typeof Files>>()
  let preferences = $state.raw<ReturnType<typeof Preferences>>()
  let styleEditor = $state.raw<ReturnType<typeof Appearance>>()
  let plugins = $state.raw<ReturnType<typeof Plugins>>()
  let pluginSearch = $state('')
  let hooks = $state.raw<ReturnType<typeof Hooks>>()
  const selected = $derived(pages.find((p) => p.id === current)!)
  const compact = new MediaQuery('(max-width: 699px)')
  const groups = $derived(
    [
      { title: t('应用', 'Application'), items: pages.slice(0, 4) },
      { title: 'Claude Code', items: pages.slice(4) },
    ]
      .map((g) => ({
        ...g,
        items: g.items.filter(
          (p) =>
            compact.current ||
            (p.title + ' ' + p.terms).toLowerCase().includes(query.trim().toLowerCase()),
        ),
      }))
      .filter((g) => g.items.length),
  )
  onMount(() => {
    if (!sidebar.focusSearch())
      document.querySelector<HTMLElement>('.section-link[aria-current]')?.focus({ preventScroll: true })
  })
  async function select(page: Page, pluginId = '') {
    if (preferences?.saving() || plugins?.busy() || hooks?.busy()) return
    if (current === page) {
      query = ''
      return
    }
    if (files && !(await files.canLeave())) return
    if (styleEditor && !(await styleEditor.canLeave())) return
    editing = saved = false
    pluginSearch = pluginId
    current = page
    if (page === 'usage') visitedUsage = true
    query = ''
    area.scrollTop = 0
  }
  export function blocksRestart() {
    return (
      !!files?.blocksRestart() ||
      !!preferences?.saving() ||
      !!styleEditor?.busy() ||
      !!plugins?.busy() ||
      !!hooks?.busy()
    )
  }
  export async function close() {
    if (preferences?.saving() || plugins?.busy() || hooks?.busy()) return
    if (files && !(await files.canLeave())) return
    if (styleEditor && !(await styleEditor.canLeave())) return
    app.panel = ''
  }
  export async function escape() {
    if (query && !compact.current) {
      query = ''
      return
    }
    if (files && (await files.escape())) return
    if (styleEditor && (await styleEditor.escape())) return
    await close()
  }
</script>

{#if saved}
  <Toast kind="success" message={t('已保存', 'Saved')} />
{/if}
<div class="settings" inert={onboarding.active} transition:surface|global={'dialog'}>
  <Sidebar
    bind:this={sidebar}
    label={t('设置', 'Settings')}
    searchLabel={t('搜索设置', 'Search settings')}
    bind:query
    submit={() => {
      if (groups[0]) void select(groups[0].items[0].id)
    }}
  >
    <div class="items">
      {#each groups as group}
        <div class="group">
          <div class="legend">{group.title}</div>
          {#each group.items as page (page.id)}
            <button
              class="section-link sidebar-row"
              data-page={page.id}
              title={page.title}
              aria-label={page.title}
              aria-current={current === page.id ? 'page' : undefined}
              onclick={() => select(page.id)}
            >
              <page.icon size={16} /><span>{page.title}</span>
              {#if (page.id === 'general' && (dailyUpdates.available || onboarding.connection)) || (page.id === 'instructions' && onboarding.instructions)}
                <span class="unread-dot" aria-hidden="true"></span>
              {/if}
            </button>
          {/each}
        </div>
      {:else}
        <p class="settings-note">{t('未找到匹配的设置', 'No matching settings')}</p>
      {/each}
    </div>
  </Sidebar>
  <div class="settings-scroll" class:editing bind:this={area}>
    <section aria-labelledby="settings-title" data-section={current}>
      {#snippet heading(actions?: Snippet)}
        {#if !editing}
          <div class="page-heading">
            <h1 id="settings-title">{selected.title}</h1>
            {@render actions?.()}
          </div>
        {/if}
        {#if app.error}
          <button class="settings-error" onclick={() => (app.error = '')}>
            {app.error}<X size={15} />
          </button>
        {/if}
      {/snippet}
      {#if visitedUsage}
        <Usage {heading} active={current === 'usage'} />
      {/if}
      {#key current}
        {#if current !== 'usage'}
          <div class="page-content">
            {#if current === 'preferences'}
              <Preferences {heading} bind:this={preferences} />
            {:else if current === 'appearance'}
              <Appearance {heading} bind:this={styleEditor} />
            {:else if current === 'mcp'}
              <Mcp {heading} />
            {:else if current === 'plugins'}
              {#key app.settingsCwd}
                <Plugins {heading} initialSearch={pluginSearch} bind:this={plugins} />
              {/key}
            {:else if current === 'hooks'}
              {#key app.settingsCwd}
                <Hooks {heading} bind:this={hooks} openPlugins={(id) => select('plugins', id)} />
              {/key}
            {:else if current === 'skills' || current === 'prompts' || current === 'instructions' || current === 'memory'}
              <Files
                {heading}
                kind={current}
                bind:this={files}
                bind:editing
                onsaved={() => (saved = true)}
              />
            {:else}
              {@render heading()}
              {#if current === 'general'}<General />
              {:else if current === 'keys'}<Shortcuts />
              {:else if current === 'about'}<About />{/if}
            {/if}
          </div>
        {/if}
      {/key}
    </section>
  </div>
</div>

<style>
  .settings[inert] {
    visibility: hidden;
  }
  .settings {
    position: fixed;
    inset: 48px 0 0;
    z-index: 60;
    display: grid;
    grid-template-columns: var(--settings-width) minmax(0, 1fr);
    background: var(--bg);
    user-select: none;
  }
  .group + .group {
    margin-top: 21px;
  }
  .legend {
    color: var(--subtle);
    font: var(--meta-font);
    font-weight: 500;
    padding: 6px 10px;
  }
  .section-link {
    position: relative;
    justify-content: flex-start;
    padding: 0 10px;
    gap: 10px;
    margin-bottom: 2px;
  }
  .section-link :global(svg) {
    color: var(--muted);
  }
  .section-link[aria-current] :global(svg) {
    color: var(--ink);
  }
  .settings-scroll {
    min-width: 0;
    overflow-y: auto;
    min-height: 0;
    scrollbar-gutter: stable both-edges;
    padding: clamp(10px, 2.3vh, 30px) clamp(20px, 4.5vw, 68px) 48px;
    container: settings / size;
  }
  section {
    width: min(100%, 720px);
    margin: 0 auto;
  }
  .page-content,
  section :global(.usage:not([hidden])) {
    animation: reveal 205ms var(--ease-out);
  }
  @keyframes reveal {
    from {
      opacity: 0;
      transform: translateY(4px);
    }
  }
  .page-heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    margin-bottom: 20px;
    min-height: 34px;
  }
  h1 {
    font-size: 25px;
    font-weight: 580;
    line-height: 1.35;
    letter-spacing: -0.025em;
    margin: 0;
  }
  .settings-scroll.editing {
    padding-block: 10px 20px;
  }
  .editing section {
    width: min(100%, 864px);
  }
  .settings :global(h2) {
    color: var(--muted);
    font: var(--ui-font);
    font-weight: 550;
    overflow-wrap: anywhere;
    margin: 26px 0 10px;
  }
  .settings :global(.settings-list) {
    --inset: 18px;
    border: 1px solid var(--line);
    border-radius: 14px;
    background: var(--panel);
    min-width: 0;
  }
  .settings :global(.settings-row) {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-width: 0;
    gap: 16px;
    padding: 14px 0;
    margin-inline: var(--inset, 0);
  }
  .settings :global(.settings-row + .settings-row) {
    box-shadow: inset 0 1px var(--line);
  }
  .settings :global(.settings-row.collection-row) {
    --row-gap: 10px;
    min-height: 52px;
    gap: var(--row-gap);
    padding-block: 10px;
  }
  .settings :global(.collection-row .row-copy) {
    display: grid;
    min-width: 0;
    flex: 1;
    overflow-wrap: anywhere;
  }
  .settings :global(.collection-row .row-icon) {
    color: var(--muted);
    flex: none;
  }
  .settings :global(.settings-row > :first-child) {
    min-width: 0;
  }
  .settings :global(.settings-label) {
    font-size: 14px;
    line-height: 21px;
    font-weight: 500;
    overflow-wrap: anywhere;
  }
  .settings :global(.settings-note) {
    color: var(--muted);
    font-size: 13px;
    line-height: 1.55;
    overflow-wrap: anywhere;
  }
  .settings :global(.settings-label + .settings-note) {
    margin-top: 3px;
  }
  .settings :global(.settings-action) {
    height: 32px;
    flex: none;
    padding: 0 11px;
    font: var(--ui-font);
    border-radius: 9px;
    background: var(--hover);
    font-weight: 500;
    gap: 6px;
  }
  .settings :global(.settings-action:hover:not(:disabled)) {
    background: var(--line);
  }
  .settings :global(.settings-toolbar) {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    margin: 24px 0 10px;
  }
  .settings :global(.settings-toolbar > :first-child) {
    margin-right: auto;
    min-width: 0;
  }
  .settings :global(.settings-toolbar h2) {
    margin-block: 0;
  }
  .settings :global(.settings-action.primary),
  .settings :global(:is(.settings-toolbar, .page-actions) .settings-action:not(.secondary)) {
    background: var(--ink);
    color: var(--bg);
  }
  .settings :global(.settings-action.primary:hover:not(:disabled)),
  .settings
    :global(
      :is(.settings-toolbar, .page-actions) .settings-action:not(.secondary):hover:not(:disabled)
    ) {
    background: color-mix(in srgb, var(--ink) 85%, var(--bg));
  }
  .settings :global(.settings-empty) {
    display: grid;
    justify-items: center;
    gap: 8px;
    padding: 30px 16px;
    margin: 0;
    border-radius: 14px;
    background: var(--panel);
    border: 1px solid var(--line);
    color: var(--muted);
    text-align: center;
    font: var(--ui-font);
    overflow-wrap: anywhere;
  }
  .settings :global(.settings-error) {
    white-space: normal;
    text-align: left;
    font: var(--ui-font);
    color: var(--red);
    margin-block: 10px;
    overflow-wrap: anywhere;
    user-select: text;
  }
  .settings :global(.settings-context) {
    margin-inline-start: 0.3em;
    font-weight: 400;
    color: var(--subtle);
    overflow-wrap: anywhere;
  }
  .settings :global(.settings-intro) {
    margin: -9px 0 18px;
    text-wrap: balance;
  }
  .settings :global(.settings-toolbar.section-bar) {
    margin: 20px 0 10px;
    min-height: 21px;
    justify-content: space-between;
  }
  @container settings (max-width:440px) {
    .settings :global(.settings-list) {
      --inset: 13px;
      border-radius: 12px;
    }
    .settings :global(.settings-row) {
      gap: 10px;
      padding-block: 12px;
    }
    .settings :global(.settings-toolbar) {
      gap: 4px;
    }
  }
  @media (max-width: 699px) {
    .legend,
    .section-link span:not(.unread-dot) {
      display: none;
    }
    .section-link .unread-dot {
      position: absolute;
      top: 4px;
      right: 4px;
    }
    .section-link {
      justify-content: center;
    }
    .group + .group {
      border-top: 1px solid var(--line);
      margin-top: 12px;
      padding-top: 12px;
    }
    .settings-scroll {
      padding: 12px 16px 36px;
      scrollbar-gutter: stable;
    }
    h1 {
      font-size: 22px;
    }
    .page-heading {
      margin-bottom: 20px;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .page-content,
    section :global(.usage:not([hidden])) {
      animation: none;
    }
  }
</style>
