import { describe, expect, it } from 'vitest'
import { exportTable, FILE_LIMITS, parseImport, type ImportLayout } from '@/features/materials/files/parser'

const bytes = (text: string) => new TextEncoder().encode(text)
const parse = (text: string, layout?: ImportLayout) => parseImport(bytes(text), 'csv', layout)

describe('CSV layout evidence and independent candidate budgets', () => {
  it('keeps a valid comma table when incidental semicolons exceed another candidate column limit', async () => {
    const description = 'a;'.repeat(256)
    const sheet = await parse('MPN,Description\nR123,' + description)
    expect(sheet.header).toEqual(['MPN', 'Description'])
    expect(sheet.rows[0].cells[1].rawValue).toBe(description)
  })

  it('honors the explicit physical header even when auto header inference is ambiguous', async () => {
    const text = 'Board\nReference,Value\nR1,10k\nReference,Value\nR2,1k'
    const sheet = await parse(text, { headerRow: 2 })
    expect(sheet.header).toEqual(['Reference', 'Value'])
    expect(sheet.rows.map(row => [row.rowNumber, ...row.cells.map(cell => cell.display)])).toEqual([
      [3, 'R1', '10k'], [4, 'Reference', 'Value'], [5, 'R2', '1k']
    ])
    await expect(parse(text)).rejects.toThrow('file-header-ambiguous')
  })

  it('does not reject a long legal multi-field row because another candidate sees one oversized field', async () => {
    const left = 'a'.repeat(9000), right = 'b'.repeat(9000)
    const sheet = await parse('MPN,Description,Notes\nR123,' + left + ',' + right)
    expect(sheet.rows[0].cells.map(c => c.display)).toEqual(['R123', left, right])
  })

  it.each([false, true])('rejects a real 257-column semicolon table, never downgrading to one column (body=%s)', async body => {
    const header = ['MPN', 'Description', ...Array.from({ length: 255 }, (_, i) => 'H' + i)].join(';')
    const text = body ? header + '\n' + Array(257).fill('x').join(';') : header
    await expect(parse(text)).rejects.toThrow('file-shape-limit')
  })

  it('retains physical header indexing after a multiline quoted record and rejects its interior', async () => {
    const text = '"Board\nrevision",metadata\nReference,Value\nR1,10k'
    const sheet = await parse(text, { headerRow: 3 })
    expect(sheet.header).toEqual(['Reference', 'Value'])
    expect(sheet.rows[0].rowNumber).toBe(4)
    await expect(parse(text, { headerRow: 2 })).rejects.toThrow('file-header-invalid')
    await expect(parse(text, { headerRow: 5 })).rejects.toThrow('file-header-invalid')
    await expect(parse('MPN,Value;Notes', { headerRow: 2 })).rejects.toThrow('file-header-invalid')
    await expect(parse('MPN,Value', { headerRow: 0 })).rejects.toThrow('file-header-invalid')
  })

  it('retains a credible single-column layout despite incidental semicolons in descriptions', async () => {
    const text = 'Description\n10k; 1%; 0402\n20k; 1%; 0603'
    const sheet = await parse(text)
    expect(sheet.header).toEqual(['Description'])
    expect(sheet.rows.map(r => r.cells[0].display)).toEqual(['10k; 1%; 0402', '20k; 1%; 0603'])
  })

  it('preserves explicitly chosen separators and never guesses past a malformed selected layout', async () => {
    const text = 'Reference;Value;Description\nR1;10k;a,b,c'
    expect((await parse(text, { separator: ';' })).rows[0].cells[2].display).toBe('a,b,c')
    await expect(parse('MPN,Description\nX,"bad', { separator: ',' })).rejects.toThrow('file-delimited-invalid')
    await expect(parse('MPN,Description\nX,"bad')).rejects.toThrow('file-delimited-invalid')
    const tsv = await parseImport(bytes('MPN\tDescription\nX\tvalue; literal, text'), 'tsv')
    expect(tsv.rows[0].cells[1].display).toBe('value; literal, text')
  })

  it('reads back full-length formula-like CSV text with the protective apostrophe but does not raise the ordinary field limit', async () => {
    const original = '=' + 'a'.repeat(FILE_LIMITS.text - 1)
    const file = await exportTable(['Notes'], [[original]], 'csv')
    expect(file.diagnostics).toEqual(['formula-like-text-prefixed'])
    const protectedText = "'" + original
    expect((await parseImport(file.bytes, 'csv')).rows[0].cells[0].rawValue).toBe(protectedText)
    expect((await parseImport((await exportTable(['Notes'], [[protectedText]], 'csv')).bytes, 'csv')).rows[0].cells[0].rawValue).toBe(protectedText)
    await expect(parse('Notes\n' + 'a'.repeat(FILE_LIMITS.text + 1))).rejects.toThrow('file-text-limit')
    await expect(parse("Notes\n'" + 'a'.repeat(FILE_LIMITS.text))).rejects.toThrow('file-text-limit')
  })
})

it('uses the selected physical header beyond the bounded automatic preview window', async () => {
  const preamble = Array.from({ length: 20 }, (_, i) => 'Document line ' + i).join('\n')
  const sheet = await parse(preamble + '\nReference;Value\nR1;10k', { headerRow: 21 })
  expect(sheet.header).toEqual(['Reference', 'Value'])
  expect(sheet.rows[0].rowNumber).toBe(22)
})

it('does not silence a recognized malformed comma table using a weaker semicolon candidate', async () => {
  const text = 'Reference,Value,Description;Notes\nR1,10k,"unterminated;more'
  await expect(parse(text)).rejects.toThrow('file-delimited-invalid')
})

it('keeps a valid semicolon table when a comma probe would see too large a text field', async () => {
  const a = 'a'.repeat(10000), b = 'b'.repeat(10000)
  const sheet = await parse('MPN;Notes;Description\nX;' + a + ';' + b)
  expect(sheet.header).toEqual(['MPN', 'Notes', 'Description'])
  expect(sheet.rows[0].cells.map(cell => cell.display)).toEqual(['X', a, b])
})

it('does not flatten an oversized real semicolon table after an unrecognized title', async () => {
  const header = Array.from({length:257},(_,i)=>'H'+i).join(';')
  const row = Array(257).fill('data').join(';')
  await expect(parse('Board export\n' + header + '\n' + row)).rejects.toThrow('file-shape-limit')
})
