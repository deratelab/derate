/**
 * `PART_NUMBER_SERIES_IMPORT_WORKFLOW_SIMPLIFICATION_IMPLEMENTATION`
 * —— 日常维护入口的 recipe / 系列配置契约。
 *
 * recipe 是**路径与 preset 的编排索引**，不是第二套 source / PN / 字段 schema：
 * 来源文件、hash、locator 仍由原 manifest / contract 管理，不在 recipe 重抄。
 *
 * 只读契约：本模块只做校验与解析，不复制资格/裁决/四分类/evaluator 实现。
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

export class WorkflowConfigError extends Error {}

export const RECIPE_SCHEMA_VERSION = 1
export const SERIES_CONFIG_SCHEMA_VERSION = 1

/** 配置允许的字段/单位映射类别；新语义或新单位转换属 Level 3，不得以配置名义引入。 */
export const CONFIGURABLE_CATEGORIES = ['mlcc', 'inductor', 'resistor'] as const
export type ConfigurableCategory = (typeof CONFIGURABLE_CATEGORIES)[number]

export const PARSER_MODES = ['EXACT_ONLY', 'SOURCE_GRAMMAR'] as const
export type ConfigParserMode = (typeof PARSER_MODES)[number]

export interface WorkflowRecipeInput {
  /** 直接 manifest 路径（二选一，与 batchProfile 互斥） */
  manifestPath?: string
  /** 已登记 source/catalog batch profile（二选一，与 manifestPath 互斥） */
  batchProfile?: string
}

export interface WorkflowOracleRef {
  /** 独立数据 corpus 文件路径（二选一） */
  corpusPath?: string
  /** 已登记独立验证 preset（二选一） */
  preset?: string
}

export interface WorkflowRecipe {
  schemaVersion: 1
  input: WorkflowRecipeInput
  /** 直接 manifest 路径必需；batch 沿用原身份/映射，不重抄系列事实 */
  seriesConfigPath?: string
  oracle: WorkflowOracleRef
  /** 可选、显式文件引用；不支持的组合拒绝，不静默忽略 */
  supplements?: string[]
}

export interface SeriesFieldMapping {
  /** 来源列名 */
  sourceField: string
  /** catalog spec 字段名 */
  specField: string
  /** 展示/归一单位（原样保留，不引入新单位转换） */
  unit: string | null
}

export interface SeriesConfig {
  schemaVersion: 1
  seriesKey: string
  manufacturer: string
  category: ConfigurableCategory
  series: string
  runtimeBinding: {
    mode: ConfigParserMode
    adapterPath: string
    supportedLayouts: string[]
  }
  fieldMappings: SeriesFieldMapping[]
  /** 验证 preset 引用；配置不自带新校验语义 */
  verificationPreset: string | null
  /** 展示模板引用；无模板时显式 false，字段齐备仍可 DEFERRED */
  templateAvailable: boolean
}

// ────────────────────────── 基础校验工具 ──────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new WorkflowConfigError(`${label} 必须是对象`)
  return value
}

function string(value: unknown, label: string, options: { allowEmpty?: boolean } = {}): string {
  if (typeof value !== 'string') throw new WorkflowConfigError(`${label} 必须是字符串`)
  const trimmed = value.trim()
  if (!options.allowEmpty && trimmed.length === 0) throw new WorkflowConfigError(`${label} 不得为空`)
  return trimmed
}

function stringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new WorkflowConfigError(`${label} 必须是数组`)
  return value.map((item, index) => string(item, `${label}[${index}]`))
}

function enumValue<T extends string>(value: unknown, values: readonly T[], label: string): T {
  const text = string(value, label)
  if (!values.includes(text as T)) {
    throw new WorkflowConfigError(`${label} 取值 ${text} 不在允许集合 [${values.join(', ')}]`)
  }
  return text as T
}

/** 未知键拒绝：配置不得夹带未识别字段，避免静默生效的隐式语义。 */
function rejectUnknownKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  label: string
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new WorkflowConfigError(`${label} 出现未知字段：${key}`)
  }
}

// ────────────────────────── recipe ──────────────────────────

export function parseRecipe(value: unknown): WorkflowRecipe {
  const root = record(value, 'recipe')
  rejectUnknownKeys(root, ['schemaVersion', 'input', 'seriesConfigPath', 'oracle', 'supplements'], 'recipe')
  if (root.schemaVersion !== RECIPE_SCHEMA_VERSION) {
    throw new WorkflowConfigError(
      `recipe.schemaVersion 必须为 ${RECIPE_SCHEMA_VERSION}，收到 ${String(root.schemaVersion)}`
    )
  }

  // input：manifestPath 与 batchProfile 严格二选一
  const inputRaw = record(root.input, 'recipe.input')
  rejectUnknownKeys(inputRaw, ['manifestPath', 'batchProfile'], 'recipe.input')
  const hasManifest = inputRaw.manifestPath !== undefined
  const hasBatch = inputRaw.batchProfile !== undefined
  if (hasManifest === hasBatch) {
    throw new WorkflowConfigError('recipe.input 必须严格二选一：manifestPath 或 batchProfile')
  }
  const input: WorkflowRecipeInput = hasManifest
    ? { manifestPath: string(inputRaw.manifestPath, 'recipe.input.manifestPath') }
    : { batchProfile: string(inputRaw.batchProfile, 'recipe.input.batchProfile') }

  // seriesConfig：直接 manifest 路径必需；batch 沿用原身份/映射
  let seriesConfigPath: string | undefined
  if (hasManifest) {
    if (root.seriesConfigPath === undefined) {
      throw new WorkflowConfigError('recipe.input.manifestPath 路径下 seriesConfigPath 为必需项')
    }
    seriesConfigPath = string(root.seriesConfigPath, 'recipe.seriesConfigPath')
  } else if (root.seriesConfigPath !== undefined) {
    throw new WorkflowConfigError('batch profile 沿用原身份/映射，不接受 seriesConfigPath')
  }

  // oracle：corpusPath 与 preset 严格二选一
  const oracleRaw = record(root.oracle, 'recipe.oracle')
  rejectUnknownKeys(oracleRaw, ['corpusPath', 'preset'], 'recipe.oracle')
  const hasCorpus = oracleRaw.corpusPath !== undefined
  const hasPreset = oracleRaw.preset !== undefined
  if (hasCorpus === hasPreset) {
    throw new WorkflowConfigError('recipe.oracle 必须严格二选一：corpusPath 或 preset')
  }
  const oracle: WorkflowOracleRef = hasCorpus
    ? { corpusPath: string(oracleRaw.corpusPath, 'recipe.oracle.corpusPath') }
    : { preset: string(oracleRaw.preset, 'recipe.oracle.preset') }

  // supplements：可选显式引用
  let supplements: string[] | undefined
  if (root.supplements !== undefined) {
    supplements = stringArray(root.supplements, 'recipe.supplements')
    if (supplements.length === 0) throw new WorkflowConfigError('recipe.supplements 不得为空数组')
  }

  return { schemaVersion: RECIPE_SCHEMA_VERSION, input, seriesConfigPath, oracle, supplements }
}

export function readRecipe(recipePath: string): WorkflowRecipe {
  const absolute = path.resolve(recipePath)
  if (!existsSync(absolute) || !statSync(absolute).isFile()) {
    throw new WorkflowConfigError(`recipe 文件不存在：${recipePath}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(absolute, 'utf8'))
  } catch (error) {
    throw new WorkflowConfigError(`recipe 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
  }
  return parseRecipe(parsed)
}

// ────────────────────────── series config ──────────────────────────

export function parseSeriesConfig(value: unknown): SeriesConfig {
  const root = record(value, 'seriesConfig')
  rejectUnknownKeys(
    root,
    ['schemaVersion', 'seriesKey', 'manufacturer', 'category', 'series', 'runtimeBinding', 'fieldMappings', 'verificationPreset', 'templateAvailable'],
    'seriesConfig'
  )
  if (root.schemaVersion !== SERIES_CONFIG_SCHEMA_VERSION) {
    throw new WorkflowConfigError(
      `seriesConfig.schemaVersion 必须为 ${SERIES_CONFIG_SCHEMA_VERSION}，收到 ${String(root.schemaVersion)}`
    )
  }
  const bindingRaw = record(root.runtimeBinding, 'seriesConfig.runtimeBinding')
  rejectUnknownKeys(bindingRaw, ['mode', 'adapterPath', 'supportedLayouts'], 'seriesConfig.runtimeBinding')
  const fieldMappingsRaw = root.fieldMappings
  if (!Array.isArray(fieldMappingsRaw)) throw new WorkflowConfigError('seriesConfig.fieldMappings 必须是数组')
  const fieldMappings: SeriesFieldMapping[] = fieldMappingsRaw.map((item, index) => {
    const entry = record(item, `seriesConfig.fieldMappings[${index}]`)
    rejectUnknownKeys(entry, ['sourceField', 'specField', 'unit'], `seriesConfig.fieldMappings[${index}]`)
    const unit = entry.unit
    return {
      sourceField: string(entry.sourceField, `seriesConfig.fieldMappings[${index}].sourceField`),
      specField: string(entry.specField, `seriesConfig.fieldMappings[${index}].specField`),
      unit: unit === null ? null : string(unit, `seriesConfig.fieldMappings[${index}].unit`)
    }
  })

  return {
    schemaVersion: SERIES_CONFIG_SCHEMA_VERSION,
    seriesKey: string(root.seriesKey, 'seriesConfig.seriesKey'),
    manufacturer: string(root.manufacturer, 'seriesConfig.manufacturer'),
    category: enumValue(root.category, CONFIGURABLE_CATEGORIES, 'seriesConfig.category'),
    series: string(root.series, 'seriesConfig.series'),
    runtimeBinding: {
      mode: enumValue(bindingRaw.mode, PARSER_MODES, 'seriesConfig.runtimeBinding.mode'),
      adapterPath: string(bindingRaw.adapterPath, 'seriesConfig.runtimeBinding.adapterPath'),
      supportedLayouts: stringArray(bindingRaw.supportedLayouts, 'seriesConfig.runtimeBinding.supportedLayouts')
    },
    fieldMappings,
    verificationPreset:
      root.verificationPreset === null
        ? null
        : string(root.verificationPreset, 'seriesConfig.verificationPreset'),
    templateAvailable:
      typeof root.templateAvailable === 'boolean'
        ? root.templateAvailable
        : (() => {
            throw new WorkflowConfigError('seriesConfig.templateAvailable 必须是布尔值')
          })()
  }
}

export function readSeriesConfig(configPath: string): SeriesConfig {
  const absolute = path.resolve(configPath)
  if (!existsSync(absolute) || !statSync(absolute).isFile()) {
    throw new WorkflowConfigError(`系列配置文件不存在：${configPath}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(absolute, 'utf8'))
  } catch (error) {
    throw new WorkflowConfigError(
      `系列配置不是合法 JSON：${error instanceof Error ? error.message : String(error)}`
    )
  }
  return parseSeriesConfig(parsed)
}
