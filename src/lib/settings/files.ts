import { t } from '../session.svelte'

export type FileKind = 'skills' | 'instructions' | 'memory' | 'prompts'
export type ClaudeFile = {
  key: string
  name: string
  path: string
  scope: 'user' | 'project' | 'local'
  exists: boolean
  description?: string
}
export type Preferences = {
  autoMemoryEnabled: boolean | null
  projectMemoryOverride?: boolean | null
  skillOverrides: Record<string, string>
}

export function fileError(error: unknown, creating = false) {
  if (creating && error === 'conflict')
    return t(
      '同名文件已存在，请换个名称。',
      'A file with this name already exists. Choose a different name.',
    )
  switch (String(error)) {
    case 'style_exists':
      return t(
        'output-styles/ccg-concise.md 已有不同内容，原文件和风格设置已保留。',
        'Your output-styles/ccg-concise.md differs. Your file and current selection are unchanged.',
      )
    case 'invalid_name':
    case 'invalid_preference':
      return t('名称或选项无效，请检查后重试。', 'Check the name or option and try again.')
    case 'conflict':
    case 'not_found':
      return t(
        '文件已在其他位置更改。请保留你的修改，重新加载后再试。',
        'The file has changed elsewhere. Copy your edits and reload before trying again.',
      )
    case 'too_large':
      return t('文件超过 4 MB，请用外部编辑器处理。', 'This file exceeds 4 MB. Use an external editor.')
    case 'not_utf8':
      return t('只能编辑 UTF-8 文件。', 'Only UTF-8 files can be edited.')
    case 'empty_prompt':
      return t('提示词不能为空。', 'The prompt cannot be empty.')
    case 'recycle_failed':
      return t('无法移至回收站。', 'Could not move the file to the Recycle Bin.')
    case 'custom_memory':
    case 'memory_unavailable':
      return t(
        '无法确定此项目的记忆目录，请在 Claude Code 中用 /memory 查看。',
        'Could not locate the memory directory. Use /memory in Claude Code to check the path.',
      )
    case 'invalid_settings':
      return t(
        '无法解析所选范围的 settings 文件。请检查 JSON 格式。',
        'Check the JSON in the settings file for this scope.',
      )
    case 'invalid_path':
      return t(
        '无法访问该路径。请检查目录及符号链接。',
        'Cannot access this path. Check the directory and any symbolic links.',
      )
    case 'write_failed':
      return t('未能保存，请检查文件权限。', 'Could not save. Check file permissions.')
    default:
      return t(
        '无法访问 Claude Code 配置，请检查目录和权限。',
        'Cannot access the Claude Code configuration. Check the directory and permissions.',
      )
  }
}
