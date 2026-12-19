/**
 * PN 测试组与用例集。
 *
 * 每个代表 PN 建立一个稳定 group：
 *   `groupId` + fixed `expectedPn` + confirmed `expectedSpec` + generation config + cases
 *
 * cases 三类（用户约定）：
 *   1. 原始真实描述（永久保留，provenance 指向源记录 caseId）；
 *   2. applicable 模板生成的描述（模板变化只影响这一类）；
 *   3. PN 专属边界/异常案例（写法等价、显式系列、非法前置数字等）。
 *
 * 合并规则：相同输入 + 相同上下文（期望 PN 与生成配置一致）可合并执行，但保留**全部** provenance；
 * 不同表达形式即使规格相同也不去重。
 */
import type {
  AuditRecord,
  ExpectedSpec,
  GenConfig,
  PnBreakdown,
  PnCase,
  PnGroup,
  RepresentativeSelection
} from './types'
import { CONFIRMED_TEST_EXPECTATIONS } from './data-audit'
import { applicableTemplates, notApplicableTemplates, templateRenderContext } from './desc-templates'
import { formatOhmWithUnit } from './pn-oracle'

/** 用于合并比对的输入归一化（仅影响合并判定，不改变用例输入原文） */
function mergeKeyOf(input: string): string {
  return input.replace(/["'“”]/g, '').replace(/\s+/g, '').toLowerCase()
}

/** 待合并的用例候选 */
interface CaseCandidate {
  kind: PnCase['kind']
  templateIds: string[]
  sources: string[]
  input: string
  expectation: PnCase['expectation']
  expectedPn: string | null
  expectedParsedPackage: string
  expectedSpec: ExpectedSpec | null
  note: string
}

/** 合并候选用例（相同输入 + 相同期望 → 合并 provenance，保留全部来源） */
function mergeCases(candidates: CaseCandidate[], genConfig: GenConfig): PnCase[] {
  const merged = new Map<string, CaseCandidate>()
  const kindRank: Record<PnCase['kind'], number> = { original: 0, template: 1, boundary: 2 }

  for (const candidate of candidates) {
    const key = `${candidate.expectation}|${mergeKeyOf(candidate.input)}|${candidate.expectedPn ?? ''}|${candidate.expectedParsedPackage}`
    const existing = merged.get(key)
    if (!existing) {
      merged.set(key, {
        ...candidate,
        templateIds: [...candidate.templateIds],
        sources: [...candidate.sources]
      })
      continue
    }
    existing.sources = [...new Set([...existing.sources, ...candidate.sources])].sort()
    existing.templateIds = [...new Set([...existing.templateIds, ...candidate.templateIds])].sort()
    existing.note = `${existing.note} ｜ 合并：${candidate.note}`
    if (kindRank[candidate.kind] < kindRank[existing.kind]) existing.kind = candidate.kind
  }

  return [...merged.values()]
    .sort((a, b) => a.input.localeCompare(b.input))
    .map((candidate, index) => ({
      caseId: `${candidate.sources[0] ?? 'case'}#${index + 1}`,
      kind: candidate.kind,
      templateIds: candidate.templateIds,
      source: candidate.sources.join(' + '),
      input: candidate.input,
      expectation: candidate.expectation,
      expectedPn: candidate.expectedPn,
      expectedParsedPackage: candidate.expectedParsedPackage,
      expectedSpec: candidate.expectedSpec,
      genConfig,
      note: candidate.note
    }))
}

/** PN 专属边界/异常输入 */
function boundaryCandidates(bd: PnBreakdown): CaseCandidate[] {
  const candidates: CaseCandidate[] = []
  const spec: ExpectedSpec = {
    package_: bd.size,
    resistance: bd.resistance,
    tolerance: bd.tolText
  }

  const add = (
    suffix: string,
    input: string,
    options: { parsedPackage?: string; note: string } = { note: '' }
  ): void => {
    const parsedPackage = options.parsedPackage ?? bd.size
    candidates.push({
      kind: 'boundary',
      templateIds: [],
      sources: [`pn-boundary:${suffix}`],
      input,
      expectation: 'EXACT_PN',
      expectedPn: bd.pn,
      // expectedParsedPackage：解析侧期望封装（可为 ''，表示非法前置数字不得入选）；
      // expectedSpec.package_ 始终为权威封装（生成阶段由显式 test config 提供）
      expectedParsedPackage: parsedPackage,
      expectedSpec: spec,
      note: options.note
    })
  }

  if (bd.resistance === 0) {
    add('ZERO-R', `${bd.size} 0R ${bd.tolText}`, { note: '显式 0Ω 跳线写法 0R' })
    add('ZERO-OHM', `${bd.size} 0Ω ${bd.tolText}`, { note: '显式 0Ω 跳线写法 0Ω' })
  } else {
    add('CODE', `${bd.size} ${bd.valueCode} ${bd.tolText}`, { note: '阻值码写法与单位写法等价' })
    add('UNIT', `${bd.size} ${formatOhmWithUnit(bd.resistance)} ${bd.tolText}`, {
      note: '带单位写法与阻值码写法等价'
    })
  }

  if (bd.series === 'AG') {
    add('SERIES-EXPLICIT-AG', `${bd.size} ${formatOhmWithUnit(bd.resistance)} ${bd.tolText}`, {
      note: '显式 AG 系列必须输出 AG 前缀（系列为 hard structural constraint）'
    })
  }

  add('PREFIX-NUMBER', `1000 ${bd.valueCode} ${bd.tolText}`, {
    parsedPackage: '',
    note: '非法前置 4 位数字不得被当作封装；封装由显式 test config 提供'
  })

  return candidates
}

/**
 * 构建 PN 测试组。
 *
 * @param selection 代表 PN 选取结果
 * @param verifiedRecords 已核实记录（用于 original case 与 provenance）
 */
export function buildPnGroups(
  selection: RepresentativeSelection,
  verifiedRecords: AuditRecord[]
): PnGroup[] {
  const recordsByExpectedPn = new Map<string, AuditRecord[]>()
  for (const record of verifiedRecords) {
    if (record.expectedPn === null) continue
    const list = recordsByExpectedPn.get(record.expectedPn) ?? []
    list.push(record)
    recordsByExpectedPn.set(record.expectedPn, list)
  }

  return selection.selected.map((selected) => {
    const bd = selected.breakdown
    const spec: ExpectedSpec = {
      package_: bd.size,
      resistance: bd.resistance,
      tolerance: bd.tolText
    }
    const genConfig: GenConfig = {
      series: bd.series,
      package_: bd.size,
      power: 0,
      unitless: false
    }

    const applicable = applicableTemplates(bd)
    const skipped = notApplicableTemplates(bd)
    const context = templateRenderContext(bd)
    const evidence = (recordsByExpectedPn.get(selected.pn) ?? []).slice().sort((a, b) =>
      a.caseId.localeCompare(b.caseId)
    )

    const candidates: CaseCandidate[] = []

    for (const record of evidence) {
      candidates.push({
        kind: 'original',
        templateIds: [],
        sources: [`original:${record.caseId}`],
        input: record.desc,
        expectation: 'EXACT_PN',
        expectedPn: selected.pn,
        expectedParsedPackage: record.observation.size ?? bd.size,
        expectedSpec: {
          package_: record.observation.size ?? bd.size,
          resistance: record.observation.ohm ?? bd.resistance,
          tolerance: record.observation.tolerance ?? bd.tolText
        },
        note: `原始真实描述（来源 ${record.source}）`
      })
    }

    for (const template of applicable) {
      candidates.push({
        kind: 'template',
        templateIds: [template.templateId],
        sources: [`template:${template.templateId}`],
        input: template.formatter(bd, context),
        expectation: 'EXACT_PN',
        expectedPn: selected.pn,
        expectedParsedPackage: bd.size,
        expectedSpec: spec,
        note: `模板 ${template.templateId} 生成（来源形态 ${template.sourceShapes.join(' | ')}）`
      })
    }

    candidates.push(...boundaryCandidates(bd))

    // 已确认测试期望（权威优先级第 2 级）：作为 PN 专属案例挂接到同期望料号的组
    for (const expectation of CONFIRMED_TEST_EXPECTATIONS) {
      if (expectation.pn !== selected.pn) continue
      candidates.push({
        kind: 'boundary',
        templateIds: [],
        sources: [`confirmed-expectation:${expectation.source}`],
        input: expectation.input,
        expectation: 'EXACT_PN',
        expectedPn: expectation.pn,
        expectedParsedPackage: bd.size,
        expectedSpec: spec,
        note: `已确认测试期望（${expectation.source}）`
      })
    }

    // 异常契约：仅封装不构成有效规格（既有契约，显式断言而非静默跳过）
    candidates.push({
      kind: 'boundary',
      templateIds: [],
      sources: ['pn-boundary:ABNORMAL-NO-VALUE'],
      input: bd.size,
      expectation: 'PARSE_NULL',
      expectedPn: null,
      expectedParsedPackage: '',
      expectedSpec: null,
      note: '既有契约：仅封装不构成有效规格（阻值缺失时不得猜测阻值）'
    })

    const cases = mergeCases(candidates, genConfig).map((item, index) => ({
      ...item,
      caseId: `${selected.pn}#${String(index + 1).padStart(2, '0')}`
    }))

    const caseIds = [...new Set(evidence.map((record) => record.caseId))].sort()
    const sources = [...new Set(evidence.map((record) => record.source))].sort()

    return {
      groupId: `GROUP-${selected.pn}`,
      expectedPn: selected.pn,
      expectedSpec: spec,
      genConfig,
      selectionReason: selected.reason,
      provenance: {
        caseIds,
        sources,
        correction: selected.isCorrection,
        templates: applicable.map((template) => template.templateId).sort()
      },
      cases,
      notApplicableTemplateIds: skipped.map((template) => template.templateId).sort()
    }
  })
}

/** 组内各类用例数量 */
export function countCases(groups: PnGroup[]): { original: number; generated: number; special: number } {
  let original = 0
  let generated = 0
  let special = 0
  for (const group of groups) {
    for (const item of group.cases) {
      if (item.kind === 'original') original += 1
      else if (item.kind === 'template') generated += 1
      else special += 1
    }
  }
  return { original, generated, special }
}
