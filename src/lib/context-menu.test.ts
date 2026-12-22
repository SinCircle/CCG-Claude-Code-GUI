import { describe, expect, it } from 'vitest'
import { menuAxis, menuIndex } from './context-menu'
import { canOpenDocument, documentAction, opensExternally } from './documentTypes'

it('offers default apps for documents but not scripts, shortcuts or executables', () => {
  for (const name of ['讨论稿 4.PPTX', 'docs/参考.pdf', 'D:\\照片\\01.png', '表格.xlsx', 'README.md'])
    expect(canOpenDocument(name)).toBe(true)
  for (const name of ['doc.pdf.exe', 'a.cmd', 'test.js', 'p.ps1', 'x.lnk', '.docx', 'file.png/other'])
    expect(canOpenDocument(name)).toBe(false)
})

it('routes formats that need their native layout directly to the system', () => {
  for (const name of [
    '课件.PPT',
    '报告.pptx',
    '报告.docx',
    '表格.xls',
    '表格.XLSX',
    'a.csv',
    'p.svg',
    'a.zip',
    'a.mov',
    'page.html',
  ]) {
    expect(opensExternally(name)).toBe(true)
    expect(canOpenDocument(name)).toBe(true)
  }
  for (const name of [
    'a.pdf',
    'diary.md',
    'file.txt',
    'p.png',
    'report.pptx.js',
    'file.docx.exe',
    'setup.cmd',
  ])
    expect(opensExternally(name)).toBe(false)
})

it('only reveals files with no supported preview or safe association', () => {
  expect(documentAction('a.bin', 'binary')).toBe('reveal')
  expect(documentAction('tool.exe', 'binary')).toBe('reveal')
  expect(documentAction('data.pptx', 'directory')).toBe('directory')
  expect(documentAction('data.pptx/')).toBe('directory')
  expect(documentAction('clips\\')).toBe('directory')
  expect(documentAction('[ABC] 示例：第一集 [ID123] .mp4')).toBe('open')
  expect(documentAction('a.custom', 'text')).toBe('preview')
  expect(documentAction('a.custom', 'image')).toBe('preview')
  expect(documentAction('a.custom', 'large')).toBe('reveal')
  expect(documentAction('a.pdf', 'large')).toBe('open')
  expect(documentAction('a.pptx')).toBe('open')
})

describe('context menu placement', () => {
  it('opens beside the pointer whenever there is space', () => {
    expect(menuAxis(154, 184, 800)).toBe(154)
    expect(menuAxis(740, 184, 800)).toBe(556)
    expect(menuAxis(794, 184, 800)).toBe(609)
  })

  it('leaves a gap from both edges even on a narrow screen', () => {
    expect(menuAxis(1, 184, 800)).toBe(7)
    expect(menuAxis(199, 280, 300)).toBe(13)
    for (let point = 0; point <= 320; point++) {
      const start = menuAxis(point, 206, 320)
      expect(start).toBeGreaterThanOrEqual(7)
      expect(start + 206).toBeLessThanOrEqual(313)
    }
  })
})

describe('context menu keyboard navigation', () => {
  const disabled = { disabled: true }
  const items = [disabled, {}, disabled, {}, disabled]

  it('skips unavailable commands both ways, including when wrapping', () => {
    expect(menuIndex(items, -1, 'ArrowDown')).toBe(1)
    expect(menuIndex(items, -1, 'ArrowUp')).toBe(3)
    expect(menuIndex(items, 1, 'ArrowUp')).toBe(3)
    expect(menuIndex(items, 3, 'ArrowDown')).toBe(1)
    expect(menuIndex(items, 1, 'ArrowDown')).toBe(3)
    expect(menuIndex(items, 3, 'ArrowUp')).toBe(1)
    expect(menuIndex(items, 1, 'End')).toBe(3)
    expect(menuIndex(items, 3, 'Home')).toBe(1)
  })

  it('handles a completely disabled or empty menu', () => {
    expect(menuIndex([disabled, disabled], -1, 'ArrowDown')).toBe(-1)
    expect(menuIndex([], -1, 'Home')).toBe(-1)
  })
})
