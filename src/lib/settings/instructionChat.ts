import { invoke } from '@tauri-apps/api/core'
import type { Lang } from '../claude'
import type { ClaudeFile } from './files'
import zh from './instructions.zh.md?raw'
import en from './instructions.en.md?raw'

export function instructionPrompt(lang: Lang, path: string) {
  return (lang === 'zh' ? zh : en).trim().replace('{{file}}', () => path)
}

export async function instructionChat(lang: Lang, path?: string) {
  if (!path) {
    const files = await invoke<ClaudeFile[]>('list_claude_files', { cwd: '', kind: 'instructions' })
    path = files.find((file) => file.key === 'user/CLAUDE.md')?.path
  }
  if (!path) throw Error('missing_path')
  const cwd = await invoke<string>('prepare_instruction_directory', { path })
  return { cwd, prompt: instructionPrompt(lang, path) }
}
