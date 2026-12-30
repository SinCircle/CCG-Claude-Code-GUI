import { t } from '../session.svelte'

export type Preferences = {
  language?: string
  outputStyle?: string
  autoCompactEnabled?: boolean
  enableWorkflows?: boolean
  powerShellTool?: boolean | null
}

export type Option = {
  key: keyof Preferences
  label: string
  note?: string
  choices?: string[][]
  placeholder?: string
  fallback?: string
}

type Group = { title: string; items: Option[] }

export const custom = '\u0001'

// The initialize response includes built-in and installed styles. Keep the
// personal selection visible when the active project exposes a different set.
export function outputStyles(available: unknown, selected?: string): string[][] {
  const labels = new Map([
    [
      'Concise',
      [t('精简', 'Concise'), t('直接回答，省去铺垫和重复总结。', 'Skip preambles and recaps.')],
    ],
    [
      'CCG Concise',
      [
        t('CCG 精简', 'CCG Concise'),
        t(
          '先给结论，按需列出依据、风险和验证结果。',
          'Lead with the result, then key evidence and risks.',
        ),
      ],
    ],
    [
      'Proactive',
      [
        t('主动推进', 'Proactive'),
        t('主动推进任务，减少常规确认。', 'Proceed with fewer routine check-ins.'),
      ],
    ],
    [
      'Explanatory',
      [t('解释', 'Explanatory'), t('说明实现思路和关键取舍。', 'Explain decisions and trade-offs.')],
    ],
    [
      'Learning',
      [
        t('学习', 'Learning'),
        t('边讲解边邀请你编写关键代码。', 'Learn by writing key pieces together.'),
      ],
    ],
  ])
  const names = new Set(
    Array.isArray(available)
      ? available.filter(
          (v): v is string =>
            typeof v === 'string' && v.length <= 256 && v.trim() !== '' && !/[\x00-\x1f]/.test(v),
        )
      : [],
  )
  if (!names.size) for (const name of labels.keys()) names.add(name)
  names.add('CCG Concise')
  if (selected) names.add(selected)
  const result = [
    [
      '',
      t('默认', 'Default'),
      t('沿用 Claude Code 的标准回复方式。', 'Use Claude Code’s standard responses.'),
    ],
  ]
  for (const [key, details] of labels) if (names.delete(key)) result.push([key, ...details])
  for (const key of names)
    if (key.toLowerCase() !== 'default')
      result.push([key, key, t('已配置的输出风格。', 'Configured output style.')])
  result.push([
    custom,
    t('自定义…', 'Custom…'),
    t('输入已安装的风格名称。', 'Enter an installed style name.'),
  ])
  return result
}

export function chatOptions(): Group[] {
  return [
    {
      title: t('回复', 'Responses'),
      items: [
        {
          key: 'language',
          label: t('回复语言', 'Response language'),
          choices: [
            ['Simplified Chinese', '简体中文'],
            ['Traditional Chinese', '繁體中文'],
            ['English', 'English'],
            ['Japanese', '日本語'],
            ['Korean', '한국어'],
            ['French', 'Français'],
            ['Spanish', 'Español'],
            ['German', 'Deutsch'],
          ],
          placeholder: t('语言名称', 'Language name'),
        },
        {
          key: 'outputStyle',
          label: t('输出风格', 'Output style'),
          placeholder: t('已安装的风格名称', 'Installed style name'),
        },
      ],
    },
    {
      title: t('上下文与工具', 'Context & tools'),
      items: [
        {
          key: 'autoCompactEnabled',
          label: t('自动压缩上下文', 'Auto-compact context'),
          note: t(
            '接近上下文上限时，自动总结较早的对话。',
            'Summarize earlier messages when context is nearly full.',
          ),
        },
        {
          key: 'enableWorkflows',
          label: t('动态工作流', 'Dynamic workflows'),
          note: t(
            '允许 Claude 编排多个子代理协作。',
            'Let Claude coordinate multiple subagents in a workflow.',
          ),
          choices: [
            ['true', t('开启', 'On')],
            ['false', t('关闭', 'Off')],
          ],
          fallback: t('跟随套餐', 'Plan default'),
        },
        {
          key: 'powerShellTool',
          label: t('PowerShell 工具', 'PowerShell tool'),
          note: t('允许在新会话中运行 PowerShell 命令。', 'Run PowerShell commands in new chats.'),
        },
      ],
    },
  ]
}
