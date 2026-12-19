import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'

const sheetNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const officeRel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const packageRel = 'http://schemas.openxmlformats.org/package/2006/relationships'
const contentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'

// Authored against OOXML, with a ZIP codec independent of the spreadsheet reader/writer.
export function workbookFromXml(dimension: string, rows: string, date1904 = false): Uint8Array {
  const parts: Record<string, string> = {
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${contentType}sheet.main+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="${contentType}worksheet+xml"/>
      <Override PartName="/xl/styles.xml" ContentType="${contentType}styles+xml"/>
      <Override PartName="/xl/sharedStrings.xml" ContentType="${contentType}sharedStrings+xml"/>
    </Types>`,
    '_rels/.rels': `<Relationships xmlns="${packageRel}">
      <Relationship Id="rId1" Type="${officeRel}/officeDocument" Target="xl/workbook.xml"/>
    </Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${sheetNs}" xmlns:r="${officeRel}">
      <workbookPr date1904="${date1904 ? '1' : '0'}"/>
      <sheets><sheet name="非 ASCII 表" sheetId="1" r:id="rId1"/></sheets>
    </workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${packageRel}">
      <Relationship Id="rId1" Type="${officeRel}/worksheet" Target="worksheets/sheet1.xml"/>
      <Relationship Id="rId2" Type="${officeRel}/styles" Target="styles.xml"/>
      <Relationship Id="rId3" Type="${officeRel}/sharedStrings" Target="sharedStrings.xml"/>
    </Relationships>`,
    'xl/sharedStrings.xml': `<sst xmlns="${sheetNs}" count="2" uniqueCount="2">
      <si><t>料号</t></si><si><r><t>0012</t></r><r><t xml:space="preserve"> &amp; Ω</t></r></si>
    </sst>`,
    'xl/styles.xml': `<styleSheet xmlns="${sheetNs}">
      <numFmts count="2"><numFmt numFmtId="164" formatCode="0000"/>
        <numFmt numFmtId="165" formatCode="yyyy-mm-dd"/></numFmts>
      <fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
      <fills count="2"><fill><patternFill patternType="none"/></fill>
        <fill><patternFill patternType="gray125"/></fill></fills>
      <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
      <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
      <cellXfs count="3">
        <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
        <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
        <xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
      </cellXfs>
    </styleSheet>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${sheetNs}"><dimension ref="${dimension}"/>
      <sheetData>${rows}</sheetData>
    </worksheet>`
  }
  return zipSync(
    Object.fromEntries(Object.entries(parts).map(([name, xml]) => [name, strToU8(xml)]))
  )
}

export function readWorkbookXml(archive: Uint8Array, name: string): string {
  return strFromU8(unzipSync(archive)[name])
}
