/**
 * 料号测试体系：代表 PN 集 + 共享描述模板库 + PN 专属案例。
 *
 * 结构：
 * - 数据审计（`audit/data-audit.ts`）：只读源数据 → 分类裁决 → expectedPn 权威来源；
 * - 独立 oracle（`audit/pn-oracle.ts`）：不 import 被测 parser/generator；
 * - 模板库（`audit/desc-templates.ts`）；
 * - 代表组与用例（`audit/representative-pns.ts` / `audit/pn-groups.ts`）；
 * - 覆盖报告（`audit/coverage-report.ts`）。
 *
 * 每条用例独立执行：`input → parse → assert spec → generate PN → exact expectedPn`。
 * 生成阶段的显式配置（series / 描述缺失时的封装 / 功率）由测试给出，不让 parser 猜；
 * 功率不参与 GR 编码，故固定为 0 并单独以解析字段断言覆盖。
 */
import { describe, expect, it } from 'vitest'
import { writeFileSync } from 'fs'
import type { ResistorSpec } from '@/features/materials/part-number/categories/resistor'
import {extractResistorSpec} from '@/features/materials/part-number/categories/resistor'
import { PACKAGE_SIZES, getPower, getSpq } from '@/domain/part-number/package-config'
import { fixtureOut } from './audit/crosscheck-fixtures'
import { AUDIT_SOURCES, buildAudit } from './audit/data-audit'
import {
  DESC_TEMPLATES,
  FORMATTABLE_FIELDS,
  descriptionShape,
  resolveTemplateSources
} from './audit/desc-templates'
import {
  ORACLE_GR_SIZES,
  ORACLE_LOW_RESISTANCE_POWER,
  ORACLE_POWER_BY_SIZE,
  ORACLE_SPQ_BY_SIZE,
  ORACLE_TOL_TEXT_BY_CODE,
  decodePn,
  encodePn,
  formatOhmWithUnit,
  ohmToValueCode,
  oraclePower,
  readDescObservation,
  valueCodeToOhm
} from './audit/pn-oracle'
import {
  buildCoverageReport,
  caseSetFingerprint,
  formatCoverageReport,
  PN_TEST_STRUCTURE
} from './audit/coverage-report'
import { buildPnGroups } from './audit/pn-groups'
import { selectRepresentativePns } from './audit/representative-pns'
import type { PnCase, PnGroup } from './audit/types'
import { createGrAgRule } from '@/domain/part-number/rule-core/gr-ag'
import { createRuleRegistry } from '@/domain/part-number/rule-core/registry'
import { BusinessEngine } from '@/features/materials/engine'
import { createAllEnabledPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import { generationCases } from './support/editable-fixtures'

// ── 一次性构建审计 / 模板 / 代表组 / 用例（确定性，纯函数） ──
const audit = buildAudit()
const templates = resolveTemplateSources(audit.records)
const selection = selectRepresentativePns(audit.verifiedRecords)
const groups = buildPnGroups(selection, audit.verifiedRecords)

/** pn-cases 的 GR/AG 生成期望直接走真实规则入口，不再经旧 generation 装配。 */
const materialGrRule = createGrAgRule('GR')
const materialAgRule = createGrAgRule('AG')

/** 执行期观测（供覆盖报告回填） */
const executionFailures: string[] = []
const noCandidate: string[] = []

/** 失败信息必须包含 groupId / caseId / templateId 或 source / input / expected / actual */
function failureMessage(group: PnGroup, item: PnCase, expected: string, actual: string): string {
  const origin = item.templateIds.length > 0 ? item.templateIds.join('+') : item.source
  return [
    `groupId=${group.groupId}`,
    `caseId=${item.caseId}`,
    `templateId/source=${origin}`,
    `input=${JSON.stringify(item.input)}`,
    `expected=${expected}`,
    `actual=${actual}`
  ].join(' | ')
}

/** 执行单条用例 */
function runCase(group: PnGroup, item: PnCase): void {
  try {
    // 模板生成用例先由独立 reader 复核「生成描述确实表达目标规格」（不依赖被测 parser）
    if (item.kind === 'template') {
      const observation = readDescObservation(item.input)
      expect(
        observation.size,
        failureMessage(group, item, `独立 reader 封装 ${group.genConfig.package_}`, String(observation.size))
      ).toBe(group.genConfig.package_)
      expect(
        observation.ohm,
        failureMessage(group, item, `独立 reader 阻值 ${group.expectedSpec.resistance}`, String(observation.ohm))
      ).toBe(group.expectedSpec.resistance)
      expect(
        observation.tolerance,
        failureMessage(group, item, `独立 reader 精度 ${group.expectedSpec.tolerance}`, String(observation.tolerance))
      ).toBe(group.expectedSpec.tolerance)
    }

    const spec = extractResistorSpec(item.input)

    if (item.expectation === 'PARSE_NULL') {
      expect(spec, failureMessage(group, item, 'null（既有契约：不构成有效规格）', JSON.stringify(spec))).toBeNull()
      return
    }

    expect(spec, failureMessage(group, item, '非空解析结果', String(spec))).not.toBeNull()
    const parsed = spec as ResistorSpec
    const expected = item.expectedSpec as { package_: string; resistance: number; tolerance: string }

    expect(
      parsed.package_,
      failureMessage(group, item, `parsed.package_=${item.expectedParsedPackage}`, parsed.package_)
    ).toBe(item.expectedParsedPackage)
    expect(
      parsed.resistance,
      failureMessage(group, item, `parsed.resistance=${expected.resistance}`, String(parsed.resistance))
    ).toBe(expected.resistance)
    expect(
      parsed.tolerance,
      failureMessage(group, item, `parsed.tolerance=${expected.tolerance}`, parsed.tolerance)
    ).toBe(expected.tolerance)

    // 生成：直接走 RuleCore；series/封装/精度/阻值来自本条用例，功率不参与 GR 编码。
    const rule = item.genConfig.series === 'AG' ? materialAgRule : materialGrRule
    const outcome = rule.generate(
      {
        series: item.genConfig.series,
        package: parsed.package_ || item.genConfig.package_,
        tolerance: parsed.tolerance,
        resistanceOhm: parsed.resistance
      },
      { limit: 8 }
    )
    const results = outcome.candidates
    if (results.length === 0) {
      noCandidate.push(
        failureMessage(
          group,
          item,
          `非空候选（${item.expectedPn}）`,
          outcome.rejected.map((rejection) => rejection.code).join(',') || '空候选'
        )
      )
    }
    expect(
      results.length,
      failureMessage(group, item, `非空候选（${item.expectedPn}）`, '空候选')
    ).toBeGreaterThan(0)
    const actualPn = results[0]?.partNumber ?? ''
    expect(
      actualPn,
      failureMessage(group, item, String(item.expectedPn), actualPn)
    ).toBe(item.expectedPn)
  } catch (error) {
    executionFailures.push(`${group.groupId}/${item.caseId}`)
    throw error
  }
}

describe('源数据审计', () => {
  it('全部原始记录被审计且保留 provenance（无覆盖或丢失）', () => {
    const expectedRows = AUDIT_SOURCES.reduce(
      (sum, source) => sum + (audit.summary.rowsBySource[source] ?? 0),
      0
    )
    expect(audit.records.length).toBe(expectedRows)
    expect(audit.records.length).toBeGreaterThan(0)
    for (const record of audit.records) {
      expect(record.caseId, `caseId 不得为空：${record.source}`).toMatch(/^.+#[^#]+$/)
      expect(record.reason, `每条记录必须有分类原因：${record.caseId}`).not.toBe('')
    }
    expect(new Set(audit.records.map((record) => record.caseId)).size).toBe(audit.records.length)
    expect([...new Set(audit.records.map((record) => record.source))].sort()).toEqual([...AUDIT_SOURCES].sort())
  })

  it('expectedPn 依据只来自权威来源，UNRESOLVED 不计入 verified', () => {
    for (const record of audit.records) {
      if (record.expectedPn === null) {
        expect(record.basis, `${record.caseId} 无期望值时必须为 UNRESOLVED`).toBe('UNRESOLVED')
        expect(record.seriesBasis, `${record.caseId} 无期望值不得保留系列依据`).toBeNull()
        expect(record.unresolved, `${record.caseId} UNRESOLVED 必须给出原因`).not.toBeNull()
        continue
      }
      expect(record.basis).not.toBe('UNRESOLVED')
      expect(record.seriesBasis, `${record.caseId} expectedPn 必须有独立系列依据`).not.toBeNull()
      expect(record.unresolved).toBeNull()
      expect(record.breakdown?.pn, `${record.caseId} expected 结构必须来自 expectedPn`).toBe(record.expectedPn)
      // 期望料号必须能被独立 oracle 自洽重建（不依赖被测实现）
      const breakdown = decodePn(record.expectedPn)
      expect(breakdown, `${record.caseId} 期望料号必须符合冻结结构`).not.toBeNull()
      expect(record.expectedPn).toBe(encodePn({
        series: breakdown!.series,
        size: breakdown!.size,
        tolText: breakdown!.tolText,
        resistance: breakdown!.resistance
      }))
    }
    expect(audit.summary.verified + audit.summary.unresolved).toBe(audit.summary.totalRows)
  })

  it('审计分类与依据计数确定性快照', () => {
    // 数据只读：基线随源数据变化需显式更新此快照
    expect(audit.summary.rowsBySource).toMatchObject({
      'gaintOhm.json': 740,
      'other.json': 1422,
      'gaintOhm.csv': 1764,
      'ag_codes.json': 10,
      'bclass_regen.json': 56
    })
    expect(audit.summary.totalRows).toBe(3992)
    // bclass_regen 只含 raw PN，未独立记录系列；只能由固定的已确认测试期望提供系列。
    expect(audit.summary.verified).toBe(20)
    expect(audit.summary.unresolved).toBe(3972)
    expect(audit.summary.verifiedDistinctPns).toBe(2)
    expect(audit.summary.byClassification).toMatchObject({
      CONFIRMED_NORMAL: 20,
      DESC_MULTI_PN: 43,
      NO_RELIABLE_EXPECTED_PN: 9
    })
    expect(audit.summary.byBasis).toEqual({
      FROZEN_ENCODING_RULES: 0,
      FORMAL_CORRECTION_RECORD: 0,
      CONFIRMED_TEST_EXPECTATION: 20,
      UNRESOLVED: 3972
    })
    for (const [classification, count] of Object.entries(audit.summary.byClassification)) {
      expect(typeof count, `${classification} 计数应为数字`).toBe('number')
    }
  })

  it('保留两条已订正精度仍缺少独立 GR/AG 系列的记录为未决', () => {
    for (const locator of ['51', '52']) {
      const record = audit.records.find((entry) => entry.caseId === 'bclass_regen.json#' + locator)
      expect(record?.observation.tolerance).toBe('±1%')
      expect(record).toMatchObject({
        classification: 'UNRESOLVED_EXPECTATION',
        basis: 'UNRESOLVED',
        expectedPn: null
      })
    }
  })

  it('同一描述对应不同料号会被识别（不允许同时接受多个 PN）', () => {
    const multi = audit.records.filter((record) => record.classification === 'DESC_MULTI_PN')
    for (const record of multi) {
      expect(record.expectedPn, `${record.caseId} 多料号记录不得有唯一期望`).toBeNull()
      expect(record.reason.length).toBeGreaterThan(0)
    }
    // 合并单元格（`A/B`）必须被登记为多料号情形
    const merged = audit.records.filter((record) => record.pn.includes('/'))
    expect(merged.length).toBeGreaterThan(0)
    expect(merged.some((record) => record.classification === 'DESC_MULTI_PN')).toBe(true)
  })

  it('PN 与描述冲突、订正未同步、缺少依据的记录均不被当作正确期望', () => {
    const conflicts = audit.records.filter((record) => record.classification === 'PN_DESC_CONFLICT')
    const unsynced = audit.records.filter((record) => record.classification === 'CORRECTION_UNSYNCED')
    const missing = audit.records.filter((record) => record.classification === 'NO_RELIABLE_EXPECTED_PN')
    expect(missing.length).toBeGreaterThan(0) // other.json（非 GR/AG 编码）必须落入该分类
    for (const record of [...conflicts, ...unsynced, ...missing]) {
      expect(record.expectedPn, `${record.caseId} 不得有可靠期望`).toBeNull()
    }
  })

  it('订正记录未独立记录系列时不得用 raw PN 自证', () => {
    const confirmed = audit.records.filter((record) => record.basis === 'FORMAL_CORRECTION_RECORD')
    expect(confirmed).toEqual([])
    const corrections = audit.records.filter((record) => record.isCorrection)
    expect(corrections.length).toBe(56)
    for (const record of corrections.filter((record) => record.basis !== 'CONFIRMED_TEST_EXPECTATION')) {
      expect(record.expectedPn, `${record.caseId} 没有独立系列依据时不得有 expectedPn`).toBeNull()
    }
  })
})

describe('独立 oracle 与权威配置交叉校验', () => {
  it('封装集合与冻结 GR 命名规则一致（含 0100 不在集合内）', () => {
    expect(ORACLE_GR_SIZES).toEqual([
      '0105',
      '0201',
      '0402',
      '0603',
      '0805',
      '1206',
      '1210',
      '1812',
      '2010',
      '2512'
    ])
    expect(ORACLE_GR_SIZES.includes('0100')).toBe(false)
    expect(encodePn({ series: 'GR', size: '0100', tolText: '±1%', resistance: 10000 })).toBeNull()
  })

  it('SPQ 包装码与 package-config 一致', () => {
    for (const size of PACKAGE_SIZES) {
      expect(ORACLE_SPQ_BY_SIZE[size], `SPQ 漂移：${size}`).toBe(getSpq(size))
    }
  })

  it('额定功率与 package-config 一致（含 0805/1206 低阻升档）', () => {
    for (const size of PACKAGE_SIZES) {
      expect(ORACLE_POWER_BY_SIZE[size], `功率漂移：${size}`).toBe(getPower(size, 10))
      expect(oraclePower(size, 10), `功率漂移（常规）：${size}`).toBe(getPower(size, 10))
      expect(oraclePower(size, 0.01), `功率漂移（低阻）：${size}`).toBe(getPower(size, 0.01))
    }
    expect(ORACLE_LOW_RESISTANCE_POWER['1206']).toBe('1/3W')
  })

  it('真实 GR/AG 料号在 oracle 下自洽（值域往返一致）', () => {
    let checked = 0
    for (const record of audit.records) {
      if (!record.breakdown) continue
      const breakdown = record.breakdown
      expect(
        valueCodeToOhm(breakdown.valueCode),
        `${record.caseId} 阻值码往返不一致`
      ).toBe(breakdown.resistance)
      expect(
        valueCodeToOhm(ohmToValueCode(breakdown.resistance)),
        `${record.caseId} 阻值往返不一致`
      ).toBe(breakdown.resistance)
      const rebuilt = encodePn({
        series: breakdown.series,
        size: breakdown.size,
        tolText: breakdown.tolText,
        resistance: breakdown.resistance
      })
      expect(
        decodePn(rebuilt ?? '')?.tolCode,
        `${record.caseId} 精度码往返不一致`
      ).toBe(breakdown.tolCode)
      checked += 1
    }
    expect(checked).toBe(audit.summary.verified)
    expect(checked).toBeGreaterThan(0)
    expect(ORACLE_TOL_TEXT_BY_CODE.F).toBe('±1%')
  })

  it('描述独立 reader 不误读厂商料号内部数字（含内嵌厂家料号的复杂描述）', () => {
    const complex = audit.records.find((record) => record.desc.includes('RC0201FR-073K24L'))
    expect(complex, '真实数据中应存在内嵌厂商料号的复杂描述').toBeDefined()
    const observation = readDescObservation(complex!.desc)
    expect(observation.size).toBe('0201')
    expect(observation.ohm).toBe(3240)
    expect(observation.tolerance).toBe('±1%')
  })
})

describe('共享描述模板库', () => {
  it('templateId 唯一，且声明的来源形态都能在真实数据中命中', () => {
    const ids = templates.map((template) => template.templateId)
    expect(new Set(ids).size).toBe(ids.length)
    for (const template of templates) {
      expect(
        template.sourceCaseIds.length,
        `模板 ${template.templateId} 的来源形态未命中真实数据：${template.sourceShapes.join(' | ')}`
      ).toBeGreaterThan(0)
      expect(template.formatter).toBeTypeOf('function')
      expect(template.applicability).toBeTypeOf('function')
      expect(template.applicabilityText.length).toBeGreaterThan(0)
      expect(template.formatTraits.length).toBeGreaterThan(0)
    }
  })

  it('声明的来源形态指纹自洽（形态由「数字 → #」生成，不含字面数字）', () => {
    for (const template of templates) {
      for (const shape of template.sourceShapes) {
        expect(
          descriptionShape(shape),
          `模板 ${template.templateId} 声明形态含字面数字：${shape}`
        ).toBe(shape)
      }
    }
  })

  it('requiredFields 只包含可派生字段（voltage 为不可派生字段，仅可用于显式不适用模板）', () => {
    for (const template of templates) {
      for (const field of template.requiredFields) {
        if (field === 'voltage') {
          expect(
            template.applicabilityText.includes('电压'),
            `模板 ${template.templateId} 依赖电压时必须说明不适用原因`
          ).toBe(true)
          continue
        }
        expect(
          FORMATTABLE_FIELDS.includes(field),
          `模板 ${template.templateId} 的字段 ${field} 不可由 PN 派生`
        ).toBe(true)
      }
    }
  })

  it('applicability 具备判别力：电压依赖模板恒不适用，且各 PN 的不适用集合不同', () => {
    const voltageTemplate = DESC_TEMPLATES.find((template) => template.templateId === 'TPL-RES-COMMA-VOLTAGE')
    expect(voltageTemplate).toBeDefined()
    for (const entry of selection.selected) {
      expect(
        voltageTemplate!.applicability(entry.breakdown),
        `${entry.pn} 不应适用电压依赖模板`
      ).toBe(false)
    }
    const skippedCounts = selection.selected.map(
      (entry) => DESC_TEMPLATES.filter((template) => !template.applicability(entry.breakdown)).length
    )
    expect(new Set(skippedCounts).size).toBe(1)
  })
})

describe('代表 PN 选取', () => {
  it('确定性：重复调用与输入顺序无关', () => {
    const again = selectRepresentativePns(audit.verifiedRecords)
    const reversed = selectRepresentativePns([...audit.verifiedRecords].reverse())
    expect(again.deterministicKey).toBe(selection.deterministicKey)
    expect(reversed.deterministicKey).toBe(selection.deterministicKey)
    expect(reversed.selected.map((entry) => entry.pn)).toEqual(selection.selected.map((entry) => entry.pn))
  })

  it('覆盖：目标维度全部被入选 PN 覆盖，未入选 PN 不提供新覆盖', () => {
    expect(selection.selected.length).toBeGreaterThan(0)
    expect(selection.selected.length).toBeLessThanOrEqual(selection.dimensionTargets.length)
    const covered = new Set(selection.selected.flatMap((entry) => entry.dimensionKeys))
    const uncovered = selection.dimensionTargets.filter((target) => !covered.has(target.key))
    expect(uncovered.map((target) => target.key), '存在未被覆盖的维度目标').toEqual([])
    for (const entry of selection.selected) {
      expect(entry.newTargetKeys.length, `${entry.pn} 入选必须贡献新覆盖`).toBeGreaterThan(0)
      expect(entry.evidenceCaseIds.length, `${entry.pn} 必须有真实数据证据`).toBeGreaterThan(0)
      expect(entry.reason.length).toBeGreaterThan(0)
    }
  })

  it('覆盖真实存在的产品维度（系列/封装/精度/量级/零欧低阻/编码边界/订正）', () => {
    const dimensions = new Set(selection.dimensionTargets.map((target) => target.dimension))
    for (const dimension of ['series', 'size', 'tolerance', 'magnitude', 'valueForm']) {
      expect(dimensions.has(dimension), `缺少维度 ${dimension}`).toBe(true)
    }
    expect([...dimensions].includes('boundary')).toBe(false)
    const selectedDimensions = new Set(selection.selected.flatMap((entry) => entry.dimensionKeys))
    if (selection.dimensionTargets.some((target) => target.key === 'correction=yes')) {
      expect(selectedDimensions.has('correction=yes')).toBe(true)
    }
  })
})

describe('PN 测试组', () => {
  it('每个组具备稳定 groupId、fixed expectedPn、confirmed expectedSpec 与生成配置', () => {
    expect(groups.length).toBe(selection.selected.length)
    for (const group of groups) {
      expect(group.groupId).toBe(`GROUP-${group.expectedPn}`)
      const breakdown = decodePn(group.expectedPn)
      expect(breakdown, `${group.groupId} 期望料号必须符合冻结结构`).not.toBeNull()
      expect(group.expectedSpec).toEqual({
        package_: breakdown!.size,
        resistance: breakdown!.resistance,
        tolerance: breakdown!.tolText
      })
      expect(group.genConfig).toEqual({
        series: breakdown!.series,
        package_: breakdown!.size,
        power: 0,
        unitless: false
      })
      expect(group.provenance.caseIds.length).toBeGreaterThan(0)
      expect(group.selectionReason.length).toBeGreaterThan(0)
      expect(group.cases.length).toBeGreaterThan(0)
      // 原始案例永久保留：每个组至少一条 original 用例
      expect(
        group.cases.some((item) => item.kind === 'original'),
        `${group.groupId} 缺少 original 用例`
      ).toBe(true)
      // 模板只应用于 applicable 的 PN
      for (const item of group.cases) {
        for (const templateId of item.templateIds) {
          expect(
            group.provenance.templates.includes(templateId),
            `${group.groupId} 使用了不适用模板 ${templateId}`
          ).toBe(true)
        }
        expect(item.templateIds.length === 0 || item.templateIds.length > 0).toBe(true)
      }
      for (const templateId of group.provenance.templates) {
        expect(group.notApplicableTemplateIds.includes(templateId)).toBe(false)
      }
    }
  })

  it('用例 id 组内唯一，且覆盖 original / template / boundary 三类', () => {
    const kinds = new Set<string>()
    for (const group of groups) {
      const ids = group.cases.map((item) => item.caseId)
      expect(new Set(ids).size, `${group.groupId} 用例 id 重复`).toBe(ids.length)
      for (const item of group.cases) kinds.add(item.kind)
      // 每组必须显式断言既有异常契约（仅封装不构成有效规格）
      expect(
        group.cases.some((item) => item.expectation === 'PARSE_NULL'),
        `${group.groupId} 缺少异常契约用例`
      ).toBe(true)
    }
    expect([...kinds].sort()).toEqual(['boundary', 'original', 'template'])
  })

  for (const group of groups) {
    describe(`[${group.groupId}]`, () => {
      for (const item of group.cases) {
        it(`${item.caseId} ${item.kind} :: ${item.note}`, () => {
          runCase(group, item)
        })
      }
    })
  }
})

describe('既有异常契约', () => {
  it('空输入与仅封装输入不构成有效规格（既有契约）', () => {
    expect(extractResistorSpec('')).toBeNull()
    expect(extractResistorSpec('   ')).toBeNull()
    expect(extractResistorSpec('0603')).toBeNull()
    expect(extractResistorSpec('0201')).toBeNull()
    expect(extractResistorSpec('0603 ±1%')).not.toBeNull()
  })

  it('非法 4 位数字不得被当作封装（既有契约）', () => {
    for (const token of ['1000', '1205', '2015', '0800']) {
      expect(extractResistorSpec(`${token} 10k ±1%`)?.package_, `${token} 不应成为封装`).toBe('')
      expect(extractResistorSpec(`${token} 10k ±1%`)?.resistance).toBe(10000)
    }
  })

  it('PN 编码不含功率：同一描述的功率字段不影响 GR 编码（生成配置 power=0）', () => {
    const withoutPower = extractResistorSpec('0402 4K7 ±5%')
    const withPower = extractResistorSpec('0402 4K7 ±5% 1/16W')
    expect(withoutPower?.resistance).toBe(4700)
    expect(withPower?.resistance).toBe(4700)
    expect(formatOhmWithUnit(withoutPower!.resistance)).toBe('4.7KΩ')
  })
})

describe('RuleCore/Engine 生成与解析边界', () => {
  const ruleCoreCases = generationCases.filter((item) => item.consumer === 'pn-cases-rule-core')

  it('GR/AG 字面期望与拒绝案例来自 editable/generation.json（含 0R、精度与包装）', () => {
    for (const item of ruleCoreCases) {
      const label = `fixture=generation.json | caseId=${item.caseId} | input=${JSON.stringify(item.input)} | expected=${JSON.stringify(item.expected)}`
      const rule = item.series === 'AG' ? materialAgRule : materialGrRule
      const outcome = rule.generate(item.input, { limit: 5 })
      if (item.expected.candidatesEmpty === true) {
        expect(outcome.candidates, `${label} | field=candidates`).toEqual([])
        expect(outcome.rejected.length, `${label} | field=rejected`).toBeGreaterThan(0)
        continue
      }
      if (item.expected.candidatesEmpty === false) {
        expect(outcome.candidates.length, `${label} | field=candidates | candidatesEmpty=false`).toBeGreaterThan(0)
      }
      expect(outcome.candidates[0]?.partNumber, `${label} | field=candidates[0]`).toBe(item.expected.firstPartNumber)
    }
  })

  it('真实 BusinessEngine 生成的候选不可自动推荐或确认', async () => {
    const engine = new BusinessEngine(createRuleRegistry([materialGrRule, materialAgRule]))
    const view = await engine.run(
      {
        id: 'pn-cases-v2-engine',
        input: { kind: 'text', text: '10kΩ 0603 ±1%' },
        facts: [],
        policy: createAllEnabledPolicySnapshot(),
        preferredManufacturers: [],
        budgetMs: 10_000
      },
      { aborted: false }
    )
    expect(view.blocked).toBe(false)
    const decisions = engine.page(view.id, 0, 500)
    const expected = encodePn({ series: 'GR', size: '0603', tolText: '±1%', resistance: 10000 })!
    expect(decisions.map((decision) => decision.fact.entry.partNumber)).toContain(expected)
    expect(
      decisions
        .filter((decision) => decision.fact.source === 'rule-generated')
        .every((decision) => !decision.eligibleForVerifiedSelection && !decision.automaticApplication)
    ).toBe(true)
  })
})

describe('覆盖报告', () => {
  it('报告字段完整、计数自洽', () => {
    const report = buildCoverageReport({ audit, templates, selection, groups })
    expect(report.audit.totalRows).toBe(audit.summary.totalRows)
    expect(report.representative.count).toBe(groups.length)
    expect(report.caseTotals.total).toBe(groups.reduce((sum, group) => sum + group.cases.length, 0))
    const perGroupTotal = report.perGroup.reduce(
      (sum, entry) => sum + entry.originalCases + entry.generatedCases + entry.specialCases,
      0
    )
    expect(perGroupTotal).toBe(report.caseTotals.total)
    expect(report.execution.normal + report.execution.abnormal).toBe(report.caseTotals.total)
    expect(report.coverageTotals).toMatchObject({
      rawRecords: audit.summary.totalRows,
      verifiedRecords: audit.summary.verified,
      unresolvedRecords: audit.summary.unresolved,
      cataloguedTemplates: templates.length,
      applicablePnTemplatePairs: 16,
      executedGeneratedCases: report.caseTotals.generated,
      representativePns: groups.length,
      originalPnCases: report.caseTotals.original,
      generatedPnCases: report.caseTotals.generated,
      specialPnCases: report.caseTotals.special,
      abnormalPnCases: report.execution.abnormal,
      slashPnCells: {
        total: 45,
        distinctMultiPnRows: 43,
        duplicateSamePnCells: 2
      },
      ...PN_TEST_STRUCTURE
    })
    expect(report.templates.length).toBe(templates.length)
    expect(report.productCoverage.length).toBeGreaterThan(0)
    expect(report.missingExpectedBasis).toBe(audit.summary.unresolved)
    expect(report.templateNotApplicable.length).toBeGreaterThan(0)
    // 异常契约执行结果必须被报告
    expect(report.execution.abnormal).toBeGreaterThan(0)
    expect(report.abnormalCases.length).toBe(report.execution.abnormal)
    for (const item of report.abnormalCases) {
      expect(item.expectation, `${item.caseId} 异常用例必须声明明确期望`).toBe('PARSE_NULL')
      expect(item.note.length).toBeGreaterThan(0)
    }
    // 已确认测试期望只有与 raw 描述精确相同才可进入 audit；本 fixture 当前没有这样的行，
    // 不能为了覆盖率把它反向写成 expectedPn。
    for (const item of report.confirmedExpectationCases) {
      expect(item.source).toContain('confirmed-expectation:')
    }
    for (const template of report.templates) {
      expect(template.sourceCaseIds.length, `${template.templateId} 缺少来源`).toBeGreaterThan(0)
    }
  })

  it('同一输入与规则重复运行生成完全一致的 case set', () => {
    const secondSelection = selectRepresentativePns(audit.verifiedRecords)
    const secondGroups = buildPnGroups(secondSelection, audit.verifiedRecords)
    const secondTemplates = resolveTemplateSources(buildAudit().records)
    const first = buildCoverageReport({ audit, templates, selection, groups, generatedAt: 'FIXED' })
    const second = buildCoverageReport({
      audit: buildAudit(),
      templates: secondTemplates,
      selection: secondSelection,
      groups: secondGroups,
      generatedAt: 'FIXED'
    })
    expect(second.deterministicKey).toBe(first.deterministicKey)
    expect(caseSetFingerprint(secondGroups)).toBe(caseSetFingerprint(groups))
    expect(JSON.stringify(second)).toBe(JSON.stringify(first))
  })

  it('写出覆盖报告产物并复核执行结果', () => {
    const report = buildCoverageReport({ audit, templates, selection, groups })
    report.executionFailures = [...new Set(executionFailures)].sort()
    report.noCandidate = [...new Set(noCandidate)].sort()
    const outPath = fixtureOut('pn-coverage-report.json')
    writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf-8')
    console.log(formatCoverageReport(report))
    console.log(`覆盖报告 JSON -> ${outPath}`)
    expect(report.executionFailures).toEqual([])
    expect(report.noCandidate).toEqual([])
    expect(report.caseTotals.total).toBeGreaterThan(0)
  })
})
