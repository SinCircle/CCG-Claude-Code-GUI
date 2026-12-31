type Command = { name: string; description?: string; argumentHint?: string; menuDescription?: string }

export function commandHints(local: Command[], native: Command[], zh: boolean) {
  const commands = new Map<string, Command>()
  for (const entry of local) commands.set(entry.name, entry)
  for (const entry of native) {
    if (!entry?.name) continue
    const own = commands.get(entry.name)
    commands.set(entry.name, {
      ...entry,
      description: own?.description || entry.menuDescription || entry.description,
    })
  }
  const extra: Record<string, string> = {
    btw: zh ? '<问题>' : '<question>',
    subtask: zh ? '<任务>' : '<task>',
    compact: zh ? '[要保留的内容]' : '[what to keep]',
    effort: '<low|medium|high|xhigh|max|auto>',
    model: zh ? '<模型>' : '<model>',
    autocompact: '[auto|<tokens>]',
  }
  return [...commands.values()].map((item) => {
    const name = item.name
    // Some commands open local panels which take no CLI arguments.
    const panel = [
      'config',
      'clear',
      'mcp',
      'plugin',
      'plugins',
      'hooks',
      'agents',
      'tasks',
      'context',
      'resume',
      'help',
      'rewind',
      'fork',
      'branch',
      'status',
      'permissions',
    ].includes(name)
    const hint = panel ? '' : item.argumentHint?.trim() || extra[name] || ''
    const desc =
      name === 'autocompact'
        ? zh
          ? '设置自动压缩阈值，auto 恢复模型默认值'
          : 'Set the auto-compact threshold. Use auto for the model default.'
        : item.description || ''
    const flags = hint.match(/^[<[]([a-z0-9_-]+(?:\|[a-z0-9_-]+)+)[>\]]$/i)
    const options = name === 'autocompact' ? ['auto', '500k'] : flags?.[1].split('|') || []
    return { label: '/' + name, desc, hint, options }
  })
}
