import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import ExcelJS from 'virtual:derate-workbook'
import { parseImport, exportTable } from '@/features/materials/files/parser'
import { workbookFromXml } from '../../fixtures/materials/workbook-fixture'

const scalar = (value: string) => workbookFromXml('A1:A2', `<row r="1"><c r="A1" t="str"><v>Notes</v></c></row><row r="2"><c r="A2" t="str"><v>${value}</v></c></row>`)
const content = async (bytes: Uint8Array) => (await parseImport(bytes, 'xlsx')).rows[0].cells[0].rawValue

describe('XLSX decoded business limits and physical coordinates', () => {
  it('admits actual offset used range and rejects sparse rectangles, not absolute worksheet coordinates', async () => {
    const offset = workbookFromXml('AA30000:AB30001', '<row r="30000"><c r="AA30000" t="str"><v>MPN</v></c><c r="AB30000" t="str"><v>Value</v></c></row><row r="30001"><c r="AA30001" t="str"><v>fixture</v></c><c r="AB30001"><v>0</v></c></row>')
    const parsed = await parseImport(offset, 'xlsx')
    expect(parsed.rows[0]).toMatchObject({rowNumber:30001,cells:[{column:0,sourceColumn:27,rawValue:'fixture'},{column:1,sourceColumn:28,rawValue:0}]})
    await expect(parseImport(workbookFromXml('A1:B20001', '<row r="1"><c r="A1"><v>1</v></c></row><row r="20001"><c r="B20001"><v>2</v></c></row>'), 'xlsx')).rejects.toThrow('file-shape-limit:rows')
    await expect(parseImport(workbookFromXml('A1:IV1000', '<row r="1"><c r="A1"><v>1</v></c></row><row r="1000"><c r="IV1000"><v>2</v></c></row>'), 'xlsx')).rejects.toThrow('file-shape-limit:cells')
  })
  it('refuses a worksheet with omitted row and cell coordinates rather than guessing physical positions', async () => {
    const bytes = workbookFromXml('A1:A2', '<row><c t="str"><v>MPN</v></c></row><row><c t="str"><v>fixture</v></c></row>')
    await expect(parseImport(bytes,'xlsx')).rejects.toThrow('xlsx-container-invalid')
    const partial = workbookFromXml('A1:B2','<row r="1"><c r="A1" t="str"><v>MPN</v></c><c t="str"><v>Notes</v></c></row><row r="2"><c r="A2" t="str"><v>fixture</v></c><c t="str"><v>&amp;amp;_x005F_x0041_</v></c></row>')
    const parsed = await parseImport(partial,'xlsx')
    expect(parsed.header).toEqual(['MPN','Notes'])
    expect(parsed.rows[0].cells[1]).toMatchObject({column:1,rawValue:'&amp;_x0041_'})
  })
  it('ignores unused data-validation ranges without changing the real values or number formats', async () => {
    const parts = unzipSync(workbookFromXml('A1:B2','<row r="1"><c r="A1" t="str"><v>MPN</v></c><c r="B1" t="str"><v>Value</v></c></row><row r="2"><c r="A2" t="str"><v>fixture</v></c><c r="B2" s="1"><v>42</v></c></row>'))
    const name = 'xl/worksheets/sheet1.xml'
    parts[name] = strToU8(strFromU8(parts[name]).replace('</worksheet>','<dataValidations count="1"><dataValidation type="whole" sqref="A1:XFD2"><formula1>0</formula1></dataValidation></dataValidations></worksheet>'))
    const result = await parseImport(zipSync(parts),'xlsx')
    expect(result.header).toEqual(['MPN','Value'])
    expect(result.rows[0].cells).toMatchObject([{rawValue:'fixture'},{rawValue:42,display:'0042'}])
  })
  it('ignores >256 style-only cells and selects independently bounded worksheets', async () => {
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('Styles')
    sheet.addRow(['MPN','Value'])
    sheet.addRow(['fixture','10k'])
    for (let column=3;column<=260;column++) sheet.getCell(1,column).numFmt='0000'
    sheet.getCell('XFD1').numFmt='0000'
    const other=workbook.addWorksheet('Offset')
    other.getCell('XC40').value='MPN'
    other.getCell('XC41').value='second'
    const bytes=new Uint8Array(await workbook.xlsx.writeBuffer())
    expect((await parseImport(bytes,'xlsx')).header).toEqual(['MPN','Value'])
    expect((await parseImport(bytes,'xlsx',{worksheet:'Offset'})).rows[0].cells[0]).toMatchObject({sourceColumn:627,rawValue:'second'})
  })
  it('accepts decoded 16384 UTF-16 units including escaped text, rejects independent over-limit fixtures', async () => {
    for (const value of ['电'.repeat(5500),'电'.repeat(16384),'😀'.repeat(8192)]) expect(await content(scalar(value))).toBe(value)
    expect(await content(scalar('_x005F_x0041_'.repeat(2340)))).toBe('_x0041_'.repeat(2340))
    for (const value of ['电'.repeat(16385),'😀'.repeat(8193)]) await expect(content(scalar(value))).rejects.toThrow('file-text-limit')
    const originals=['电'.repeat(5500),'电'.repeat(16384),'😀'.repeat(8192),'_x0041_'.repeat(2340),'实体 & < > \r\n中文']
    const output=await exportTable(['Notes'],originals.map(value=>[value]),'xlsx')
    expect((await parseImport(output.bytes,'xlsx')).rows.map(row=>row.cells[0].rawValue)).toEqual(originals.map(value=>value.replace(/\r\n/g,'\n')))
  })
  it('preserves shared plain and rich annotation-free text and literal XML entities without escape markers', async () => {
    const parts = unzipSync(workbookFromXml('A1:A4', '<row r="1"><c r="A1" t="str"><v>Notes</v></c></row><row r="2"><c r="A2" t="s"><v>0</v></c></row><row r="3"><c r="A3" t="s"><v>1</v></c></row><row r="4"><c r="A4" t="str"><v>&amp;amp;</v></c></row>'))
    parts['xl/sharedStrings.xml'] = strToU8('<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2" uniqueCount="2"><si><t>纯文本&amp;amp;</t><rPh sb="0" eb="1"><t>phonetic</t></rPh></si><si><r><t>富文本</t></r><r><t>&amp;amp;</t></r><rPh sb="0" eb="1"><t>phonetic</t></rPh></si></sst>')
    expect((await parseImport(zipSync(parts), 'xlsx')).rows.map(row => row.cells[0].rawValue)).toEqual(['纯文本&amp;','富文本&amp;','&amp;'])
  })
  it('decodes rich shared and inline text once, excluding phonetic annotation', async () => {
    const parts=unzipSync(workbookFromXml('A1:B3', '<row r="1"><c r="A1" t="str"><v>Notes</v></c><c r="B1" t="str"><v>Number</v></c></row><row r="2"><c r="A2" t="s"><v>0</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><r><t>字面_x005F_x0041_</t></r><r><t>_x000d_</t></r><rPh sb="0" eb="1"><t>phonetic</t></rPh></is></c><c r="B3" s="1"><v>42</v></c></row>'))
    parts['xl/sharedStrings.xml']=strToU8('<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="1" uniqueCount="1"><si><r><t>中文&amp;_x000d_</t></r><r><t>_x005F_x0041_</t></r><rPh sb="0" eb="1"><t>phonetic</t></rPh></si></sst>')
    const result = await parseImport(zipSync(parts),'xlsx')
    expect(result.rows.map(row=>row.cells[0].rawValue)).toEqual(['中文&\r_x0041_','字面_x0041_\r'])
    expect(result.rows[1].cells[1]).toMatchObject({rawValue:42,display:'0042'})
  })
})


it('uses the immutable same-byte native/Worker cross-end fixtures and rejects over-limit text only after decode', async () => {
  const fixture = (name: string, sha: string) => {
    const bytes = new Uint8Array(readFileSync(new URL('../../fixtures/materials/' + name, import.meta.url)))
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(sha)
    return bytes
  }
  const exported = await parseImport(fixture('xlsx-budget-export.xlsx','3e941c77f05b703bb2b38f044573b50b808fa59c1bec28b5980a8bef84f6a867'),'xlsx')
  expect(exported.rows.map(row=>row.cells[0].rawValue)).toEqual(['电'.repeat(5500),'电'.repeat(16384),'😀'.repeat(8192),'_x0041_'.repeat(2340),'实体 & < > \n中文'])
  const caches = await parseImport(fixture('xlsx-budget-caches.xlsx','9868a9bdb86f6eb60d925002bd23d99ce8b7e0b1d8ad57f0c04057b082dee605'),'xlsx')
  expect(caches.rows[0].cells).toMatchObject([{rawValue:45292.0000000001,display:'2024-01-01'},{rawValue:null,empty:true},{rawValue:0,formula:'2-2'},{rawValue:false,formula:'FALSE()'},{rawValue:'',empty:false,formula:'""'},{rawValue:'&amp;'}])
  await expect(parseImport(fixture('xlsx-budget-over-han.xlsx','ff6a63dc54b6c0ee14dd9ff6d58979a77242d7dbfdfd80e3d3816d24a3f4937e'),'xlsx')).rejects.toThrow('file-text-limit')
  await expect(parseImport(fixture('xlsx-budget-over-emoji.xlsx','8b8ca51b5136142cfebfcb7b5ba7e9ca5f2a259c7cb0990788accb20663939f2'),'xlsx')).rejects.toThrow('file-text-limit')
})
