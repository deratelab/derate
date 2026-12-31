import {
  extractResistorSpec,
  matchCategoryName,
  normalizeDielectricKey,
  parseCurrentValue,
  parseDcrField,
  parseTemperatureRequest,
  type CurrentDimension
} from '@/domain/part-number'
import {
  parseCapacitance,
  parseInductance,
  parsePower,
  parseVoltage,
  parseVoltageValue
} from '@/shared/units'
import type { BomFieldRole } from './bom-field-roles'
import { isInputPackageCode, recordItem, type Draft } from './input-classification'
import {
  applyCurrentRequest,
  applyResistorSpec,
  applyTcrRequest,
  classifyToken,
  applyToken,
  applyVoltageRequest,
  lookupSeriesInRegistry,
  normalizeQueryTokens
} from './search-query'

const TOLERANCE_FIELD_TEXT = /^[±+]?\s*\d+(?:\.\d+)?\s*(?:%|pF)$/i

/** Inductor BOM footprint is a labeled two-dimensional metric size, not the resistor package-code set. */
function isInductorFootprint(value: string): boolean {
  return /^\s*\d+(?:\.\d+)?\s*[×xX]\s*\d+(?:\.\d+)?\s*mm\s*$/i.test(value)
}

type TextConsumer = (draft: Draft, text: string) => void

/** value 字段解析（字段身份已知时允许裸数字；非法值不回退到其它语义） */
function applyValueField(draft: Draft, raw: string, classifySpecTokens: TextConsumer): boolean {
  if (draft.c.category === 'resistor') {
    const spec = extractResistorSpec(raw)
    if (!spec || !(spec.resistance > 0 || spec.resistanceSpecified)) return false
    applyResistorSpec(draft.query, spec)
    draft.query.tokens.push(...normalizeQueryTokens(raw))
    recordItem(draft, 'STRUCTURAL', 'value', raw)
    return true
  }
  // 电感 / MLCC：核心值必须可解析，否则报告字段错误
  const coreOk =
    draft.c.category === 'inductor' ? parseInductance(raw) > 0 : parseCapacitance(raw) > 0
  if (!coreOk) return false
  classifySpecTokens(draft, raw)
  return true
}

/** 显式系列（resistor：GR/AG；inductor / mlcc：仅已登记系列） */
function resolveSeriesValue(draft: Draft, value: string): string | null {
  if (draft.c.category === 'resistor') {
    if (/^gr$/i.test(value.trim())) return 'GR'
    if (/^ag$/i.test(value.trim())) return 'AG'
    return null
  }
  return lookupSeriesInRegistry(draft.registry, value)
}

/** 精度字段 → 展示形式（补 ± 前缀，与 GR 精度码表同源可比） */
function toToleranceText(value: string): string {
  const t = value.trim()
  return t.startsWith('±') ? t : `±${t.replace(/^\+/, '')}`
}

/** 按已知列身份写入分类草稿。非法值不回退，未知列只保留元数据。 */
export function applyStructuredField(
  draft: Draft,
  role: BomFieldRole,
  name: string,
  value: string,
  classifySpecTokens: TextConsumer,
  pushTextOnly: TextConsumer
): void {
  switch (role) {
    case 'quantity':
    case 'lineNumber':
    case 'referenceDesignator':
      draft.c.ignored.push(value)
      recordItem(draft, 'IGNORE', role, value)
      break
    case 'itemNumber':
    case 'manufacturerPartNumber':
      draft.c.metadata[role] = value
      recordItem(draft, 'METADATA', role, value)
      break
    case 'manufacturer':
      draft.c.metadata.manufacturer ??= value
      recordItem(draft, 'METADATA', 'manufacturer', value)
      break
    case 'compliance':
      draft.c.metadata.compliance ??= value
      recordItem(draft, 'METADATA', 'compliance', value)
      break
    case 'category':
      if (!matchCategoryName(value)) {
        draft.c.fieldErrors.push({ field: 'category', value, code: 'INVALID_VALUE' })
        break
      }
      if (draft.c.category === 'resistor') applyToken(draft.query, classifyToken('resistor', value))
      recordItem(draft, 'STRUCTURAL', 'category', value)
      break
    case 'series': {
      const resolved = resolveSeriesValue(draft, value)
      if (!resolved) {
        draft.c.fieldErrors.push({ field: 'series', value, code: 'INVALID_SERIES' })
        break
      }
      draft.query.series ??= resolved
      recordItem(draft, 'STRUCTURAL', 'series', value)
      break
    }
    case 'package':
      if (
        !isInputPackageCode(draft.c.category, value) &&
        !(draft.c.category === 'inductor' && isInductorFootprint(value))
      ) {
        draft.c.fieldErrors.push({ field: 'package', value, code: 'INVALID_PACKAGE' })
        break
      }
      draft.query.tokens.push(value)
      draft.packageCandidates.push({ value, source: 'cell' })
      break
    case 'value':
      if (!applyValueField(draft, value, classifySpecTokens)) {
        draft.c.fieldErrors.push({ field: 'value', value, code: 'INVALID_VALUE' })
      }
      break
    case 'tolerance':
      if (!TOLERANCE_FIELD_TEXT.test(value)) {
        draft.c.fieldErrors.push({ field: 'tolerance', value, code: 'INVALID_VALUE' })
        break
      }
      draft.query.tolerance ??= toToleranceText(value)
      recordItem(draft, 'CAPABILITY', 'tolerance', value)
      break
    case 'power': {
      const p = parsePower(value)
      if (p <= 0) {
        draft.c.fieldErrors.push({ field: 'power', value, code: 'INVALID_VALUE' })
        break
      }
      draft.query.power ??= p
      recordItem(draft, 'CAPABILITY', 'power', value)
      break
    }
    case 'current':
    case 'ratedCurrent':
    case 'saturationCurrent':
    case 'rmsCurrent': {
      const dim: CurrentDimension =
        role === 'current'
          ? 'effective'
          : role === 'ratedCurrent'
            ? 'rated'
            : role === 'saturationCurrent'
              ? 'saturation'
              : 'rms'
      const amps = parseCurrentValue(value)
      if (amps <= 0) {
        draft.c.fieldErrors.push({ field: role, value, code: 'INVALID_VALUE' })
        break
      }
      // 四维独立写入；同维度冲突 → 记录请求错误并停止判定（§4.1）
      applyCurrentRequest(draft.query, dim, amps)
      recordItem(draft, 'CAPABILITY', dim, value)
      break
    }
    case 'dcr': {
      const dcr = parseDcrField(value)
      if (dcr === null) {
        draft.c.fieldErrors.push({ field: 'dcr', value, code: 'INVALID_VALUE' })
        break
      }
      draft.query.dcrLimit ??= dcr
      recordItem(draft, 'CAPABILITY', 'dcr', value)
      break
    }
    case 'dielectric':
      draft.query.dielectric ??= normalizeDielectricKey(value)
      recordItem(draft, 'STRUCTURAL', 'dielectric', value)
      break
    case 'voltage': {
      if (draft.c.category !== 'resistor' && draft.c.category !== 'mlcc') {
        // Preserve the existing non-voltage category classification; its
        // request projection does not gain a voltage capability.
        const v = parseVoltage(value)
        if (v <= 0) {
          draft.c.fieldErrors.push({ field: 'voltage', value, code: 'INVALID_VALUE' })
          break
        }
        draft.capabilityExtra.voltage ??= v
        recordItem(draft, 'CAPABILITY', 'voltage', value)
        break
      }
      const v = parseVoltageValue(value)
      if (v <= 0) {
        draft.invalidVoltage = true
        draft.query.voltage = undefined
        draft.capabilityExtra.voltage = undefined
        if (draft.c.category === 'resistor') {
          draft.query.requestErrors.push({
            code: 'UNSUPPORTED_VOLTAGE_FORMAT',
            field: 'voltage',
            raw: value
          })
          recordItem(draft, 'CAPABILITY', 'voltage', value)
        } else draft.c.fieldErrors.push({ field: 'voltage', value, code: 'INVALID_VALUE' })
        break
      }
      // Preserve the explicit field constraint and existing same-value/conflict rule.
      draft.query.voltage ??= draft.capabilityExtra.voltage
      applyVoltageRequest(draft.query, v)
      if (draft.c.category !== 'resistor') draft.capabilityExtra.voltage ??= v
      recordItem(draft, 'CAPABILITY', 'voltage', value)
      break
    }
    case 'tcr':
      if (!draft.query.tcr) {
        applyTcrRequest(draft.query, value)
        recordItem(draft, 'CAPABILITY', 'tcr', value)
      }
      break
    case 'temperature': {
      const parsedTemperature = parseTemperatureRequest(value)
      if (!parsedTemperature) {
        // §4.2：无法安全归一化时不得静默忽略 → 报告字段错误
        draft.c.fieldErrors.push({ field: 'temperature', value, code: 'INVALID_VALUE' })
        break
      }
      draft.query.temperature ??= parsedTemperature
      recordItem(draft, 'CAPABILITY', 'temperature', value)
      break
    }
    case 'description':
      classifySpecTokens(draft, value)
      break
    case 'remark':
      draft.c.metadata.remark = draft.c.metadata.remark
        ? `${draft.c.metadata.remark}\n${value}`
        : value
      pushTextOnly(draft, value)
      break
    case 'unknown':
      draft.c.metadata.unknownColumns.push(name)
      recordItem(draft, 'METADATA', name, value)
      break
  }
}
