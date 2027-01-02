// Collect upstream license files from the locked local dependencies, without
// shipping the package sources, registry cache paths or developer environment.
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const texts = new Map()
const entries = []
function collect(folder, label, license, source) {
  const files = readdirSync(folder, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() && /^(?:licen[cs]es?|copying|notice|copyright)(?:[-._].*)?$/i.test(entry.name),
    )
    .map((entry) => entry.name)
    .sort()
  const ids = new Set()
  for (const name of files) {
    const text = readFileSync(join(folder, name), 'utf8').replaceAll('\r\n', '\n').trim()
    if (!text || text.includes('\0')) continue
    if (!texts.has(text)) texts.set(text, texts.size + 1)
    ids.add(texts.get(text))
  }
  const refs = ids.size ? [...ids].map((id) => '[' + id + ']') : [source]
  entries.push([label, license, ...refs].filter(Boolean).join('  '))
}

const cargo = (...args) =>
  execFileSync(
    'cargo',
    [...args, '--locked', '--manifest-path', join(root, 'src-tauri', 'Cargo.toml')],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
  )
const target = 'x86_64-pc-windows-msvc'
const crates = new Set(
  cargo(
    'tree',
    '--target',
    target,
    '--features',
    'custom-protocol',
    '--edges',
    'normal',
    '--prefix',
    'none',
  )
    .split(/\r?\n/)
    .map((s) => s.split(' ').slice(0, 2).join(' ')),
)
const meta = JSON.parse(
  cargo(
    'metadata',
    '--format-version',
    '1',
    '--filter-platform',
    target,
    '--features',
    'custom-protocol',
  ),
)
for (const pkg of meta.packages) {
  const id = pkg.name + ' v' + pkg.version
  if (pkg.source?.startsWith('registry+') && crates.has(id))
    collect(
      dirname(pkg.manifest_path),
      id,
      pkg.license,
      'https://crates.io/crates/' + pkg.name + '/' + pkg.version,
    )
}

const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
for (const [path, pkg] of Object.entries(lock.packages)) {
  if (!path || pkg.dev || pkg.optional) continue
  const name = path.split('node_modules/').at(-1)
  collect(
    join(root, path),
    name + ' v' + pkg.version,
    pkg.license,
    'https://www.npmjs.com/package/' + name + '/v/' + pkg.version,
  )
}
collect(join(root, 'node_modules/pdfjs-dist/cmaps'), 'Adobe CMap Resources', 'BSD-3-Clause')
collect(
  join(root, 'src/lib/deepseek'),
  'DeepSeek Harness · FishLogo and RunningWhaleTail 0.3.0-rc.2',
  'MIT',
)
const title = 'CCG | Third-party software notices'
const result = [
  title,
  entries.sort().join('\n'),
  ...[...texts].map(([body, id]) => '[' + id + ']\n' + body),
]
writeFileSync(resolve(root, 'dist', 'THIRD-PARTY-NOTICES.txt'), result.join('\n\n') + '\n')
console.log(
  'Collected',
  texts.size,
  'distinct license and notice texts for',
  entries.length,
  'dependencies.',
)
