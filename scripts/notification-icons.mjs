// Generate monochrome Claude marks for Windows notifications.
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from 'vite'

const logo = readFileSync('src/lib/claude-logo.svg', 'utf8')
const rays = logo.match(/<path\b[^>]*\sd="([^"]+)"/)?.[1]
if (!rays || !logo.includes('viewBox="0 0 24 24"')) throw Error('Unexpected Claude mark')

// A few open shapes need a wider stroke or a slight optical inset at 32–48 px.
const icons = {
  done: ['check', 27, 3.2, 34],
  subtask: ['users-round', 22],
  side: ['message-circle'],
  question: ['message-circle-question-mark'],
  plan: ['list-checks', 23, 2.7],
  command: ['terminal', 25, 2.8, 35],
  read: ['file-text', 22],
  write: ['pencil', 24, 2.6, 33.5],
  web: ['globe'],
  workflow: ['workflow', 22],
  mcp: ['plug'],
  approval: ['shield-check'],
  error: ['circle-alert'],
  action: ['bell'],
}

// Shorten the lower-right rays with a curved cutout. The gap stays transparent
// so the task symbol needs neither a backplate nor a contrasting outline.
function symbol(glyph, ink, size = 22.5, stroke = 2.5, center = 36) {
  const offset = center - size / 2
  return `<g transform="translate(${offset} ${offset}) scale(${size / 24})" fill="none" stroke="${ink}"
      stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round">${glyph}</g>`
}
function artwork(glyph, ink, ...metrics) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="96" height="96">
    <defs>
      <clipPath id="rays">
        <path d="M0 0H24V12.5H20Q22.5 14 20.6 15.2L15 13.9Q16 16 13 16.2V24H0Z"/>
      </clipPath>
    </defs>
    <g transform="translate(1.8 1.8) scale(1.45)">
      <path clip-path="url(#rays)" d="${rays}" fill="${ink}"/>
    </g>
    ${symbol(glyph, ink, ...metrics)}
  </svg>`
}

const out = 'src-tauri/icons/notices'
const tmp = 'src-tauri/target/generated-icons/notices'
mkdirSync(out, { recursive: true })
mkdirSync(tmp, { recursive: true })
const server = await createServer({
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
})
function raster(name, svg, size) {
  const source = join(tmp, name + '.svg')
  writeFileSync(source, svg)
  execFileSync(
    process.execPath,
    ['node_modules/@tauri-apps/cli/tauri.js', 'icon', source, '--output', tmp, '--png', String(size)],
    { windowsHide: true },
  )
  copyFileSync(join(tmp, size + 'x' + size + '.png'), join(out, name + '.png'))
}
try {
  const { render } = await server.ssrLoadModule('svelte/server')
  const badges = []
  for (const [name, [glyph, ...metrics]] of Object.entries(icons)) {
    const icon = await server.ssrLoadModule(
      '/node_modules/lucide-svelte/dist/icons/' + glyph + '.svelte',
    )
    const svg = render(icon.default).body.match(/<svg[^>]*>(.*)<\/svg>/s)[1]
    // Keep just the task symbol for custom personas. Each atlas cell uses
    // the same placement, stroke width and optical offsets as the default.
    const i = badges.length
    badges.push(
      `<g transform="translate(${48 * (i % 4)} ${48 * Math.floor(i / 4)})">${symbol(svg, '#202020', ...metrics)}</g>`,
    )
    if (process.argv.includes('--badges-only')) continue
    for (const [suffix, ink] of [
      ['', '#202020'],
      ['-dark', '#f8f8f8'],
    ]) {
      raster(name + suffix, artwork(svg, ink, ...metrics), 96)
    }
  }
  raster(
    'badges',
    `<svg xmlns="http://www.w3.org/2000/svg" width="384" height="384" viewBox="0 0 192 192">${badges.join('')}</svg>`,
    384,
  )
} finally {
  await server.close()
}
