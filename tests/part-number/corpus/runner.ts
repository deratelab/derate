/**
 * Corpus 执行器（G02）：把 canonical / generated case 在指定 execution path 上执行。
 *
 * 约束：
 * - **不读取 `inputContext`**：该字段仅作为 schema 字段与报告维度（本阶段不实施 runtime）；
 * - expectedPn 由用例给定，绝不从被测实现反推；
 * - 生成阶段的显式配置（series / 描述缺失时的封装 / 功率=0）由用例给出，不让 parser 猜；
 * - 失败信息包含 executionId / caseId / executionPath / input / expected / actual。
 */
import type { ResistorSpec } from '@/features/materials/part-number/categories/resistor'
import {extractResistorSpec} from '@/features/materials/part-number/categories/resistor'
// 副作用：注册厂商规则（PART_NUMBER_RULES 执行路径需要）
import { parseMaterialPartNumberOrNull as parsePartNumber } from '../support/parsed-part'
import type { ExpectedSpec } from '../audit/types'
import type {
  CanonicalCase,
  CorpusGenerationConfig,
  ExecutionInstance,
  ExecutionPath,
  GeneratedCase,
  InputContext
} from './case-schema'
import { caseKeyOf } from './case-schema'
import type { CorpusRegistry } from './registry'
import { generateResistorRule } from '../support/material-business'

/** 单次执行观测（供报告聚合；失败不抛异常，由 spec 断言 status） */
export interface ExecutionObservation {
  executionId: string
  caseId: string
  inputContext: InputContext
  executionPath: ExecutionPath
  kind: 'canonical' | 'generated'
  status: 'PASS' | 'FAIL'
  expected: string
  actual: string
  message: string
}

class ExecutionFailure extends Error {
  constructor(
    readonly expected: string,
    readonly actual: string,
    message: string
  ) {
    super(message)
  }
}

/** 解析侧期望封装（缺省等于权威封装） */
function parsedPackageOf(item: CanonicalCase | GeneratedCase): string {
  if (item.expectation.kind !== 'EXACT_PN') return ''
  return item.expectation.parsedPackage ?? item.expectation.spec.package_
}

/** 生成配置（未显式给出时由期望料号前缀与权威封装推导） */
function generationConfigOf(item: CanonicalCase | GeneratedCase): CorpusGenerationConfig {
  if (item.generationConfig) return item.generationConfig
  const pn = item.expectation.kind === 'EXACT_PN' ? item.expectation.pn : ''
  return {
    series: pn.startsWith('AG') ? 'AG' : 'GR',
    package_: item.expectation.kind === 'EXACT_PN' ? item.expectation.spec.package_ : '',
    power: 0,
    unitless: false
  }
}

/** 规则解码文本 → 封装码（`0805 (2.0×1.25mm)` → `0805`；`01005 (…)` → `0100`） */
export function readRuleSize(text: string): string {
  if (/^01005/.test(text)) return '0100'
  const match = text.match(/(\d{4})/)
  return match ? match[1] : ''
}

/** 规则解码文本 → Ω（`4.70 kΩ` / `10.000 mΩ` / `0 Ω` / `2 MΩ`） */
export function readRuleOhm(text: string): number {
  const match = text.match(/(\d+(?:\.\d+)?)\s*(mΩ|kΩ|MΩ|Ω)/)
  if (!match) return Number.NaN
  const value = parseFloat(match[1])
  const unit = match[2]
  if (unit === 'mΩ') return value / 1000
  if (unit === 'kΩ') return value * 1e3
  if (unit === 'MΩ') return value * 1e6
  return value
}

/** 数值近似比较（规则解码经过文本往返，允许浮点噪音） */
function nearlyEqual(a: number, b: number): boolean {
  if (Number.isNaN(a) || Number.isNaN(b)) return false
  if (a === b) return true
  const scale = Math.max(Math.abs(a), Math.abs(b))
  if (scale === 0) return true
  return Math.abs(a - b) / scale <= 1e-9
}

function specText(spec: ExpectedSpec): string {
  return `${spec.package_}|${spec.resistance}Ω|${spec.tolerance}`
}

/** RESISTOR_SPEC_MATCH：extractResistorSpec → V2 GR/AG RuleCore */
function runSpecMatch(item: CanonicalCase | GeneratedCase): { expected: string; actual: string } {
  const expectation = item.expectation

  if (expectation.kind === 'PARSE_NULL') {
    const spec = extractResistorSpec(item.input)
    if (spec !== null) {
      throw new ExecutionFailure('null（既有契约：不构成有效规格）', JSON.stringify(spec), '解析应当返回 null')
    }
    return { expected: 'null', actual: 'null' }
  }

  const spec = extractResistorSpec(item.input)
  if (!spec) {
    throw new ExecutionFailure('非空解析结果', 'null', '解析返回 null')
  }

  if (expectation.kind === 'PARSED_FIELDS') {
    const expected = expectation.expected
    if (expected.package_ !== undefined && spec.package_ !== expected.package_) {
      throw new ExecutionFailure(`package_=${expected.package_}`, spec.package_, '解析封装不符')
    }
    if (expected.resistance !== undefined && spec.resistance !== expected.resistance) {
      throw new ExecutionFailure(`resistance=${expected.resistance}`, String(spec.resistance), '解析阻值不符')
    }
    if (expected.tolerance !== undefined && spec.tolerance !== expected.tolerance) {
      throw new ExecutionFailure(`tolerance=${expected.tolerance}`, spec.tolerance, '解析精度不符')
    }
    return {
      expected: `pkg=${expected.package_ ?? '-'}|r=${expected.resistance ?? '-'}|tol=${expected.tolerance ?? '-'}`,
      actual: `pkg=${spec.package_}|r=${spec.resistance}|tol=${spec.tolerance}`
    }
  }

  if (expectation.kind === 'NO_CANDIDATE') {
    const genConfig = generationConfigOf(item)
    const genSpec: ResistorSpec = {
      package_: spec.package_ || genConfig.package_,
      resistance: spec.resistance,
      tolerance: spec.tolerance,
      power: genConfig.power,
      raw: item.input,
      resistanceSpecified: true,
      unitless: genConfig.unitless,
      series: genConfig.series
    }
    const results = generateResistorRule(genConfig.series, {
      package: genSpec.package_,
      resistanceOhm: genSpec.resistance,
      tolerance: genSpec.tolerance
    }).candidates
    if (results.length !== 0) {
      throw new ExecutionFailure(
        '空候选（无冻结精度码不得生成）',
        results.map((result) => result.partNumber).join(','),
        '不应生成候选'
      )
    }
    return { expected: '无候选', actual: '无候选' }
  }

  // EXACT_PN
  const expectedPackage = parsedPackageOf(item)
  if (spec.package_ !== expectedPackage) {
    throw new ExecutionFailure(`parsed.package_=${expectedPackage}`, spec.package_, '解析封装不符')
  }
  if (spec.resistance !== expectation.spec.resistance) {
    throw new ExecutionFailure(
      `parsed.resistance=${expectation.spec.resistance}`,
      String(spec.resistance),
      '解析阻值不符'
    )
  }
  if (spec.tolerance !== expectation.spec.tolerance) {
    throw new ExecutionFailure(
      `parsed.tolerance=${expectation.spec.tolerance}`,
      spec.tolerance,
      '解析精度不符'
    )
  }

  const genConfig = generationConfigOf(item)
  const genSpec: ResistorSpec = {
    package_: spec.package_ || genConfig.package_,
    resistance: spec.resistance,
    tolerance: spec.tolerance,
    power: genConfig.power,
    raw: item.input,
    resistanceSpecified: true,
    unitless: genConfig.unitless,
    series: genConfig.series
  }
  const results = generateResistorRule(genConfig.series, {
    package: genSpec.package_,
    resistanceOhm: genSpec.resistance,
    tolerance: genSpec.tolerance
  }).candidates
  const actualPn = results[0]?.partNumber ?? '(空候选)'
  if (actualPn !== expectation.pn) {
    throw new ExecutionFailure(expectation.pn, actualPn, '生成料号不符')
  }
  return { expected: expectation.pn, actual: actualPn }
}

/** PART_NUMBER_RULES：parsePartNumber（厂商规则解码） */
function runRules(item: CanonicalCase | GeneratedCase): { expected: string; actual: string } {
  const expectation = item.expectation
  if (expectation.kind !== 'EXACT_PN') {
    throw new ExecutionFailure('EXACT_PN', expectation.kind, '该路径仅适用于精确期望料号用例')
  }
  const parsed = parsePartNumber(expectation.pn, 'resistor')
  if (!parsed) {
    throw new ExecutionFailure(`可解析 ${expectation.pn}`, 'null', '规则未匹配该料号')
  }
  const params = new Map(parsed.params.map((param) => [param.name, param.value]))
  const actualSize = readRuleSize(params.get('封装') ?? '')
  const actualOhm = readRuleOhm(params.get('阻值') ?? '')
  const actualTolerance = params.get('精度') ?? ''

  const expectedSize = expectation.spec.package_
  if (actualSize !== expectedSize) {
    throw new ExecutionFailure(`封装=${expectedSize}`, actualSize, '规则解码封装不符')
  }
  if (!nearlyEqual(actualOhm, expectation.spec.resistance)) {
    throw new ExecutionFailure(
      `阻值=${expectation.spec.resistance}`,
      String(actualOhm),
      '规则解码阻值不符'
    )
  }
  if (actualTolerance !== expectation.spec.tolerance) {
    throw new ExecutionFailure(`精度=${expectation.spec.tolerance}`, actualTolerance, '规则解码精度不符')
  }
  return {
    expected: specText(expectation.spec),
    actual: `${actualSize}|${actualOhm}Ω|${actualTolerance}`
  }
}

/** 执行单个实例（不抛异常；失败以 observation.status 表达） */
export function runExecutionInstance(
  instance: ExecutionInstance,
  registry: CorpusRegistry
): ExecutionObservation {
  const base = {
    executionId: instance.executionId,
    caseId: instance.caseId,
    inputContext: instance.inputContext,
    executionPath: instance.executionPath,
    kind: instance.kind
  }
  const item = registry.byCaseKey.get(caseKeyOf(instance.caseId, instance.inputContext))
  if (!item) {
    return {
      ...base,
      status: 'FAIL',
      expected: '已注册用例',
      actual: '未找到',
      message: `registry 中不存在 ${instance.caseId}`
    }
  }

  try {
    const outcome =
      instance.executionPath === 'RESISTOR_SPEC_MATCH' ? runSpecMatch(item) : runRules(item)
    return {
      ...base,
      status: 'PASS',
      expected: outcome.expected,
      actual: outcome.actual,
      message: ''
    }
  } catch (error) {
    if (error instanceof ExecutionFailure) {
      return {
        ...base,
        status: 'FAIL',
        expected: error.expected,
        actual: error.actual,
        message: error.message
      }
    }
    return {
      ...base,
      status: 'FAIL',
      expected: '(未知)',
      actual: '(异常)',
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

/** 失败信息格式（供 spec 断言输出） */
export function failureText(observation: ExecutionObservation, input: string): string {
  return [
    `executionId=${observation.executionId}`,
    `caseId=${observation.caseId}`,
    `executionPath=${observation.executionPath}`,
    `inputContext=${observation.inputContext}`,
    `input=${JSON.stringify(input)}`,
    `expected=${observation.expected}`,
    `actual=${observation.actual}`,
    `message=${observation.message}`
  ].join(' | ')
}
