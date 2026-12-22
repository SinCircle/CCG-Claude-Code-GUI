<script module lang="ts">
  import File from 'lucide-svelte/icons/file'
  import FileArchive from 'lucide-svelte/icons/file-archive'
  import FileCode from 'lucide-svelte/icons/file-code'
  import FileMusic from 'lucide-svelte/icons/file-music'
  import FileSpreadsheet from 'lucide-svelte/icons/file-spreadsheet'
  import FileText from 'lucide-svelte/icons/file-text'
  import FileType from 'lucide-svelte/icons/file-type'
  import FileVideoCamera from 'lucide-svelte/icons/file-video-camera'
  import Folder from 'lucide-svelte/icons/folder'
  import Globe from 'lucide-svelte/icons/globe'
  import Image from 'lucide-svelte/icons/image'
  import MessageSquare from 'lucide-svelte/icons/message-square'
  import Presentation from 'lucide-svelte/icons/presentation'
  import { isDirectoryPath } from './documentTypes'

  export function referenceGlyph(file?: string) {
    if (!file) return Image
    if (/^https?:\/\//i.test(file)) return Globe
    if (isDirectoryPath(file)) return Folder
    const ext = file.split('.').pop()?.toLowerCase()
    if (!ext || !file.includes('.')) return File
    if (/^(png|jpe?g|gif|bmp|webp|svg|ico|avif|heic|tiff?)$/.test(ext)) return Image
    if (/^(csv|tsv|xlsx?|xlsm|ods)$/.test(ext)) return FileSpreadsheet
    if (/^(pptx?|pptm|key|odp)$/.test(ext)) return Presentation
    if (/^(7z|zip|gz|bz2|tar|xz|rar|zst)$/.test(ext)) return FileArchive
    if (/^(mp3|flac|wav|aac|ogg|m4a)$/.test(ext)) return FileMusic
    if (/^(mp4|mkv|mov|webm|avi|m4v)$/.test(ext)) return FileVideoCamera
    if (ext === 'pdf') return FileType
    if (/^(docx?|odt|rtf|mdx?|txt|tex|log|markdown)$/.test(ext)) return FileText
    if (
      /^(c|cs|cpp|h|hpp|go|java|kt|html?|[cm]?[jt]sx?|vue|svelte|css|scss|py|rs|php|rb|lua|swift|sql|sh|ps1|bat|cmd|toml|jsonl?|ya?ml|xml)$/.test(
        ext,
      )
    )
      return FileCode
    return File
  }
</script>

<script lang="ts">
  import Quote from 'lucide-svelte/icons/quote'
  import { iconSpace } from './mentions'

  let {
    path,
    sessionId,
    quote = false,
    editor = false,
  }: { path?: string; sessionId?: string; quote?: boolean; editor?: boolean } = $props()
  const Icon = $derived(quote ? Quote : sessionId ? MessageSquare : referenceGlyph(path))
</script>

<span class="reference-icon" aria-hidden="true" data-slot={editor ? undefined : iconSpace}>
  <Icon size="1em" strokeWidth={1.65} />{editor ? iconSpace : ''}
</span>

<style>
  /* The same two figure spaces carry the underline beneath the glyph in
     every surface. Generated spaces stay out of copied message text. */
  .reference-icon {
    white-space: nowrap;
    pointer-events: none;
  }
  .reference-icon::after {
    content: attr(data-slot);
  }
  .reference-icon :global(svg) {
    /* Keep the SVG inline. An absolutely positioned SVG adds a line
       break to WebView2's innerText when a user copies a sentence. */
    --size: 0.94em;
    width: var(--size);
    height: var(--size);
    margin-inline-end: calc(-1 * var(--size));
    vertical-align: -0.08em;
    opacity: 0.8;
  }
</style>
