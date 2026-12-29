import { describe, it, expect, vi } from 'vitest'
import { previewBomColumns, validateBomOverrides } from '@/features/materials/files/bom-columns'
import ExcelJS from 'virtual:derate-workbook'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { workbookFromXml, readWorkbookXml } from '../../fixtures/materials/workbook-fixture'
import { parseImport, exportTable, FILE_LIMITS } from '@/features/materials/files/parser'
import { encodeFileFrame, decodeFileFrame } from '@/infrastructure/material-files/frame'
import { FileService } from '@/features/materials/files/client'

describe('real bounded file codecs', () => {
  it('fences late picker completion after cancellation and refuses a concurrent file task', async () => {
    let release!: (token: string) => void
    let consumed = false
    const service = new FileService({
      choose: () =>
        new Promise((resolve) => {
          release = resolve
        }),
      consume: async () => {
        consumed = true
        throw new Error('must-not-consume')
      }
    })
    const choosing = service.choose()
    const cancelled = expect(choosing).rejects.toThrow('cancelled')
    await expect(service.choose()).rejects.toThrow('file-job-active')
    service.cancel()
    release('late-native-grant')
    await cancelled
    expect(consumed).toBe(false)
  })
  it('transfers only the borrowed payload and can retry after in-flight cancellation', async () => {
    const frame = new Uint8Array([99, 65, 66, 98])
    const payload = frame.subarray(1, 3)
    const replies: Array<() => void> = []
    const transferred: number[][] = []
    class FileWorker {
      onmessage!: (event: { data: unknown }) => void
      terminate() {}
      postMessage(request: { bytes: ArrayBuffer }, transfer: ArrayBuffer[]) {
        const received = structuredClone(request, { transfer })
        expect(request.bytes.byteLength).toBe(0)
        transferred.push([...new Uint8Array(received.bytes)])
        replies.push(() => this.onmessage({ data: { protocol: 1, ok: true, result: { rows: [] } } }))
      }
    }
    vi.stubGlobal('Worker', FileWorker)
    try {
      const service = new FileService({
        choose: async () => null,
        consume: async () => ({ name: 'a.csv', format: 'csv', sha256: '', bytes: payload })
      })
      const first = expect(service.consume('a')).rejects.toThrow('cancelled')
      await Promise.resolve()
      service.cancel()
      await first
      const retried = service.consume('b')
      await Promise.resolve()
      for (const reply of replies) reply()
      expect((await retried).sheet.rows).toEqual([])
      expect(transferred).toEqual([[65,66],[65,66]])
      expect([...frame]).toEqual([99,65,66,98])
    } finally {
      vi.unstubAllGlobals()
    }
  })
  it('uses a bounded binary frame instead of a JSON number array', () => {
    const bytes = new Uint8Array([0, 255, 3, 5])
    const encoded = encodeFileFrame({ name: '非 ASCII.csv' }, bytes)
    expect([...encoded.slice(0, 4)]).toEqual([80, 66, 70, 49])
    const decoded = decodeFileFrame(encoded.buffer)
    expect(decoded.metadata.name).toBe('非 ASCII.csv')
    expect(decoded.bytes).toEqual(bytes)
    const malformed = encoded.slice()
    new DataView(malformed.buffer).setUint32(4, 0xffffffff, true)
    expect(() => decodeFileFrame(malformed.buffer)).toThrow('file-frame-limit')
  })
  it('admits exactly 25,165,824 payload bytes through real CSV codecs and frame, rejects the next byte', async () => {
    // Independent public boundary, not derived from either implementation.
    const limit = 25_165_824
    const regular = 'a'.repeat(8188)
    const available = limit - 10 // UTF-8 BOM + quoted Notes header.
    const fullRows = Math.floor(available / 8192)
    const last = 'b'.repeat(available % 8192 - 4)
    const rows = [...Array.from({ length: fullRows }, () => [regular]), [last]]
    const exported = await exportTable(['Notes'], rows, 'csv')
    expect(exported.bytes.byteLength).toBe(limit)
    expect(createHash('sha256').update(exported.bytes).digest('hex')).toBe(
      '54a1f248fd413bfc17f594ed7fb640841f8fc71f020824964a4736cfcc312e72'
    )
    const parsed = await parseImport(exported.bytes, 'csv', { separator: ',', headerRow: 1 })
    expect(parsed.header).toEqual(['Notes'])
    expect(parsed.rows).toHaveLength(rows.length)
    expect(parsed.rows[0].cells[0].rawValue).toBe(regular)
    expect(parsed.rows.at(-1)?.cells[0].rawValue).toBe(last)

    const frame = encodeFileFrame({ name: 'boundary.csv' }, exported.bytes)
    const decoded = decodeFileFrame(frame.buffer)
    expect(decoded.metadata).toEqual({ name: 'boundary.csv' })
    expect(decoded.bytes.byteLength).toBe(limit)
    // Verify every byte, without a 24 MiB per-byte assertion amplification.
    expect(createHash('sha256').update(decoded.bytes).digest('hex')).toBe(
      createHash('sha256').update(exported.bytes).digest('hex')
    )

    const over = new Uint8Array(limit + 1)
    over.set(exported.bytes.subarray(0, limit - 1))
    over.set([98, 34], limit - 1)
    await expect(parseImport(over, 'csv', { separator: ',', headerRow: 1 })).rejects.toThrow('file-limit')
    await expect(exportTable(['Notes'], [...rows.slice(0, -1), [last + 'b']], 'csv')).rejects.toThrow('file-limit')
    expect(() => encodeFileFrame({ name: 'boundary.csv' }, over)).toThrow('file-frame-limit')
    const oversizedFrame = new Uint8Array(frame.byteLength + 1)
    oversizedFrame.set(frame)
    expect(() => decodeFileFrame(oversizedFrame.buffer)).toThrow('file-frame-limit')
  }, 20_000)

  it('keeps metadata bytes and malformed frame limits independent of the file payload', () => {
    const encoder = new TextEncoder()
    const metadata = { name: 'a'.repeat(8192 - encoder.encode(JSON.stringify({ name: '' })).length) }
    const frame = encodeFileFrame(metadata, Uint8Array.of(42))
    expect(new DataView(frame.buffer).getUint32(4, true)).toBe(8192)
    expect(decodeFileFrame(frame.buffer)).toEqual({ metadata, bytes: Uint8Array.of(42) })
    expect(() => encodeFileFrame({ name: metadata.name + 'a' }, Uint8Array.of(42))).toThrow('file-frame-limit')
    const tooMuchMeta = new Uint8Array(8 + 8193)
    tooMuchMeta.set([80, 66, 70, 49])
    new DataView(tooMuchMeta.buffer).setUint32(4, 8193, true)
    expect(() => decodeFileFrame(tooMuchMeta.buffer)).toThrow('file-frame-limit')

    const raw = (json: string) => {
      const meta = encoder.encode(json)
      const bytes = new Uint8Array(8 + meta.length)
      bytes.set([80, 66, 70, 49])
      new DataView(bytes.buffer).setUint32(4, meta.length, true)
      bytes.set(meta, 8)
      return bytes
    }
    expect(() => decodeFileFrame(raw('{').buffer)).toThrow()
    for (const invalid of ['[]', 'null', '42']) {
      expect(() => decodeFileFrame(raw(invalid).buffer)).toThrow('file-metadata-invalid')
    }
    expect(() => decodeFileFrame(frame.slice(0, 7).buffer)).toThrow('file-frame-invalid')
    const badMagic = frame.slice()
    badMagic[0] = 0
    expect(() => decodeFileFrame(badMagic.buffer)).toThrow('file-frame-invalid')
    expect(() => decodeFileFrame(frame.slice(0, -2).buffer)).toThrow('file-frame-limit')
  })

  it('retains first-sheet row/column positions, duplicates, blanks and typed workbook display', async () => {
    const fixture = workbookFromXml(
      'C3:I6',
      `
      <row r="3">
        <c r="C3" t="s"><v>0</v></c><c r="D3" t="inlineStr"><is><t>数量</t></is></c>
        <c r="E3" t="s"><v>0</v></c><c r="G3" t="inlineStr"><is><t>日期</t></is></c>
        <c r="H3" t="inlineStr"><is><t>精度</t></is></c><c r="I3" t="inlineStr"><is><t>大数</t></is></c>
      </row>
      <row r="4">
        <c r="C4" t="s"><v>1</v></c><c r="D4" s="1"><v>7</v></c>
        <c r="E4" t="inlineStr"><is><t>第二料号</t></is></c>
        <c r="G4" s="2"><v>45292</v></c><c r="H4"><v>0.000000123456789012345</v></c>
        <c r="I4"><v>999999999999999</v></c>
      </row>
      <row r="6">
        <c r="C6" t="inlineStr"><is><t>尾行</t></is></c><c r="D6"><v>0</v></c><c r="F6" t="b"><v>1</v></c>
      </row>`
    )
    const parsed = await parseImport(fixture, 'xlsx')
    expect(parsed.header).toEqual(['料号', '数量', '料号', '', '日期', '精度', '大数'])
    expect(parsed.rows.map((row) => row.rowNumber)).toEqual([4, 5, 6])
    expect(parsed.rows[0].cells[0]).toMatchObject({ rawValue: '0012 & Ω', column: 0 })
    expect(parsed.rows[0].cells[1]).toMatchObject({
      rawValue: 7,
      display: '0007',
      name: '数量',
      column: 1
    })
    expect(parsed.rows[0].cells[4]).toMatchObject({ rawValue: 45292, display: '2024-01-01' })
    expect(parsed.rows[0].cells[5].rawValue).toBe(0.000000123456789012345)
    expect(parsed.rows[0].cells[6].rawValue).toBe(999999999999999)
    expect(parsed.rows[1].cells.every((cell) => cell.empty && cell.rawValue === null)).toBe(true)
    expect(parsed.rows[2].cells[1].rawValue).toBe(0)
    expect(parsed.rows[2].cells[3].rawValue).toBe(true)
  })
  it('uses literal text on XLSX export and warns about delimited formula protection', async () => {
    const values = [
      '=1+2',
      '+CMD',
      '-2',
      '@SUM(A1)',
      '普通文本',
      '0012',
      '900719925474099312345',
      'a,"b"\n下一行',
      ''
    ]
    const workbook = await exportTable(
      ['原值'],
      values.map((value) => [value]),
      'xlsx'
    )
    const parsed = await parseImport(workbook.bytes, 'xlsx')
    expect(parsed.rows.map((row) => row.cells[0].rawValue)).toEqual(values)
    expect(parsed.rows.every((row) => !row.cells[0].formula)).toBe(true)
    const sheetXml = readWorkbookXml(workbook.bytes, 'xl/worksheets/sheet1.xml')
    expect(sheetXml).not.toMatch(/<f(?:\s|>)/)
    expect(sheetXml).not.toContain('<hyperlink')
    expect(readWorkbookXml(workbook.bytes, 'xl/workbook.xml')).toContain('选型清单')
    const csv = await exportTable(
      ['原值'],
      values.map((value) => [value]),
      'csv'
    )
    expect([...csv.bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    expect(csv.diagnostics).toEqual(['formula-like-text-prefixed'])
    expect((await parseImport(csv.bytes, 'csv')).rows.map((row) => row.cells[0].rawValue)).toEqual([
      "'=1+2",
      "'+CMD",
      "'-2",
      "'@SUM(A1)",
      ...values.slice(4)
    ])
  })
  it('never evaluates formula cells; preserves cached values, formulas and corrected 1904 date serial', async () => {
    const fixture = workbookFromXml(
      'A1:C2',
      `
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>日期</t></is></c>
        <c r="C1" t="inlineStr"><is><t>公式文字</t></is></c></row>
      <row r="2"><c r="A2"><f>1+2</f><v>31</v></c><c r="B2" s="2"><v>43830</v></c>
        <c r="C2" t="str"><f>CONCAT(&quot;给&quot;,&quot;定&quot;)</f><v>既有缓存</v></c></row>`,
      true
    )
    const parsed = await parseImport(fixture, 'xlsx')
    expect(parsed.rows[0].cells[0]).toMatchObject({ rawValue: 31, formula: '1+2' })
    expect(parsed.rows[0].cells[1]).toMatchObject({ rawValue: 43830, display: '2024-01-01' })
    expect(parsed.rows[0].cells[2]).toMatchObject({
      rawValue: '既有缓存',
      formula: 'CONCAT("给","定")'
    })
    expect(parsed.diagnostics).toEqual(['formula-cached-value-only'])
  })
  it('distinguishes missing and empty formula caches and keeps exact styled date serials', async () => {
    const fixture = workbookFromXml(
      'A1:E2',
      `
      <row r="1">
        <c r="A1" t="inlineStr"><is><t>空字符串缓存</t></is></c>
        <c r="B1" t="inlineStr"><is><t>无缓存</t></is></c>
        <c r="C1" t="inlineStr"><is><t>零值缓存</t></is></c>
        <c r="D1" t="inlineStr"><is><t>布尔缓存</t></is></c>
        <c r="E1" t="inlineStr"><is><t>原始日期值</t></is></c>
      </row>
      <row r="2">
        <c r="A2" t="str"><f>&quot;&quot;</f><v></v></c>
        <c r="B2"><f>1+1</f></c>
        <c r="C2"><f>2-2</f><v>0</v></c>
        <c r="D2" t="b"><f>FALSE()</f><v>0</v></c>
        <c r="E2" s="2"><v>45292.0000000001</v></c>
      </row>`
    )
    const { rows, diagnostics } = await parseImport(fixture, 'xlsx')
    expect(rows[0].cells[0]).toMatchObject({
      rawValue: '',
      display: '',
      formula: '""',
      empty: false
    })
    expect(rows[0].cells[1]).toMatchObject({ rawValue: null, display: '', empty: true })
    expect(rows[0].cells[1]).not.toHaveProperty('formula')
    expect(rows[0].cells[2]).toMatchObject({ rawValue: 0, formula: '2-2', empty: false })
    expect(rows[0].cells[3]).toMatchObject({ rawValue: false, formula: 'FALSE()', empty: false })
    expect(rows[0].cells[4]).toMatchObject({ rawValue: 45292.0000000001, display: '2024-01-01' })
    expect(diagnostics).toEqual(['formula-cached-value-only'])
  })

  it('round trips SpreadsheetML text escapes without losing legacy bare CR or literal markers', async () => {
    const legacy = workbookFromXml(
      'A1:A5',
      `<row r="1"><c r="A1" t="str"><v>备注</v></c></row>
      <row r="2"><c r="A2" t="str"><v xml:space="preserve">中文_x000d_\n下一行</v></c></row>
      <row r="3"><c r="A3" t="str"><v>裸回车_x000d_后</v></c></row>
      <row r="4"><c r="A4" t="str"><v>字面量_x005F_x000D_</v></c></row>
      <row r="5"><c r="A5" t="inlineStr"><is><t>内联_x005F_x000D_</t></is></c></row>`
    )
    const cells = (sheet: Awaited<ReturnType<typeof parseImport>>) =>
      sheet.rows.map((row) => row.cells[0].rawValue)
    expect(cells(await parseImport(legacy, 'xlsx'))).toEqual([
      '中文\n下一行',
      '裸回车\r后',
      '字面量_x000D_',
      '内联_x000D_'
    ])

    const values = ['中文\t"引号"\r\n下一行', '裸回车\r后', '字面量_x000D_', '_x005F_x000D_', '_x005F_x000d_', '控制\u000b字符']
    const rows = values.map((value) => [value])
    const workbook = await exportTable(['备注'], rows, 'xlsx')
    expect(readWorkbookXml(workbook.bytes, 'xl/sharedStrings.xml')).toContain('_x005F_x000D_')
    expect(cells(await parseImport(workbook.bytes, 'xlsx'))).toEqual([
      values[0].replace(/\r\n/g, '\n'),
      ...values.slice(1)
    ])

    const csv = await exportTable(['备注'], rows, 'csv')
    expect(cells(await parseImport(csv.bytes, 'csv'))).toEqual(values)
  })

  it('rejects an actual binary XLS even if renamed XLSX, but accepts a valid replacement workbook', async () => {
    const legacy = new Uint8Array(
      readFileSync(new URL('../../fixtures/materials/legacy-bom.xls', import.meta.url))
    )
    expect([...legacy.slice(0, 8)]).toEqual([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
    await expect(parseImport(legacy, 'xlsx')).rejects.toThrow('file-xls-unsupported')
    await expect(parseImport(legacy, 'csv')).rejects.toThrow('file-xls-unsupported')
    const valid = workbookFromXml(
      'A1:A2',
      `
      <row r="1"><c r="A1" t="s"><v>0</v></c></row>
      <row r="2"><c r="A2" t="inlineStr"><is><t>REF-R10K</t></is></c></row>`
    )
    expect((await parseImport(valid, 'xlsx')).rows[0].cells[0].rawValue).toBe('REF-R10K')
    await expect(parseImport(new TextEncoder().encode('料号,数量'), 'xlsx')).rejects.toThrow(
      'xlsx-container-invalid'
    )
  })
  it('rejects bad CSV and rejects oversized rows/cells before materializing a workbook', async () => {
    const parse = (text: string) => parseImport(new TextEncoder().encode(text), 'csv')
    for (const invalid of ['"unterminated', '"closed"junk', 'a"b'])
      await expect(parse(invalid)).rejects.toThrow('file-delimited-invalid')
    await expect(parse('h\n' + 'a'.repeat(FILE_LIMITS.text + 1))).rejects.toThrow('file-text-limit')
    await expect(parse(Array(258).join(','))).rejects.toThrow('file-shape-limit:columns')
    await expect(parse('h\n' + 'a\n'.repeat(FILE_LIMITS.rows))).rejects.toThrow('file-shape-limit:rows')
    await expect(parseImport(new Uint8Array([0xff]), 'csv')).rejects.toThrow()
  })
})

describe('portable import layout', () => {
  it('takes a semicolon source, an explicit physical header, duplicate labels and quoted newlines', async () => {
    const bytes = new TextEncoder().encode('Board v1\r\nValue;Value;Note\r\n10k;0;"one\ntwo"\r\n22k;3;end')
    const sheet = await parseImport(bytes, 'csv', { headerRow: 2 })
    expect(sheet.header).toEqual(['Value', 'Value', 'Note'])
    expect(await parseImport(bytes, 'csv')).toEqual(sheet)
    expect(sheet.rows.map((row) => row.rowNumber)).toEqual([3, 5])
    expect(sheet.rows[0].cells.map(({ column, rawValue }) => [column, rawValue])).toEqual([[0, '10k'], [1, '0'], [2, 'one\ntwo']])
  })
  it('reads strict GBK and UTF-16LE, rejecting conflicting and invalid explicit encodings', async () => {
    const gbk = Uint8Array.from([0xc1, 0xcf, 0x2c, 0x4d, 0x50, 0x4e, 10, 0x30, 0x2c, 0x58])
    expect((await parseImport(gbk, 'csv')).header).toEqual(['料', 'MPN'])
    await expect(parseImport(gbk, 'csv', { encoding: 'utf-8' })).rejects.toThrow('file-encoding-invalid')
    const text = '值,MPN\n0,X'
    const utf16 = Uint8Array.from([255, 254, ...text.split('').flatMap(c => [c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8])])
    expect((await parseImport(utf16, 'csv')).rows[0].cells[0].rawValue).toBe('0')
    await expect(parseImport(utf16, 'csv', { encoding: 'gbk' })).rejects.toThrow('file-encoding-conflict')
  })
  it('does not pick between two equally consistent separators without explicit input, but accepts semicolons inside comma-CSV descriptions', async () => {
    const ambiguous = new TextEncoder().encode('MPN,Value;Notes\nX,0;example')
    await expect(parseImport(ambiguous, 'csv')).rejects.toThrow('file-delimiter-ambiguous')
    expect((await parseImport(ambiguous, 'csv', { separator: ';' })).header).toEqual(['MPN,Value', 'Notes'])

    const realBom = new TextEncoder().encode(
      'Reference,MPN,Description,Qty\nR1,RC0402FR-0710KL,10k; 1%; 0402,2\nR2,RC0402FR-07100KL,100k 1% 0402,1'
    )
    const parsedBom = await parseImport(realBom, 'csv')
    expect(parsedBom.header).toEqual(['Reference', 'MPN', 'Description', 'Qty'])
    expect(parsedBom.rows[0].cells[2].display).toBe('10k; 1%; 0402')

    const quotedBom = new TextEncoder().encode(
      'Reference,Description,Qty\nR1,"10k; 1%; 0402",2\nR2,"22k; 5%; 0603",1'
    )
    const parsedQuoted = await parseImport(quotedBom, 'csv')
    expect(parsedQuoted.header).toEqual(['Reference', 'Description', 'Qty'])
    expect(parsedQuoted.rows[0].cells[1].display).toBe('10k; 1%; 0402')
  })
  it('accepts whole-row styled XLSX dimensions (A1:XFD50) while rejecting actual far-out populated cells', async () => {
    const styled = workbookFromXml(
      'A1:XFD50',
      `
      <row r="1">
        <c r="A1" t="inlineStr"><is><t>MPN</t></is></c>
        <c r="B1" t="inlineStr"><is><t>Value</t></is></c>
        <c r="XFD1" s="1"/>
      </row>
      <row r="2">
        <c r="A2" t="inlineStr"><is><t>RC0402FR-0710KL</t></is></c>
        <c r="B2" t="inlineStr"><is><t>10k</t></is></c>
      </row>`
    )
    const parsed = await parseImport(styled, 'xlsx')
    expect(parsed.header).toEqual(['MPN', 'Value'])
    expect(parsed.rows[0].cells.map((c) => c.rawValue)).toEqual(['RC0402FR-0710KL', '10k'])

    const sparseFar = workbookFromXml(
      'A1:XFD2',
      `<row r="1"><c r="A1" t="inlineStr"><is><t>MPN</t></is></c><c r="XFD1" t="inlineStr"><is><t>Far</t></is></c></row>`
    )
    await expect(parseImport(sparseFar, 'xlsx')).rejects.toThrow('file-shape-limit')
  })
  it('selects a second worksheet and a physical header after a title', async () => {
    const workbook = new ExcelJS.Workbook()
    workbook.addWorksheet('Cover').addRow(['Instructions'])
    const parts = workbook.addWorksheet('Parts')
    parts.getCell('C1').value = 'Board 7'
    parts.getCell('C2').value = 'MPN'
    parts.getCell('D2').value = 'Value'
    parts.getCell('C3').value = 'M123'
    parts.getCell('D3').value = 0
    const bytes = new Uint8Array(await workbook.xlsx.writeBuffer())
    await expect(parseImport(bytes, 'xlsx', { worksheet: 'missing' })).rejects.toThrow('file-worksheet-invalid')
    const sheet = await parseImport(bytes, 'xlsx', { worksheet: 'Parts', headerRow: 2 })
    expect(sheet.header).toEqual(['MPN', 'Value'])
    expect(sheet.rows[0].rowNumber).toBe(3)
    expect(sheet.rows[0].cells[1]).toMatchObject({ rawValue: 0, column: 1, sourceColumn: 4 })
  })
  it('keeps duplicate labels and requires a unique role map by physical position', async () => {
    const sheet = await parseImport(new TextEncoder().encode('MPN,MPN\nA,B'), 'csv')
    expect(previewBomColumns(sheet).map(({ index, role, ambiguous }) => [index, role, ambiguous]))
      .toEqual([[0, 'manufacturerPartNumber', true], [1, 'manufacturerPartNumber', true]])
    expect(() => validateBomOverrides(sheet, {})).toThrow('file-column-role-ambiguous')
    expect(() => validateBomOverrides(sheet, { 0: 'unknown', 1: 'manufacturerPartNumber' })).not.toThrow()
    expect(sheet.rows[0].cells.map(cell => cell.rawValue)).toEqual(['A', 'B'])
  })

})


it('allows duplicate descriptive notes while marking assembly columns explicitly', async () => {
  const sheet = await parseImport(new TextEncoder().encode('MPN,Notes,Remark,Fitted,DNP,Comment\nA,first,second,yes,no,OK'), 'csv')
  expect(previewBomColumns(sheet).map(column => column.role)).toEqual(['manufacturerPartNumber','remark','remark','assemblyInclude','assemblyExclude','remark'])
  expect(() => validateBomOverrides(sheet, {})).not.toThrow()
  expect(previewBomColumns(sheet)[5].requiresConfirmation).toBe(true)
})
