/**
 * 系列配置与 recipe 的**真实验证**：声明必须被消费或被拒绝，不能当装饰信息。
 *
 * 只覆盖既有能力边界（既有 runtime binding / 字段语义 / 已登记 preset）；
 * 新语义、新单位转换、新解码规则属 Level 3，不在配置里伪装。
 */
import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import type { SeriesImportReport } from '../types'
import { canonicalRuleBindingPath } from '../rule-binding-path'
import type { ConfigurableCategory, SeriesConfig } from './recipe'

export class ConfigValidationError extends Error {}

/**
 * 已登记的独立验证 preset（新增需同步登记，未登记即拒绝）。
 *
 * `scientic-source-contract-corpus` 绑定的是**已归档的独立对账产物**
 * （workbook × PDF 对账结果），不是本轮输出，因此可被复用；
 * 复用时必须核对当前来源/输出仍与归档计数一致（见 run.ts 的 preset 执行）。
 */
export const REGISTERED_PRESETS: readonly string[] = [
  'samsung-cl-independent-oracle',
  'cctc-tcc-independent-oracle',
  'scientic-source-contract-corpus'
]

/** 已登记 preset → 其绑定的独立证据文件（相对 frontend-tauri）。 */
export const PRESET_EVIDENCE: Readonly<Record<string, string>> = {
  'scientic-source-contract-corpus':
    'docs/maintenance/evidence/part-number/scientic-all-series-source/reconciliation-report.json'
}

/**
 * 既有可配置字段语义：来源列名 → 允许的 catalog spec 字段与单位。
 * 依据是已关闭 SI-1/SC-2 的字段与单位口径，不引入新单位转换。
 */
const FIELD_MAP: Readonly<Record<string, { specFields: string[]; units: Array<string | null> }>> = {
  size: { specFields: ['size'], units: [null] },
  capacitance: { specFields: ['capacitance'], units: [null, 'nF', 'μF', 'pF'] },
  tolerance: { specFields: ['tolerance'], units: [null] },
  voltage: { specFields: ['voltage'], units: [null, 'V', 'VDC'] },
  dielectric: { specFields: ['dielectric'], units: [null] },
  inductance: { specFields: ['inductance'], units: [null, 'uH', 'μH', 'nH'] },
  dcr: { specFields: ['dcr'], units: [null, 'mΩ', 'Ω'] },
  resistance: { specFields: ['resistance'], units: [null, 'Ω', 'kΩ', 'MΩ'] }
}

/** 类别允许的 spec 字段集合。 */
const CATEGORY_SPEC_FIELDS: Readonly<Record<ConfigurableCategory, string[]>> = {
  mlcc: ['size', 'capacitance', 'tolerance', 'voltage', 'dielectric'],
  inductor: ['size', 'inductance', 'dcr', 'tolerance'],
  resistor: ['size', 'resistance', 'tolerance']
}

function fail(message: string): never {
  throw new ConfigValidationError(message)
}

export function validateRecipeAgainstInput(
  recipe: { supplements?: string[] },
  kind: 'MANIFEST' | 'BATCH'
): void {
  // 直接 manifest 路径不经 SC-4 消费路径：不支持的组合必须拒绝，不能静默忽略
  if (kind === 'MANIFEST' && recipe.supplements && recipe.supplements.length > 0) {
    fail('直接 manifest 路径不支持 supplements（仅 Scientic batch 支持）：请移除该声明，不静默忽略')
  }
}

export function validateSeriesConfig(
  config: SeriesConfig,
  report: SeriesImportReport,
  resolvePath: (relative: string) => string
): void {
  // runtime binding 必须指向真实存在的实现文件
  const adapterAbsolute = resolvePath(canonicalRuleBindingPath(config.runtimeBinding.adapterPath))
  if (!existsSync(adapterAbsolute) || !statSync(adapterAbsolute).isFile()) {
    fail(`runtimeBinding.adapterPath 不存在：${config.runtimeBinding.adapterPath}`)
  }

  // preset 必须已登记
  if (config.verificationPreset !== null && !REGISTERED_PRESETS.includes(config.verificationPreset)) {
    fail(`未登记的 verificationPreset：${config.verificationPreset}`)
  }

  // 身份必须与 manifest 一致（含 seriesKey；两条读取路径共用同一校验）
  if (config.seriesKey !== report.seriesKey) {
    fail(`配置身份不一致：seriesKey「${config.seriesKey}」≠ manifest「${report.seriesKey}」`)
  }
  const meta = report.normalizedSourceMetadata
  if (config.manufacturer !== meta.manufacturer) {
    fail(`配置身份不一致：manufacturer「${config.manufacturer}」≠ manifest「${meta.manufacturer}」`)
  }
  if (config.series !== meta.series) {
    fail(`配置身份不一致：series「${config.series}」≠ manifest「${meta.series}」`)
  }
  if (config.category !== meta.category) {
    fail(`配置身份不一致：category「${config.category}」≠ manifest「${meta.category}」`)
  }

  // 字段映射必须落在既有语义内，且与真实消费路径一致
  const allowedSpecFields = CATEGORY_SPEC_FIELDS[config.category]
  const observedFields = new Set<string>()
  for (const record of report.confirmedSkuEvidence.records) {
    for (const field of record.fields) observedFields.add(field.field)
  }
  const seenSpecFields = new Set<string>()
  for (const mapping of config.fieldMappings) {
    const rule = FIELD_MAP[mapping.sourceField]
    if (!rule) {
      fail(`fieldMappings 出现未登记来源字段：${mapping.sourceField}`)
    }
    if (!rule.specFields.includes(mapping.specField)) {
      fail(
        `fieldMappings 语义不符：来源字段 ${mapping.sourceField} 不能映射到 ${mapping.specField}（允许 ${rule.specFields.join('/')}）`
      )
    }
    if (!allowedSpecFields.includes(mapping.specField)) {
      fail(`fieldMappings 目标字段 ${mapping.specField} 不属于类别 ${config.category} 的既有字段`)
    }
    if (!rule.units.some((unit) => unit === mapping.unit)) {
      fail(
        `fieldMappings 单位未登记：${mapping.sourceField} 的 unit「${String(mapping.unit)}」（允许 ${rule.units.map((unit) => String(unit)).join('/')}）`
      )
    }
    if (seenSpecFields.has(mapping.specField)) {
      fail(`fieldMappings 目标字段重复：${mapping.specField}`)
    }
    seenSpecFields.add(mapping.specField)
  }

  // 配置声明覆盖的来源字段必须真的出现在本次来源里（否则是装饰信息）
  for (const mapping of config.fieldMappings) {
    if (!observedFields.has(mapping.sourceField)) {
      fail(
        `fieldMappings 声明的来源字段 ${mapping.sourceField} 在本次来源中不存在：配置项不得为装饰信息（可用字段：${[...observedFields].sort().join('/')}）`
      )
    }
  }
}

/** recipe 中被实际消费的依赖文件（供 Level 分级恒并集使用）。 */
export function consumedDependencyPaths(recipe: {
  seriesConfigPath?: string
  input: { manifestPath?: string; batchProfile?: string }
  oracle: { corpusPath?: string; preset?: string }
  supplements?: string[]
}): string[] {
  const paths: string[] = []
  if (recipe.input.manifestPath) paths.push(recipe.input.manifestPath)
  if (recipe.seriesConfigPath) {
    paths.push(recipe.seriesConfigPath)
    // registry 目录也要纳入（新增/修改配置属于配置面）
    paths.push(`${recipe.seriesConfigPath.replace(/\/$/, '')}/`)
  }
  if (recipe.oracle.corpusPath) paths.push(recipe.oracle.corpusPath)
  for (const file of recipe.supplements ?? []) paths.push(file)
  return paths.filter((item, index, list) => list.indexOf(item) === index)
}

export function relativeToRoot(frontendRoot: string, absolute: string): string {
  return path.relative(frontendRoot, absolute).replace(/\\/g, '/')
}
