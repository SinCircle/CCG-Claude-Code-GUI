import { t } from '../session.svelte'

export type Preferences = {
  language?: string
  outputStyle?: string
  autoCompactEnabled?: boolean
  enableWorkflows?: boolean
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
          note: t(
            '可选择内置风格，或输入已安装的风格名称。',
            'Choose a built-in style or enter an installed style name.',
          ),
          choices: [
            ['Explanatory', t('解释型', 'Explanatory')],
            ['Learning', t('学习型', 'Learning')],
          ],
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
      ],
    },
  ]
}
