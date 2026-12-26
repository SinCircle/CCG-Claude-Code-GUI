import { cpSync } from 'node:fs'
import { join } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'

// beautiful-mermaid forces diamonds into squares and exposes no node sizing
// hook. Supply it before ELK routes the edges, for both root and nested nodes.
function mermaidFlowcharts(): Plugin {
  return {
    name: 'ccg-mermaid-flowcharts',
    enforce: 'pre',
    transform(code, id) {
      if (!/\/beautiful-mermaid\/dist\/index\.js(?:\?|$)/.test(id)) return
      const measure = /estimateNodeSize\((?:id|nodeId), node\.label, node\.shape\)/g
      if (code.match(measure)?.length !== 2) {
        this.warn('Check beautiful-mermaid node sizing after upgrade. Using default diamonds.')
        return
      }
      return (
        code
          // ASCII-only IDs leave Chinese subgraphs unnamed, so their edges
          // incorrectly use the root coordinate system.
          .replace(String.raw`.replace(/[^\w]/g, "")`, String.raw`.replace(/[^\p{L}\p{N}_]/gu, "")`)
          // Allow both "-->|yes|" and "--> |yes|" in the edge parser.
          .replace(String.raw`(?:\|([^|]*)\|)?/`, String.raw`(?:\s*\|([^|]*)\|)?/`)
          .replace(
            measure,
            'node.shape === "diamond" && opts.measureDecision ? opts.measureDecision(node) : $&',
          )
      )
    },
  }
}

export default defineConfig({
  plugins: [
    svelte(),
    mermaidFlowcharts(),
    {
      name: 'pdf-cmaps',
      apply: 'build',
      writeBundle({ dir }) {
        if (dir) cpSync('node_modules/pdfjs-dist/cmaps', join(dir, 'cmaps'), { recursive: true })
      },
    },
  ],
  worker: { plugins: () => [mermaidFlowcharts()] },
  optimizeDeps: {
    exclude: ['beautiful-mermaid'],
    include: ['beautiful-mermaid > elkjs/lib/elk.bundled.js'],
  },
  clearScreen: false,
  server: {
    host: '127.0.0.1',
    port: 1420,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**', '**/.qa/**', '**/release/**', '**/*.log'] },
  },
  build: { target: 'es2022' },
})
