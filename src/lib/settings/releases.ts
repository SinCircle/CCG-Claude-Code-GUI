import zh from '../../../docs/CHANGELOG.md?raw'
import en from '../../../docs/CHANGELOG.en.md?raw'
import { version } from '../../../package.json'
import { compareVersions } from '../releaseCheck'

// Both About and the post-update dialog read the same offline release notes.
// Keep subheadings and lists intact, excluding the repository navigation.
export function releases(lang: 'zh' | 'en', since?: string) {
  return (lang === 'zh' ? zh : en)
    .split(/^## /m)
    .slice(1)
    .map((section) => {
      const [heading, ...lines] = section.trim().split(/\r?\n/)
      const [number, ...title] = heading.split(' ')
      return { number, title: title.join(' '), body: lines.join('\n') }
    })
    .filter(
      ({ number }) =>
        compareVersions(number, version) <= 0 &&
        (since === undefined || compareVersions(number, since) > 0),
    )
    .sort((a, b) => compareVersions(b.number, a.number))
}
