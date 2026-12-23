import { cpSync } from 'node:fs'
import { join } from 'node:path'
import { defineConfig } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'
export default defineConfig({
  plugins: [
    svelte(),
    {
      name: 'pdf-cmaps',
      apply: 'build',
      writeBundle({ dir }) {
        if (dir) cpSync('node_modules/pdfjs-dist/cmaps', join(dir, 'cmaps'), { recursive: true })
      },
    },
  ],
  clearScreen: false,
  server: {
    host: '127.0.0.1',
    port: 1420,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**', '**/.qa/**', '**/release/**', '**/*.log'] },
  },
  build: { target: 'es2022' },
})
