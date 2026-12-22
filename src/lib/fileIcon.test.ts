import { describe, expect, it } from 'vitest'
import { fileGlyph } from './FileIcon.svelte'
import preview from './document-extensions.txt?raw'
import external from './external-extensions.txt?raw'

describe('file icons', () => {
  it('recognizes every previewable or associated extension regardless of case', () => {
    const unknown = fileGlyph('unknown')
    for (const ext of (preview + ' ' + external).trim().split(/\s+/)) {
      expect(fileGlyph('folder/report.' + ext.toUpperCase()), ext).not.toBe(unknown)
    }
  })

  it('uses the final extension of a file, but preserves link and directory icons', () => {
    expect(fileGlyph('notes.v2.PDF')).toBe('pdf')
    expect(fileGlyph('notes.pdf.exe')).toBe(fileGlyph('unknown'))
    expect(fileGlyph('notes.pdf\\')).toBe(fileGlyph('folder/'))
    expect(fileGlyph('https://example.org/notes.pdf')).toBe(fileGlyph('https://example.org/'))
  })
})
