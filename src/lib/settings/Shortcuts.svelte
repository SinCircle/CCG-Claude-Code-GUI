<script lang="ts">
  import { t } from '../session.svelte'
  const groups = $derived([
    {
      title: t('导航', 'Navigation'),
      rows: [
        [t('新会话', 'New chat'), 'Ctrl N'],
        [t('搜索会话', 'Search chats'), 'Ctrl K'],
        [t('会话历史', 'Chat history'), 'Ctrl H'],
        [t('打开侧聊或收起右栏', 'Open side chat or close panel'), 'Ctrl B'],
      ],
    },
    {
      title: t('对话', 'Conversation'),
      rows: [
        [t('展开或收起工具', 'Toggle tool details'), 'Ctrl O'],
        [t('切换权限', 'Cycle permissions'), 'Shift Tab', 'Alt M'],
        [t('浏览输入历史', 'Input history'), '↑', '↓'],
        [t('关闭菜单或中断', 'Dismiss or interrupt'), 'Esc'],
        [t('清空草稿或回退', 'Clear draft or rewind'), 'Esc Esc'],
      ],
    },
    {
      title: t('应用', 'Application'),
      rows: [
        [t('设置', 'Settings'), 'Ctrl ,'],
        [t('退出 CCG', 'Quit CCG'), 'Ctrl Q'],
      ],
    },
  ])
</script>

{#each groups as group}
  <h2>{group.title}</h2>
  <div class="settings-list">
    {#each group.rows as [label, ...combos]}
      <div class="settings-row shortcut">
        <span>{label}</span>
        <span class="combos">
          {#each combos as combo, i}
            {#if i}<span class="or">{t('或', 'or')}</span>{/if}
            <kbd>
              {#each combo.split(' ') as key, index}{#if index}{' '}{/if}<span>{key}</span>{/each}
            </kbd>
          {/each}
        </span>
      </div>
    {/each}
  </div>
{/each}

<style>
  div.settings-row.shortcut {
    padding-block: 10px;
    font-size: 13.5px;
  }
  .combos,
  kbd {
    display: inline-flex;
    align-items: center;
  }
  .combos {
    gap: 7px;
    flex: none;
  }
  .or {
    font: var(--meta-font);
    color: var(--subtle);
  }
  kbd {
    border: 0;
    padding: 0;
    gap: 4px;
    white-space: nowrap;
    color: var(--muted);
    font: var(--ui-font);
  }
  kbd span {
    text-align: center;
    min-width: 25px;
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 6px;
    box-shadow: 0 1px 0 var(--line);
    padding: 1px 6px;
  }
  @container settings (max-width:390px) {
    .shortcut {
      flex-wrap: wrap;
    }
    .combos {
      margin-left: auto;
    }
  }
</style>
