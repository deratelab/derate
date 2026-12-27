/**
 * `PART_NUMBER_SAMSUNG_CL_SERIES_IMPORT_ALIGNMENT_IMPLEMENTATION` 定向验证。
 *
 * 覆盖规划 DoD 1–5：
 * - 共享 prepare/adapter 的 confirmed 集**精确等于**五条已闭合 exact PN；PARTIAL / OBSERVED_SUBSET；
 *   八条 SOURCE_PENDING、Guide 示例、`#` 占位符、语法探针、其它包装后缀均不进入确认输入；
 * - 五条独立 source oracle：测试**自己重读原厂 HTML 快照**（不复用 manifest/adapter/catalog 的值），
 *   对 parser、catalog 五字段与 exact 语义逐项比对；
 * - fail-closed：来源 hash 漂移、错误来源页、字段冲突、规则推导 SKU、错误页 / 仅 stem / `#` /
 *   一般包装码 / 未列后缀都不能获得确认；
 * - 确定性：同输入 CLI 双跑字节一致，输入重复确定；SI-3 提案 `applied:false`、五条 UNCHANGED；
 * - 既有 evaluator 的 exact / free-text / 规格 / FULL_BOM_ROW / STRUCTURED_BOM_FIELDS 语义，
 *   耐压不足 reference 不推荐、介质/尺寸硬冲突 filtered、parser-only 不推荐；
 * - catalog=101 / Samsung CL=13 不变，src 零 diff（由 git diff 外部核对）。
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { historicalCatalogPath, partDatabase } from '../support/historical-reference-catalog'
import { evaluateMaterialLibraryBom, evaluateMaterialLibraryText, evaluateMaterialLibrarySpec, evaluateMaterialLibraryRequest } from '../support/historical-material-business'

/** 完整 PN 使用显式 identity 请求；text 入口只处理描述/规格/关键词。 */
function evaluateExact(pn: string, entries = partDatabase) {
  const request = { category: 'mlcc' as const, exactPartNumber: pn, textTokens: [], capability: {} }
  const pool = evaluateMaterialLibraryRequest(request, entries, 'identity')
  return {
    request,
    blocked: false,
    pool,
    requestErrors: pool.requestErrors,
    missingCore: pool.missingCore,
    complete: pool.complete,
    totalCount: pool.totalCount,
    decisions: pool.page(0, 100)
  }
}
import type { ParsedPart } from '@/domain/part-number/types'
import { parseMaterialPartNumberOrNull as parsePartNumber } from '../support/parsed-part'
import { buildCatalogProposal } from '../../../tools/part-number-series-import/catalog-proposal'
import { readEvidenceFile, readReplayFile, resolveReplayPath } from '../../../tools/part-number-series-import/evidence-paths'
import { prepareSeriesImport } from '../../../tools/part-number-series-import/prepare'
import { adapterBySeriesKey } from '../../../tools/part-number-series-import/adapters'
import type { DirectSkuEvidence, SeriesImportManifest } from '../../../tools/part-number-series-import/types'

const frontendRoot = path.resolve(__dirname, '../../..')
const manifestDirectory = 'docs/maintenance/evidence/part-number/series-import'
const rawDirectory = 'docs/maintenance/evidence/part-number/samsung-cl-source-alignment/raw'
const cliPath = path.resolve(frontendRoot, 'tools/part-number-series-import/cli/series-import.cjs')
const temporaryDirectories: string[] = []

function temporaryDirectory(): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'samsung-cl-series-import-'))
  temporaryDirectories.push(directory)
  return directory
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const manifestText = readReplayFile(manifestDirectory + '/samsung-cl.source-manifest.v1.json', process.env, frontendRoot).toString('utf8')
const pages = new Map<string, string>()
function rawPage(file: string): string {
  const cached = pages.get(file)
  if (cached !== undefined) return cached
  const text = readEvidenceFile(rawDirectory + '/' + file).toString('utf8')
  pages.set(file, text)
  return text
}

function loadManifest(): SeriesImportManifest {
  return JSON.parse(manifestText) as SeriesImportManifest
}

const adapter = adapterBySeriesKey('samsung-cl')
if (!adapter) throw new Error('samsung-cl adapter missing')

const prepared = prepareSeriesImport(loadManifest(), frontendRoot)
const DIRECT_EVIDENCE = loadManifest().skuEvidence.filter(
  (item): item is DirectSkuEvidence => item.kind !== 'NAMING_EXAMPLE'
)

/**
 * 五条已闭合 exact PN 及其**来源快照文件**。
 * 测试只用这里声明的文件名去读原厂字节，再用该页面的 `ul.partlist` 与规格表独立复算 expected。
 */
const CLOSED_TARGETS = [
  { pn: 'CL05B104KA5NNNC', file: 'CL05B104KA5NNN.do.html', size: '0402', cap: '100nF', capUnit: 'nF', capRaw: '100.0nF', voltage: '25V', voltageRaw: '25.0Vdc' },
  { pn: 'CL10B104KA8NNNC', file: 'CL10B104KA8NNN.do.html', size: '0603', cap: '100nF', capUnit: 'nF', capRaw: '100.0nF', voltage: '25V', voltageRaw: '25.0Vdc' },
  { pn: 'CL10B104KB8NNNC', file: 'CL10B104KB8NNN.do.html', size: '0603', cap: '100nF', capUnit: 'nF', capRaw: '100.0nF', voltage: '50V', voltageRaw: '50.0Vdc' },
  { pn: 'CL21B105KBFNNNE', file: 'CL21B105KBFNNN.do.html', size: '0805', cap: '1μF', capUnit: 'μF', capRaw: '1.0uF', voltage: '50V', voltageRaw: '50.0Vdc' },
  { pn: 'CL31B106KLHNNNE', file: 'CL31B106KLHNNN.do.html', size: '1206', cap: '10μF', capUnit: 'μF', capRaw: '10.0uF', voltage: '35V', voltageRaw: '35.0Vdc' }
] as const

const PENDING_PNS = [
  'CL03B104KQ3NNNC',
  'CL05B104KB5NNNC',
  'CL10B105KB8NNNC',
  'CL10B102KB8NNNC',
  'CL10C101JB8NNNC',
  'CL10C103JB8NNNC',
  'CL21B104KBCNNNC',
  'CL31B104KBCNNNC'
] as const

/** 只从原厂字节里取包装清单（`ul.partlist`），不复用 manifest/adapter 的值 */
function partListOf(file: string): string[] {
  const text = rawPage(file)
  const block = /<ul class="partlist">(.*?)<\/ul>/s.exec(text)
  if (!block) throw new Error(`no ul.partlist in ${file}`)
  return [...block[1].matchAll(/<li>(.*?)<\/li>/gs)].map((m) => m[1].trim())
}

/** 仅提取离线规格表单元格纯文本（逐字符剥离标签，保证结果不含 `<`） */
function stripHtmlTags(raw: string): string {
  let out = ''
  let inTag = false
  for (const ch of raw) {
    if (ch === '<') {
      inTag = true
    } else if (ch === '>') {
      inTag = false
    } else if (!inTag) {
      out += ch
    }
  }
  return out
}

/** 只从原厂字节里取 `th scope="row"` 规格字段（结构/字段名定位） */
function specFieldOf(file: string, row: string): string {
  const text = rawPage(file)
  const m = new RegExp(`<th scope="row">\\s*${row}\\s*</th>\\s*<td>(.*?)</td>`, 's').exec(text)
  if (!m) throw new Error(`no ${row} in ${file}`)
  return stripHtmlTags(m[1]).replace(/\s+/g, ' ').trim()
}

function paramValue(parsed: ParsedPart | null, name: string): string | undefined {
  return parsed?.params.find((p) => p.name === name)?.value
}

function findEntry(pn: string) {
  return partDatabase.find((entry) => entry.partNumber === pn) ?? null
}

describe('Samsung CL — SI-1 来源契约与 confirmed 边界', () => {
  it('六份来源全部 READY 且声明 hash 与原件逐字节一致', () => {
    expect(prepared.report.normalizedSourceMetadata.sources).toHaveLength(6)
    for (const source of prepared.report.normalizedSourceMetadata.sources) {
      expect(source.status, source.sourceId).toBe('READY')
      expect(source.sha256, source.sourceId).toMatch(/^[A-F0-9]{64}$/)
      expect(source.sha256, source.sourceId).toBe(source.expectedSha256)
    }
  })

  it('guide 与第五条产品页的 hash 与冻结规划逐字一致', () => {
    const byId = new Map(prepared.report.normalizedSourceMetadata.sources.map((s) => [s.sourceId, s]))
    expect(byId.get('samsung-cl-guide')?.sha256).toBe(
      'D3076598FE4C3DF3313EA0D945865AD6636E0E5014076AD142A9CC899132D26A'
    )
    expect(byId.get('samsung-cl-cl21b105kbfnnn')?.sha256).toBe(
      '27E7C964FC50DB4F4653557A0F37E2FF06E681396591FE8E569DEC381F7E7E5D'
    )
  })

  it('confirmed 集精确等于五条已闭合 exact PN（PARTIAL / OBSERVED_SUBSET）', () => {
    const confirmed = [...prepared.report.importResult.confirmedPartNumbers].sort()
    expect(confirmed).toEqual(CLOSED_TARGETS.map((t) => t.pn).sort())
    expect(prepared.report.status).toBe('PARTIAL')
    expect(prepared.report.confirmedSkuEvidence.coverage).toBe('OBSERVED_SUBSET')
    expect(prepared.report.confirmedSkuEvidence.conflicts).toEqual([])
    expect(adapter.confirmedPartNumbers).toEqual(CLOSED_TARGETS.map((t) => t.pn))
  })

  it('八条 SOURCE_PENDING 与其它包装码均不进入确认输入', () => {
    const confirmed = new Set(prepared.report.importResult.confirmedPartNumbers)
    for (const pn of PENDING_PNS) {
      expect(confirmed.has(pn), `${pn} 仍为 SOURCE_PENDING，不得确认`).toBe(false)
    }
    // 各产品页同页另列的其它包装后缀：属于来源记录，不是本轮确认输入
    for (const pn of ['CL10B104KB8NNND', 'CL10B104KB8NNNE', 'CL10B104KB8NNNL', 'CL10B104KB8NNNO',
      'CL10B104KA8NNND', 'CL31B106KLHNNNF', 'CL05B104KA5NNND', 'CL21B105KBFNNNF', 'CL21B105KBFNNNG', 'CL21B105KBFNNNW']) {
      expect(confirmed.has(pn), `${pn} 不在本轮五条输入内`).toBe(false)
    }
  })

  it('grammar 与 membership 分层：语法可读不等于已确认', () => {
    for (const pn of ['CL03B104KQ3NNNC', 'CL10C103JB8NNNC', 'CL10B104KB8NNND']) {
      expect(parsePartNumber(pn), `${pn} 语法可读`).not.toBeNull()
      expect(adapter.confirmedPartNumbers, `${pn} 未被原厂页逐字列出`).not.toContain(pn)
    }
    // 未确认 PN 不得反向推断已确认
    expect(adapter.confirmedPartNumbers).toEqual([...CLOSED_TARGETS.map((t) => t.pn)].sort())
  })
})

describe('Samsung CL — 五条独立 source oracle（测试自己重读原厂字节）', () => {
  for (const target of CLOSED_TARGETS) {
    describe(target.pn, () => {
      it('该完整 PN 在本页 ul.partlist 内逐字列出', () => {
        expect(partListOf(target.file)).toContain(target.pn)
      })

      it('五个字段的 rawValue 与页面 th[scope=row] 逐字一致', () => {
        const evidence = DIRECT_EVIDENCE.find((item) => item.partNumber === target.pn)
        expect(evidence, `${target.pn} 缺少直接证据`).toBeDefined()
        const byField = new Map(evidence?.fields.map((f) => [f.field, f]))
        expect(byField.get('size')?.rawValue).toBe(specFieldOf(target.file, 'Size Code'))
        expect(byField.get('capacitance')?.rawValue).toBe(specFieldOf(target.file, 'Capacitance'))
        expect(byField.get('tolerance')?.rawValue).toBe(specFieldOf(target.file, 'Tolerance'))
        expect(byField.get('voltage')?.rawValue).toBe(specFieldOf(target.file, 'Rated Voltage'))
        expect(byField.get('dielectric')?.rawValue).toBe(specFieldOf(target.file, 'Temperature Characteristic'))
      })

      it('归一化只改展示格式（依据来源，不参照 catalog 目标值）', () => {
        const evidence = DIRECT_EVIDENCE.find((item) => item.partNumber === target.pn)
        const byField = new Map(evidence?.fields.map((f) => [f.field, f]))
        expect(byField.get('size')?.normalizedValue).toBe(target.size)
        expect(byField.get('size')?.unit).toBeNull()
        expect(byField.get('capacitance')?.normalizedValue).toBe(target.cap.replace(target.capUnit, ''))
        expect(byField.get('capacitance')?.unit).toBe(target.capUnit)
        expect(byField.get('voltage')?.normalizedValue).toBe(target.voltage.replace('V', ''))
        expect(byField.get('voltage')?.unit).toBe('V')
        expect(byField.get('dielectric')?.normalizedValue).toBe('X7R')
        expect(byField.get('tolerance')?.normalizedValue).toBe('±10%')
      })

      it('parser 逐字段等于来源值（不取自 catalog）', () => {
        const parsed = parsePartNumber(target.pn)
        expect(parsed).not.toBeNull()
        expect(parsed?.manufacturer).toBe('Samsung (三星)')
        expect(parsed?.category).toBe('mlcc')
        expect(parsed?.series).toBe('CL 通用MLCC')
        expect(paramValue(parsed, '封装')).toBe(target.size)
        expect(paramValue(parsed, '容值')).toBe(target.cap)
        expect(paramValue(parsed, '耐压')).toBe(target.voltage)
        expect(paramValue(parsed, '介质')).toBe('X7R')
        expect(paramValue(parsed, '精度')).toBe('±10%')
      })

      it('catalog 五字段与来源归一值一致（exact 语义）', () => {
        const entry = findEntry(target.pn)
        expect(entry, `${target.pn} 应在库内`).not.toBeNull()
        expect(entry?.specs).toEqual({
          capacitance: target.cap,
          voltage: target.voltage,
          size: target.size,
          dielectric: 'X7R',
          tolerance: '±10%'
        })
      })

      it('adapter 正例 expected 与来源值一致（不从 parser/catalog 回填）', () => {
        const testCase = adapter.positiveCases.find((c) => c.partNumber === target.pn)
        expect(testCase, `${target.pn} 缺少 adapter 正例`).toBeDefined()
        expect(testCase?.expected.params).toEqual({
          封装: target.size,
          容值: target.cap,
          耐压: target.voltage,
          介质: 'X7R',
          精度: '±10%'
        })
        expect(testCase?.evidence.manifest).toBe('samsung-cl.source-manifest.v1.json')
      })
    })
  }
})

describe('Samsung CL — fail-closed', () => {
  it('来源 hash 漂移：该来源的 SKU 不获得确认', () => {
    const drifted = JSON.parse(manifestText) as SeriesImportManifest
    const target = drifted.sources.find((s) => s.sourceId === 'samsung-cl-cl21b105kbfnnn')
    if (!target) throw new Error('fixture missing source')
    target.sha256 = 'A'.repeat(64)

    const result = prepareSeriesImport(drifted, frontendRoot)
    expect(result.report.importResult.confirmedPartNumbers).not.toContain('CL21B105KBFNNNE')
    const blocked = result.report.normalizedSourceMetadata.sources.find((s) => s.sourceId === 'samsung-cl-cl21b105kbfnnn')
    expect(blocked?.status).toBe('BLOCKED')
    expect(result.report.status).toBe('PARTIAL')
  })

  it('错误来源页：把 PN 指向另一份快照时，独立 oracle 判定其包装清单不含该串', () => {
    // 该 case 由「来源独立」保证：oracle 直接读声明的 source 文件，不看 manifest 的 rawValue。
    // 若有人把 CL31B106KLHNNNE 指到 0805 的页面，下面的断言即失败。
    const wrongPage = 'CL21B105KBFNNN.do.html'
    expect(partListOf(wrongPage), '0805 页不得列出 1206 的 PN').not.toContain('CL31B106KLHNNNE')
    expect(partListOf('CL31B106KLHNNN.do.html')).toContain('CL31B106KLHNNNE')
    // 五条 oracle 的声明来源与真实来源一一对应
    for (const target of CLOSED_TARGETS) {
      const evidence = DIRECT_EVIDENCE.find((item) => item.partNumber === target.pn)
      const sources = new Set(evidence?.fields.map((f) => f.sourceRef.sourceId))
      expect(sources.size, `${target.pn} 字段应来自同一来源`).toBe(1)
      expect(partListOf(target.file)).toContain(target.pn)
    }
  })

  it('字段冲突：同一 PN 的电压出现两个不一致事实时整条排除', () => {
    const conflicting = JSON.parse(manifestText) as SeriesImportManifest
    const evidence = conflicting.skuEvidence.find(
      (item): item is DirectSkuEvidence => item.kind !== 'NAMING_EXAMPLE' && item.partNumber === 'CL10B104KB8NNNC'
    )
    if (!evidence) throw new Error('fixture missing CL10B104KB8NNNC')
    // 复制该条证据并改成冲突电压（50V vs 25V，归一值与单位成对比较）
    const clone = JSON.parse(JSON.stringify(evidence)) as DirectSkuEvidence
    clone.evidenceId = `${evidence.evidenceId}-conflict`
    const voltage = clone.fields.find((f) => f.field === 'voltage')
    if (!voltage) throw new Error('fixture missing voltage')
    voltage.normalizedValue = '25'
    conflicting.skuEvidence = [...conflicting.skuEvidence, clone]

    const result = prepareSeriesImport(conflicting, frontendRoot)
    expect(result.report.importResult.confirmedPartNumbers).not.toContain('CL10B104KB8NNNC')
    expect(result.report.confirmedSkuEvidence.conflicts.map((c) => c.normalizedPartNumber)).toContain('CL10B104KB8NNNC')
    expect(result.report.confirmedSkuEvidence.conflicts[0]?.fields).toContain('voltage')
  })

  it('规则推导 SKU：由码表拼出的组合不获得确认，也不进入 adapter', () => {
    const derived = 'CL21B106KBFNNNE' // 0805 + X7R + 10uF + X7R + 50V：码表可拼，但无来源列出
    expect(parsePartNumber(derived), '该组合语法可读').not.toBeNull()
    expect(adapter.confirmedPartNumbers).not.toContain(derived)
    expect(prepared.report.importResult.confirmedPartNumbers).not.toContain(derived)
    expect(DIRECT_EVIDENCE.some((item) => item.partNumber === derived)).toBe(false)
  })

  it('错误页与占位符：error500 快照不构成产品证据，`#` 不是完整 PN', () => {
    // 两份 error500 原件保留采集失败身份，不作为 READY 产品证据
    const errorPages = ['CL03B104KQ3NNN.do.error500.html', 'CL10C103JB8NNN.do.error500.html']
    for (const file of errorPages) {
      const text = rawPage(file)
      expect(text, file).toContain('Server Error')
      expect(/<ul class="partlist">/.test(text), `${file} 不应有包装清单`).toBe(false)
    }
    // 来源清单元数据里也不存在指向 error500 的 sourceRef
    const sourceIds = new Set(loadManifest().sources.map((s) => s.sourceId))
    for (const evidence of DIRECT_EVIDENCE) {
      for (const field of evidence.fields) expect(sourceIds.has(field.sourceRef.sourceId)).toBe(true)
      expect(sourceIds.has(evidence.partNumberRef.sourceId)).toBe(true)
    }
    // `#` 是包装变量占位符，不是具体后缀
    expect(parsePartNumber('CL10B104KB8NNN#')).toBeNull()
    expect(prepared.report.importResult.confirmedPartNumbers).not.toContain('CL10B104KB8NNN#')
  })

  it('一般包装码 / 仅 stem / 未列后缀都不确认', () => {
    const confirmed = new Set(prepared.report.importResult.confirmedPartNumbers)
    for (const notConfirmed of ['CL10B104KB8NNN', 'CL10B104KB8NNNC-1', 'CL10B104HA8NNNC']) {
      expect(confirmed.has(notConfirmed), notConfirmed).toBe(false)
    }
    // 未列后缀：0805 页只列 E/F/G/W，同页未列的后缀不确认
    const page = partListOf('CL21B105KBFNNN.do.html')
    expect(page).toEqual(['CL21B105KBFNNNE', 'CL21B105KBFNNNF', 'CL21B105KBFNNNG', 'CL21B105KBFNNNW'])
    expect(confirmed.has('CL21B105KBFNNNC')).toBe(false)
  })

  it('adapter 反例：缺段 / 多段 / 未知码 / 类别隔离 / 非官方兼容码', () => {
    const kinds = adapter.negativeCases.map((item) => item.kind)
    expect(kinds).toEqual(
      expect.arrayContaining(['MISSING_SEGMENT', 'EXTRA_SEGMENT', 'UNKNOWN_CODE', 'CATEGORY_ISOLATION', 'NON_OFFICIAL_COMPAT'])
    )
    for (const testCase of adapter.negativeCases.filter((item) => item.kind !== 'NON_OFFICIAL_COMPAT')) {
      const parsed = parsePartNumber(testCase.partNumber)
      const recognized = parsed && parsed.category === adapter.category && parsed.series.startsWith(adapter.series)
      expect(recognized, `${testCase.partNumber}: ${testCase.reason}`).toBeFalsy()
    }
    // 非官方兼容码：运行时仍可解析，但回退原码、不作为确认输入
    const compat = adapter.negativeCases.find((item) => item.kind === 'NON_OFFICIAL_COMPAT')
    expect(paramValue(parsePartNumber(compat?.partNumber ?? ''), '耐压')).toBe('Z')
    expect(adapter.confirmedPartNumbers).not.toContain(compat?.partNumber)
  })
})

describe('Samsung CL — SI-3 提案与确定性', () => {
  const proposal = buildCatalogProposal([
    { adapter, report: prepared.report, existingEntries: partDatabase }
  ])

  it('applied=false、ADD=0 / UNCHANGED=5 / CONFLICT=0 / DEFERRED=0', () => {
    expect(proposal.applied).toBe(false)
    expect(proposal.counts).toEqual({ ADD: 0, UNCHANGED: 5, CONFLICT: 0, DEFERRED: 0 })
    expect(proposal.entries.map((entry) => entry.disposition)).toEqual(Array(5).fill('UNCHANGED'))
  })

  it('五条 UNCHANGED 逐字段一致，无覆盖、无 fieldDiffs', () => {
    for (const target of CLOSED_TARGETS) {
      const entry = proposal.entries.find((item) => item.normalizedPartNumber === target.pn)
      expect(entry?.disposition, target.pn).toBe('UNCHANGED')
      expect(entry?.fieldDiffs, target.pn).toEqual([])
      expect(entry?.existingSpecs, target.pn).toEqual(entry?.proposedSpecs)
    }
  })

  it('catalog 未被写：仍为 101 条、Samsung CL 仍为 13 条', () => {
    expect(partDatabase).toHaveLength(101)
    expect(partDatabase.filter((entry) => entry.series === 'CL' && entry.manufacturer === 'Samsung (三星)')).toHaveLength(13)
  })

  it('重复输入确定：同输入双跑与换序均字节一致', () => {
    const again = buildCatalogProposal([{ adapter, report: prepared.report, existingEntries: partDatabase }])
    expect(JSON.stringify(again)).toBe(JSON.stringify(proposal))
    // 输入内部条目换序不影响输出
    const reversedReport = { ...prepared.report, confirmedSkuEvidence: { ...prepared.report.confirmedSkuEvidence, records: [...prepared.report.confirmedSkuEvidence.records].reverse() } }
    const reversed = buildCatalogProposal([{ adapter, report: reversedReport, existingEntries: partDatabase }])
    expect(JSON.stringify(reversed)).toBe(JSON.stringify(proposal))
  })

  it('CLI 双跑：import-report / normalized-manifest / catalog-proposal 均逐字节一致', () => {
    const manifest = resolveReplayPath(manifestDirectory + '/samsung-cl.source-manifest.v1.json', process.env, frontendRoot)
    const firstDirectory = temporaryDirectory()
    const secondDirectory = temporaryDirectory()
    const args = [cliPath, 'prepare', '--manifest', manifest, '--catalog', historicalCatalogPath()]
    execFileSync(process.execPath, [...args, '--out', firstDirectory], { cwd: frontendRoot, encoding: 'utf8' })
    execFileSync(process.execPath, [...args, '--out', secondDirectory], { cwd: frontendRoot, encoding: 'utf8' })
    for (const file of ['import-report.json', 'normalized-manifest.json', 'catalog-proposal.json']) {
      expect(readFileSync(path.join(firstDirectory, file), 'utf8'), file).toBe(
        readFileSync(path.join(secondDirectory, file), 'utf8')
      )
    }
    const parsed = JSON.parse(readFileSync(path.join(firstDirectory, 'catalog-proposal.json'), 'utf8')) as {
      applied: boolean
      counts: Record<string, number>
    }
    expect(parsed.applied).toBe(false)
    expect(parsed.counts).toEqual({ ADD: 0, UNCHANGED: 5, CONFLICT: 0, DEFERRED: 0 })
  })
})

describe('Samsung CL — V2 完整事实池与可信资格', () => {
  it('exact：五条均可命中，但 bundled reference 不取得签名确认资格', () => {
    for (const target of CLOSED_TARGETS) {
      const out = evaluateExact(target.pn)
      expect(out.requestErrors, target.pn).toEqual([])
      const hit = out.decisions.find((item) => item.fact.entry.partNumber === target.pn)
      expect(hit?.compatible, target.pn).toBe(true)
      expect(hit?.fact.source, target.pn).toBe('bundled-unverified')
      expect(hit?.eligibleForVerifiedSelection, target.pn).toBe(false)
    }
  })

  it('free-text：参数文本命中', () => {
    const out = evaluateMaterialLibraryText('100nF 0603 50V X7R', 'mlcc')
    expect(out.requestErrors).toEqual([])
    expect(out.decisions.some((item) => item.fact.entry.partNumber === 'CL10B104KB8NNNC')).toBe(true)
  })

  it('规格匹配：evaluateSpec 命中 0805 / 1μF / 50V', () => {
    const out = evaluateMaterialLibrarySpec('mlcc', {
      capacitance: 1e-6,
      voltage: 50,
      package_: '0805',
      dielectric: 'X7R',
      tolerance: '±10%',
      raw: '1μF 0805 50V X7R'
    })
    expect(out.decisions.some((item) => item.fact.entry.partNumber === 'CL21B105KBFNNNE')).toBe(true)
  })

  it('耐压不足：reference 且不推荐（25V 条目 vs 50V 请求）', () => {
    const out = evaluateMaterialLibrarySpec(
      'mlcc',
      { capacitance: 1e-7, voltage: 50, package_: '0603', dielectric: 'X7R', tolerance: '±10%', raw: '100nF 0603 50V X7R' },
    )
    const hit = out.decisions.find((item) => item.fact.entry.partNumber === 'CL10B104KA8NNNC')
    expect(hit, '应作为参考出现').toBeDefined()
    expect(hit?.compatible).toBe(false)
    expect(hit?.comparison.capabilityReasons.some((reason) => reason.field === 'voltage')).toBe(true)
    expect(hit?.fact.source).toBe('bundled-unverified')
    expect(hit?.eligibleForVerifiedSelection).toBe(false)
  })

  it('介质硬冲突 filtered，相符则命中', () => {
    const mismatch = evaluateMaterialLibraryText('100nF 0603 50V C0G', 'mlcc')
    expect(mismatch.decisions.some((item) => item.fact.entry.partNumber === 'CL10B104KB8NNNC')).toBe(false)
    const match = evaluateMaterialLibraryText('100nF 0603 50V X7R', 'mlcc')
    expect(match.decisions.some((item) => item.fact.entry.partNumber === 'CL10B104KB8NNNC')).toBe(true)
  })

  it('尺寸硬冲突 filtered（1206 条目对 0402 请求）', () => {
    const out = evaluateMaterialLibraryText('10μF 0402 35V X7R', 'mlcc')
    expect(out.decisions.some((item) => item.fact.entry.partNumber === 'CL31B106KLHNNNE')).toBe(false)
  })

  it('FULL_BOM_ROW 与 STRUCTURED_BOM_FIELDS 命中已入库条目', () => {
    const fullRow = evaluateMaterialLibraryBom(
      { context: 'FULL_BOM_ROW', category: 'mlcc', text: 'CL10B104KB8NNNC,100nF,0603,50V,X7R' }
    )
    expect(fullRow.decisions.some((item) => item.fact.entry.partNumber === 'CL10B104KB8NNNC')).toBe(true)

    const structured = evaluateMaterialLibraryBom(
      { context: 'STRUCTURED_BOM_FIELDS', category: 'mlcc', fields: [
        { name: '厂商料号', value: 'CL31B106KLHNNNE' },
        { name: 'capacitance', value: '10μF' }
      ] },
    )
    expect(structured.sourcePns).toContain('CL31B106KLHNNNE')
    const sourceHit = structured.decisions.find((item) => item.fact.entry.partNumber === 'CL31B106KLHNNNE')
    expect(sourceHit?.fact.source).toBe('bundled-unverified')
    expect(sourceHit?.eligibleForVerifiedSelection).toBe(false)
  })

  it('parser-only：可解析但未入库的 PN 不产生候选', () => {
    // 注意：8 条 SOURCE_PENDING 仍留在 curated catalog 内（缺来源不触发删除），
    // 因此「parser-only 不推荐」只能用**未入库**的可解析 PN 断言。
    for (const pn of ['CL10B104KB8NNND', 'CL31B106KLHNNNF']) {
      expect(parsePartNumber(pn), `${pn} 语法可读`).not.toBeNull()
      expect(findEntry(pn), `${pn} 不在库内`).toBeNull()
      const out = evaluateExact(pn)
      expect(out.decisions.some((item) => item.fact.entry.partNumber === pn), pn).toBe(false)
    }
    // SOURCE_PENDING 的库内条目保持原有归属，未因缺来源被移除
    expect(findEntry('CL03B104KQ3NNNC')).not.toBeNull()
  })

  it('八条 SOURCE_PENDING 不改变存量推荐：13 条 CL 仍全部可 exact 命中', () => {
    const clEntries = partDatabase.filter((entry) => entry.series === 'CL' && entry.manufacturer === 'Samsung (三星)')
    expect(clEntries).toHaveLength(13)
    for (const entry of clEntries) {
      const out = evaluateExact(entry.partNumber)
      expect(out.decisions.some((item) => item.fact.entry.partNumber === entry.partNumber), entry.partNumber).toBe(true)
    }
  })
})
