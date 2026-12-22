<script module lang="ts">
  import BookOpen from 'lucide-svelte/icons/book-open'
  import Database from 'lucide-svelte/icons/database'
  import File from 'lucide-svelte/icons/file'
  import FileArchive from 'lucide-svelte/icons/file-archive'
  import FileAxis3d from 'lucide-svelte/icons/file-axis-3d'
  import FileBraces from 'lucide-svelte/icons/file-braces'
  import FileCode from 'lucide-svelte/icons/file-code'
  import FileCog from 'lucide-svelte/icons/file-cog'
  import FileDigit from 'lucide-svelte/icons/file-digit'
  import FileMusic from 'lucide-svelte/icons/file-music'
  import FileSpreadsheet from 'lucide-svelte/icons/file-spreadsheet'
  import FileTerminal from 'lucide-svelte/icons/file-terminal'
  import FileText from 'lucide-svelte/icons/file-text'
  import FileType from 'lucide-svelte/icons/file-type'
  import FileVideoCamera from 'lucide-svelte/icons/file-video-camera'
  import Folder from 'lucide-svelte/icons/folder'
  import Globe from 'lucide-svelte/icons/globe'
  import Image from 'lucide-svelte/icons/image'
  import Notebook from 'lucide-svelte/icons/notebook'
  import Presentation from 'lucide-svelte/icons/presentation'
  import Workflow from 'lucide-svelte/icons/workflow'
  import { extension, isDirectoryPath } from './documentTypes'

  // Draw the marks as paths. Text nodes would leak into copied links and
  // change the length of the composer's mirrored text.
  const page = 'M4 11V4a2 2 0 0 1 2-2h8l6 6v3M14 2v5a1 1 0 0 0 1 1h5'
  const sheet = page + 'M4 11v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-9'
  const marks = {
    pdf:
      page +
      'M3 22v-7h2.5a2 2 0 0 1 0 4H3m7 3v-7h1.5a3 3 0 0 1 3 3v1a3 3 0 0 1-3 3ZM17.5 22v-7h4m-4 3.5h3',
    word: sheet + 'M7.5 11.5 9.7 18l2.3-5 2.3 5 2.2-6.5',
    markdown:
      'M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM5.5 15V9l3 3.5 3-3.5v6M17 9v6m-2.5-2.5L17 15l2.5-2.5',
    tex: sheet + 'M15.5 11h-7l4 3.5-4 3.5h7',
  }
  type Glyph = typeof File | keyof typeof marks
  const extensions = new Map<string, Glyph>()
  function register(glyph: Glyph, list: string) {
    for (const ext of list.split(' ')) extensions.set(ext, glyph)
  }
  register('pdf', 'pdf')
  register('word', 'doc docx docm dot dotx dotm wps')
  register('markdown', 'md markdown mdx')
  register('tex', 'tex latex sty cls typ')
  register(FileSpreadsheet, 'csv tsv xls xlsx xlsm xlsb xlt xltx xltm ods et')
  register(Presentation, 'ppt pptx pptm pps ppsx ppsm pot potx potm key odp dps')
  register(FileText, 'txt log rst odt rtf pub xps')
  register(BookOpen, 'epub mobi azw3 bib')
  register(Notebook, 'ipynb')
  register(Workflow, 'vsd vsdx odg')
  register(
    Image,
    'png jpg jpeg gif bmp webp svg ico avif heic heif tif tiff psd raw dng cr2 cr3 nef arw',
  )
  register(FileMusic, 'mp3 flac wav aac ogg m4a opus')
  register(FileVideoCamera, 'mp4 mkv mov webm avi m4v wmv flv mpeg mpg')
  register(FileArchive, '7z zip gz bz2 tar xz rar zst tgz')
  register(FileType, 'ttf otf woff woff2')
  register(FileAxis3d, 'obj fbx glb gltf stl blend')
  register(FileBraces, 'json jsonl jsonc')
  register(FileCog, 'toml yaml yml ini cfg conf')
  register(FileTerminal, 'sh bash zsh ps1 bat cmd')
  register(Database, 'sql db sqlite sqlite3')
  register(FileDigit, 'bin dat iso dll')
  register(
    FileCode,
    'c cs cpp h hpp go java kt html htm js jsx mjs mjsx cjs cjsx ts tsx mts mtsx cts ctsx vue svelte css scss py rs php rb lua swift xml',
  )

  export function fileGlyph(path: string) {
    if (/^https?:\/\//i.test(path)) return Globe
    if (isDirectoryPath(path)) return Folder
    return extensions.get(extension(path)) ?? File
  }
</script>

<script lang="ts">
  let { path, size = 14 }: { path: string; size?: number | string } = $props()
  const Glyph = $derived(fileGlyph(path))
</script>

{#if typeof Glyph === 'string'}
  <svg
    class={'ccg-file-' + Glyph}
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.6"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d={marks[Glyph]} />
  </svg>
{:else}
  <Glyph {size} strokeWidth={1.6} />
{/if}
