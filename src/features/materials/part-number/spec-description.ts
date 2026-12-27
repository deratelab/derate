import type { PartCategory } from '@/domain/part-number/types'
import { matchCategoryName, normalizeCategoryLookupKey } from '@/domain/part-number/category-labels'
import {
  normalizeSize,
  normalizeSpecAtomWidth,
  parsePower,
  parseCapacitance,
  parseInductance
} from '@/shared/units/component-units'
import {
  RE_RESISTOR_FORM_CORE,
  extractResistorSpec
} from '@/domain/part-number/categories/resistor/spec'
import {
  applyCurrentRequest,
  applyTcrRequest,
  classifyToken,
  categoryDelimitedValue,
  isResistorSpecAfterTcr,
  type SearchQuery,
  type SeriesRegistry,
  type TokenClassification
} from './search-query'
import { normalizeDielectricKey } from './categories/mlcc/spec'
import {
  currentDimensionLabel,
  isTcrLabel,
  matchCurrentLabelPhrase,
  parseCurrentAmps,
  parseTemperatureRequest,
  parseTcrRequest,
  type CurrentDimension
} from '@/domain/part-number/capability-model'
import { resolveBomFieldRole, type BomFieldRole } from './bom-field-roles'
import { normalizeSeriesToken } from '@/domain/part-number/query-tokens'
import type { ManufacturerId } from '@/domain/part-number/manufacturer-policy'
import {
  type SpecFieldName,
  type FieldOrigin,
  type SpecDiagnostic,
  type RecognizedAttribute,
  emptyQuery
} from './spec-understanding-model'
import {
  DCR_LABELS,
  isKnownSourceWord,
  sourceManufacturerWord,
  recognizeAttribute,
  SIZE_FORM,
  isBareMilliohmLike,
  dcrValueOfToken,
  hasDcrValueToken,
  dcrValueOfLabeled,
  malformedUnderscoreFieldOfToken,
  negativeResistorCoreOfToken,
  invalidResistorCoreOfToken
} from './spec-recognition'

interface FieldReader {
  display: string
  /** 候选 token 在 scratch 上的值是否与当前值同值 */
  sameAs: (scratch: SearchQuery) => boolean
}

export interface DescriptionWalk {
  query: SearchQuery
  fieldOrigins: FieldOrigin[]
  conflicts: { field: SpecFieldName; description: string; partNumber: string }[]
  textTokens: string[]
  attributes: RecognizedAttribute[]
  sourceManufacturer: { raw: string; id: ManufacturerId | null } | null
  /** 是否出现过单位/显式形式的核心值 */
  hasCoreValue: boolean
  /** 是否出现过任一结构化规格字段 */
  hasStructuredField: boolean
  /** 跨类类别标签（显式冲突，停止） */
  crossCategoryLabels: string[]
  invalidFields: Extract<SpecDiagnostic, { kind: 'INVALID_FIELD' }>[]
  /** 电阻 TCR 原文（保留依据，不参与匹配、不阻断） */
  tcrNotes: string[]
}

/**
 * 由 BOM 装配为**部分规格列**加列名标签（如 `功率:oops`、`Isat:2A`），使字段身份直接决定字段、
 * 非法明确值停止而非降级为残余。仅这些角色会被加标签；其余规格列保持裸值（既有语义不变）。
 * 角色经 `resolveBomFieldRole` 复用既有列名别名表，不新建另一张全局表。
 */
const BOM_LABELED_CURRENT_DIM: ReadonlyMap<string, CurrentDimension> = new Map([
  ['current', 'effective'],
  ['ratedCurrent', 'rated'],
  ['saturationCurrent', 'saturation'],
  ['rmsCurrent', 'rms']
])

/**
 * BOM 规格列角色 → 统一图字段的**唯一**映射。
 *
 * `标签:值` 形态由既有 `bomLabeled` 原语消费；本表只声明「该列角色应落到哪个 SpecFieldName」，
 * 值合法性仍交给既有 `classifyToken` 判定，**不新增 grammar、不新增解析器**。
 * 电流/DCR/功率三族已有专用分支（维度语义不同），不在本表重复。
 */
const BOM_LABELED_SPEC_FIELD: ReadonlyMap<string, SpecFieldName> = new Map([
  ['value', 'value'],
  ['package', 'package'],
  ['tolerance', 'tolerance'],
  ['voltage', 'voltage'],
  ['dielectric', 'dielectric'],
  ['tcr', 'tcr'],
  ['temperature', 'temperature'],
  ['series', 'series']
])

// ═══════════════════════════════════════════
// 数值/文本同值判定（normalized equality，不做精度截断）
// ═══════════════════════════════════════════

function sameNumber(a: number, b: number): boolean {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false
  if (a === b) return true
  const scale = Math.max(Math.abs(a), Math.abs(b))
  return scale > 0 && Math.abs(a - b) / scale <= 1e-9
}

function sameText(a: string, b: string): boolean {
  return a.trim() === b.trim()
}

function readField(query: SearchQuery, field: SpecFieldName): FieldReader | null {
  switch (field) {
    case 'value': {
      if (query.value === undefined && query.unitlessValue === undefined) return null
      const value = query.value ?? query.unitlessValue ?? 0
      return {
        display: query.zeroOhm ? '0Ω' : String(value),
        sameAs: (scratch) =>
          scratch.value !== undefined
            ? sameNumber(value, scratch.value)
            : scratch.unitlessValue !== undefined && sameNumber(value, scratch.unitlessValue)
      }
    }
    case 'package':
      return query.package
        ? {
            display: query.package,
            sameAs: (scratch) =>
              !!scratch.package && normalizeSize(query.package!) === normalizeSize(scratch.package)
          }
        : null
    case 'tolerance':
      return query.tolerance
        ? {
            display: query.tolerance,
            sameAs: (scratch) =>
              !!scratch.tolerance && sameText(query.tolerance!, scratch.tolerance)
          }
        : null
    case 'power':
      return query.power !== undefined && query.power > 0
        ? {
            display: String(query.power),
            sameAs: (scratch) =>
              scratch.power !== undefined && sameNumber(query.power!, scratch.power)
          }
        : null
    case 'voltage':
      return query.voltage !== undefined && query.voltage > 0
        ? {
            display: `${query.voltage}V`,
            sameAs: (scratch) =>
              scratch.voltage !== undefined && sameNumber(query.voltage!, scratch.voltage)
          }
        : null
    case 'dielectric':
      return query.dielectric
        ? {
            display: query.dielectric,
            sameAs: (scratch) =>
              !!scratch.dielectric &&
              normalizeDielectricKey(query.dielectric!) ===
                normalizeDielectricKey(scratch.dielectric)
          }
        : null
    case 'dcr':
      return query.dcrLimit !== undefined && query.dcrLimit > 0
        ? {
            display: `${query.dcrLimit}Ω`,
            sameAs: (scratch) =>
              scratch.dcrLimit !== undefined && sameNumber(query.dcrLimit!, scratch.dcrLimit)
          }
        : null
    case 'series':
      return query.series
        ? {
            display: query.series,
            sameAs: (scratch) =>
              !!scratch.series &&
              normalizeSeriesToken(query.series!) === normalizeSeriesToken(scratch.series)
          }
        : null
    case 'temperature':
      return query.temperature
        ? {
            display: query.temperature.raw,
            sameAs: (scratch) => {
              const actual = query.temperature
              const next = scratch.temperature
              if (!actual || !next || actual.kind !== next.kind) return false
              return actual.kind === 'point' && next.kind === 'point'
                ? sameNumber(actual.value, next.value)
                : actual.kind === 'range' &&
                    next.kind === 'range' &&
                    sameNumber(actual.min, next.min) &&
                    sameNumber(actual.max, next.max)
            }
          }
        : null
    case 'tcr':
      return query.tcr
        ? {
            display: query.tcr.raw,
            sameAs: (scratch) => {
              const actual = query.tcr
              const next = scratch.tcr
              return (
                !!actual &&
                !!next &&
                actual.kind === 'value' &&
                next.kind === 'value' &&
                sameNumber(actual.upper, next.upper)
              )
            }
          }
        : null
    default:
      return null
  }
}

/**
 * 描述 token 行走：先到者优先（描述权威），同字段不同值记为冲突（停止，不任取）；
 * 相同值重复是重复证据；类别名/来源厂家词/有界属性被消费，不进入文本相关度；
 * 未知词保留为文本 token（冻结 §5.3）。
 */
export function walkDescription(
  category: PartCategory,
  tokens: readonly string[],
  registry: SeriesRegistry | null,
  allowBomLabels: boolean = false,
  fieldEvidence?: ReadonlyMap<number, { role: BomFieldRole; value: string }>,
  detectNegativeCore: boolean = false
): DescriptionWalk {
  const query = emptyQuery()
  const walk: DescriptionWalk = {
    query,
    fieldOrigins: [],
    conflicts: [],
    textTokens: [],
    attributes: [],
    sourceManufacturer: null,
    hasCoreValue: false,
    hasStructuredField: false,
    crossCategoryLabels: [],
    invalidFields: [],
    tcrNotes: []
  }
  let pendingCurrentDim: CurrentDimension | null = null
  let pendingTcr = false
  let pendingDcr = false
  let negativeCoreSeen = false
  let invalidCoreExpressionSeen = false

  const recordStructured = (field: SpecFieldName, display: string): void => {
    walk.fieldOrigins.push({ field, source: 'description', display })
    walk.hasStructuredField = true
    if (field === 'value') walk.hasCoreValue = true
  }

  const invalidField = (
    field: SpecFieldName,
    raw: string,
    detail = `${raw}：字段已出现但值缺失或格式无效，不能按缺失回退`
  ): void => {
    walk.invalidFields.push({ kind: 'INVALID_FIELD', field, detail })
  }

  const applyScalar = (
    field: SpecFieldName,
    display: string,
    scratch: SearchQuery,
    apply: () => void
  ): void => {
    const existing = readField(query, field)
    if (!existing) {
      apply()
      recordStructured(field, display)
    } else if (!existing.sameAs(scratch)) {
      walk.conflicts.push({ field, description: display, partNumber: existing.display })
    }
  }

  const applyDcr = (value: number, display: string): void => {
    applyScalar('dcr', display, { ...emptyQuery(), dcrLimit: value }, () => {
      query.dcrLimit = value
    })
  }

  const applyTcr = (raw: string): void => {
    // 电阻 TCR 暂不参与匹配资格/评分/推荐/默认填写。
    // 保留原文事实（首个可解析形式仍进入请求快照作依据），但绝不因 TCR 记非法字段，
    // 也不参与字段冲突判定——避免“TCR 不一致”变成新的隐性阻断。
    if (category === 'resistor') {
      if (!query.tcr) applyTcrRequest(query, raw)
      if (!walk.tcrNotes.includes(raw)) walk.tcrNotes.push(raw)
      return
    }
    const scratch = emptyQuery()
    applyTcrRequest(scratch, raw)
    if (scratch.tcr?.kind === 'unsupported') {
      invalidField('tcr', raw)
      return
    }
    applyScalar('tcr', raw, scratch, () => {
      query.tcr = scratch.tcr
    })
  }

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    // Underscore is legal inside source identifiers, but malformed fragments
    // in a category-led specification are not joined into a valid value.
    // The tokenizer preserves these spans so the field reader can reject them.
    const malformedField = malformedUnderscoreFieldOfToken(token)
    if (malformedField) {
      const field: SpecFieldName = malformedField
      invalidField(field, token, `${token}：字段含非法下划线分隔，不能拼接或按部分数值读取`)
      if (field === 'value') invalidCoreExpressionSeen = true
      continue
    }
    if (
      /(?:电阻|电阻器|电容|电感|resistor|capacitor|inductor|mlcc|cap|res|ind)[-−–—](?:$|[\s+\-−–—0-9])/i.test(
        token
      ) &&
      /[-−–—]/.test(token) &&
      !categoryDelimitedValue(token)
    ) {
      invalidField('value', token, token + '：品类标签分隔语法无效，不能提取部分核心值')
      invalidCoreExpressionSeen = true
      continue
    }
    if (
      (category !== 'resistor' && /^[-−–—－]?0+(?:\.0+)?[pnuµμmk]?[FH]$/i.test(token)) ||
      (category !== 'resistor' && /^[-−–—－]\d+(?:\.\d+)?[pnuµμmk]?[FH]$/i.test(token))
    ) {
      invalidField('value', token)
      invalidCoreExpressionSeen = true
      continue
    }

    const numericAtom = normalizeSpecAtomWidth(token) ?? token
    const resistorCore =
      category === 'resistor' && RE_RESISTOR_FORM_CORE.test(numericAtom)
        ? extractResistorSpec(numericAtom)
        : null
    const resistorOverflow = resistorCore !== null && !Number.isFinite(resistorCore.resistance)
    const genericCore = numericAtom.match(
      /^(\d+(?:\.\d+)?|Infinity|NaN)\s*(?:[pnuµμmk]?[FH]|[kKmM]?(?:Ω|ohm|R))$/i
    )
    if (
      resistorOverflow ||
      (genericCore &&
        (!Number.isFinite(Number(genericCore[1])) ||
          (category === 'mlcc' && !Number.isFinite(parseCapacitance(numericAtom))) ||
          (category === 'inductor' && !Number.isFinite(parseInductance(numericAtom)))))
    ) {
      invalidField('value', token, token + '：核心值必须是合法有限数值')
      invalidCoreExpressionSeen = true
      continue
    }
    // 已知 DCR 角色的 token（显式标签或电感上下文裸 mΩ）先按角色消费，
    // 不进入电阻负核心/非法 R 码分支；非法值由 DCR 分支保留原文并报 INVALID_FIELD(dcr)。
    const dcrRoleToken =
      pendingDcr ||
      hasDcrValueToken(token) ||
      (category === 'inductor' && isBareMilliohmLike(token))
    // 明确的负核心值不进入任何正值读取；保留原文与标签证据，给出既有 INVALID_FIELD
    // 诊断（仅建议文案）。结构化 BOM 列遵循字段角色。
    if (detectNegativeCore && !dcrRoleToken) {
      const negativeCore = negativeResistorCoreOfToken(token)
      if (negativeCore) {
        invalidField(
          'value',
          token,
          `${token}：输入含负阻值，疑似${negativeCore.suggestion}，请手动修改后重新提交`
        )
        negativeCoreSeen = true
        continue
      }
      // 明确非法 R 码 / 完整规格列重复连字符同样不进入正值读取，
      // 保留原文并给出既有 INVALID_FIELD；随后清除本次 core。
      const invalidCore = invalidResistorCoreOfToken(token)
      if (invalidCore) {
        invalidField('value', token, invalidCore.detail)
        invalidCoreExpressionSeen = true
        continue
      }
    }

    // current 四维（仅电感）：多词标签短语先于单词标签
    if (category === 'inductor') {
      if (pendingCurrentDim) {
        const dim = pendingCurrentDim
        pendingCurrentDim = null
        const amps = parseCurrentAmps(token)
        if (amps > 0) {
          applyCurrentRequest(query, dim, amps)
          recordStructured('current', token)
          continue
        }
        invalidField('current', `${dim} ${token}`)
      }
      const phrase = matchCurrentLabelPhrase(tokens, i)
      if (phrase) {
        pendingCurrentDim = phrase.dim
        i += phrase.span - 1
        continue
      }
      const label = currentDimensionLabel(token)
      if (label) {
        pendingCurrentDim = label
        continue
      }
      const labeled = token.match(/^([A-Za-z\u4e00-\u9fa5]+)\s*[:=]\s*(.+)$/)
      if (labeled) {
        const dim = currentDimensionLabel(labeled[1])
        if (dim) {
          const amps = parseCurrentAmps(labeled[2])
          if (amps > 0) {
            applyCurrentRequest(query, dim, amps)
            recordStructured('current', token)
          } else {
            invalidField('current', token)
          }
          continue
        }
      }
    }

    // DCR（有界）：标签+值同 token（`DCR:0.05Ω`）或标签与值分离（`DCR` `0.05Ω`）；
    // 仅电感定义 DCR capability，其他类别不得把 Ω 值当核心参数
    if (pendingDcr) {
      pendingDcr = false
      const dcr = dcrValueOfLabeled(token)
      if (category === 'inductor') {
        if (dcr > 0) applyDcr(dcr, token)
        else invalidField('dcr', `DCR ${token}`)
      } else {
        // 非适用类别：DCR 值只作未验证文本，不添电阻核心或 capability。
        walk.textTokens.push(token)
      }
      continue
    }
    if (category === 'inductor') {
      const direct = dcrValueOfToken(token)
      if (direct > 0) {
        applyDcr(direct, token)
        continue
      }
      const labeled = token.match(/^([^:=]+)[:=](.*)$/)
      if (labeled && DCR_LABELS.has(normalizeCategoryLookupKey(labeled[1]))) {
        invalidField('dcr', token)
        continue
      }
      if (hasDcrValueToken(token) || isBareMilliohmLike(token)) {
        invalidField('dcr', token)
        continue
      }
    }
    if (DCR_LABELS.has(normalizeCategoryLookupKey(token))) {
      pendingDcr = true
      continue
    }

    // BOM 规格列列名标签（`功率:…`／`Isat:…`／`DCR:…`）——字段身份由列名角色
    // 直接决定；非法明确值停止（不降级为残余）；不适用类别的角色按原 token 语义保留。
    const evidence = fieldEvidence?.get(i)
    // 自由描述仍支持既有标签语法；结构化列直接使用绑定的字段角色与值。
    const bomLabeled = evidence ? null : token.match(/^([^\s:：=]{1,12})[:：=](.*)$/)
    if (evidence || bomLabeled) {
      const role = evidence ? evidence.role : resolveBomFieldRole(bomLabeled![1])
      const labeledValue = evidence ? evidence.value : bomLabeled![2].trim()
      const dim = BOM_LABELED_CURRENT_DIM.get(role)
      if (dim) {
        const amps = labeledValue === '' ? 0 : parseCurrentAmps(labeledValue)
        if (category === 'inductor' && amps > 0) {
          applyCurrentRequest(query, dim, amps)
          recordStructured('current', token)
        } else if (category === 'inductor') {
          invalidField('current', token)
        } else {
          walk.textTokens.push(token)
        }
        continue
      }
      if (role === 'dcr') {
        const dcr = labeledValue === '' ? 0 : dcrValueOfLabeled(labeledValue)
        if (category === 'inductor' && dcr > 0) applyDcr(dcr, token)
        else if (category === 'inductor') invalidField('dcr', token)
        else walk.textTokens.push(token)
        continue
      }
      if (role === 'power') {
        const power = labeledValue === '' ? 0 : parsePower(labeledValue)
        if (category === 'resistor' && power > 0) {
          applyScalar('power', token, { ...emptyQuery(), power }, () => {
            query.power = power
          })
        } else if (category === 'resistor') {
          invalidField('power', token)
        } else {
          walk.textTokens.push(token)
        }
        continue
      }
      // BOM 装配现在为**全部**已登记规格列保留角色标签。
      // 这里用既有字段原语校验标签值：字段身份必须与列一致，值必须能解析为该类别该字段。
      // 合法 → 正常建模（同值重复=补充证据，异值=字段冲突）；非法/身份不符 → INVALID_FIELD
      // 停止该行规格匹配并保留原文证据，**不**降级为残余文本放过。
      if (allowBomLabels && role === 'category') {
        const labeledCategory = matchCategoryName(labeledValue)
        if (labeledCategory !== category) walk.crossCategoryLabels.push(token)
        continue
      }
      if ((allowBomLabels || category === 'resistor') && role === 'tcr') {
        // 电阻 TCR 字段标签（含无法数值化的值）同样只保留依据、不阻断
        if (category === 'resistor' || parseTcrRequest(labeledValue)) applyTcr(labeledValue)
        else invalidField('tcr', token)
        continue
      }
      if (allowBomLabels && role === 'temperature') {
        const temperature = parseTemperatureRequest(labeledValue)
        if (temperature) {
          applyScalar('temperature', token, { ...emptyQuery(), temperature }, () => {
            query.temperature = temperature
          })
        } else invalidField('temperature', token)
        continue
      }
      const labeledSpecField = allowBomLabels ? BOM_LABELED_SPEC_FIELD.get(role) : undefined
      if (labeledSpecField) {
        if (
          category === 'inductor' &&
          labeledSpecField === 'package' &&
          /\s*mm\s*$/i.test(labeledValue)
        ) {
          const footprint = labeledValue.trim().replace(/\s*mm\s*$/i, '')
          if ((footprint.match(/[×x*]/gi) ?? []).length !== 1) {
            invalidField('package', token)
            continue
          }
          const packageScratch = emptyQuery()
          const packageClass = classifyToken(category, footprint, packageScratch, registry, {
            allowBareUnitlessValue: true
          })
          if (packageClass?.field !== 'package' || !packageScratch.package) {
            invalidField('package', token)
            continue
          }
          const existingPackage = readField(query, 'package')
          if (!existingPackage) query.package = labeledValue.trim()
          else if (!existingPackage.sameAs({ ...emptyQuery(), package: labeledValue.trim() })) {
            walk.conflicts.push({
              field: 'package',
              description: token,
              partNumber: existingPackage.display
            })
          }
          recordStructured('package', token)
          continue
        }
        const labeledScratch = emptyQuery()
        const labeledClass = classifyToken(category, labeledValue, labeledScratch, registry, {
          allowBareUnitlessValue: true
        })
        if (!labeledClass || labeledClass.field !== labeledSpecField) {
          invalidField(labeledSpecField, token)
          continue
        }
        const labeledExisting = readField(query, labeledSpecField)
        if (!labeledExisting) {
          classifyToken(category, labeledValue, query, registry, {
            allowBareUnitlessValue: true
          })
          recordStructured(labeledSpecField, token)
        } else if (!labeledExisting.sameAs(labeledScratch)) {
          walk.conflicts.push({
            field: labeledSpecField,
            description: token,
            partNumber: labeledExisting.display
          })
        }
        continue
      }
    }

    // 尺寸表达式不是阻值（冻结 §2.4 角色分离）：保留 raw，按文本 token 处理
    if (category === 'resistor' && SIZE_FORM.test(token)) {
      walk.textTokens.push(token)
      continue
    }

    // 介质代码是 MLCC 结构证据：不得按其他类别的阻值/R 码解释
    const dielectricScratch = emptyQuery()
    if (
      category !== 'mlcc' &&
      classifyToken('mlcc', token, dielectricScratch, null, { allowBareUnitlessValue: false })
        ?.field === 'dielectric'
    ) {
      walk.crossCategoryLabels.push(token)
      continue
    }

    // TCR 标签 + 值
    if (isTcrLabel(token)) {
      pendingTcr = true
      continue
    }
    if (pendingTcr) {
      pendingTcr = false
      if (category !== 'resistor' || !isResistorSpecAfterTcr(token)) {
        applyTcr(token)
        continue
      }
      // 标签缺值不阻断，但其后的真实功率/封装/温度及非法值不能丢失。
      applyTcr('TCR')
    }
    // TCR 自描述形式（±N ppm/℃；含 ppm 但不可数值化由标签路径记 unsupported）
    if (parseTcrRequest(token)) {
      applyTcr(token)
      continue
    }
    // 温度（§4.2）：单值 = operating point；范围 = required operating range
    const temperature = parseTemperatureRequest(token)
    if (temperature) {
      applyScalar('temperature', token, { ...emptyQuery(), temperature }, () => {
        query.temperature = temperature
      })
      continue
    }

    // 类别名同义词：同类冗余消费；跨类标签是显式冲突（不静默消失）
    const named = matchCategoryName(token)
    if (named) {
      if (named !== category) walk.crossCategoryLabels.push(token)
      continue
    }

    // 来源厂家词（不限制目标候选，不参与文本相关度）
    if (isKnownSourceWord(token)) {
      walk.sourceManufacturer ??= { raw: token, id: sourceManufacturerWord(token) }
      continue
    }

    // 有界已识别属性（未建模 → 恒“未验证”）
    const attribute = recognizeAttribute(token)
    if (attribute) {
      walk.attributes.push({ key: attribute, raw: token })
      continue
    }

    // 规格 token：先在 scratch 上判定字段与值，再决定应用/重复/冲突
    const scratch = emptyQuery()
    const cls: TokenClassification | null = classifyToken(category, token, scratch, registry, {
      allowBareUnitlessValue: true
    })
    if (!cls) {
      // 仅识别已出现的既有字段单位，不把非法值当缺失后用 PN 补齐。
      // 容差单位含全角 `％`；Ω 符号是明确的阻值单位标记，
      // 携带它却无法解析记非法阻值；ASCII `ohm` 后缀也见于英文词/厂家写法
      // （如 `Uinohm`），仅在同时携带数字（数值形态）时才记非法，不误伤附加词。
      if (token.includes('%') || token.includes('％')) invalidField('tolerance', token)
      else if (category === 'resistor' && /(?:Ω|\d.*ohms?)$/i.test(token))
        invalidField('value', token)
      else if (category === 'resistor' && /\d.*W$/i.test(token)) invalidField('power', token)
      walk.textTokens.push(token)
      continue
    }
    if (cls.field === 'current') {
      // 四维电流：直接应用，同维度冲突由既有 mergeCurrentRequest 记录请求错误
      classifyToken(category, token, query, registry, { allowBareUnitlessValue: true })
      recordStructured('current', token)
      continue
    }
    if (cls.field === 'category') {
      // 同类类别标签冗余消费（跨类标签已在前面记录并停止）
      continue
    }
    const field: SpecFieldName = cls.field
    const existing = readField(query, field)
    if (!existing) {
      classifyToken(category, token, query, registry, { allowBareUnitlessValue: true })
      recordStructured(field, token)
      continue
    }
    if (existing.sameAs(scratch)) {
      // 相同值重复 = 重复证据，不冲突
      continue
    }
    walk.conflicts.push({ field, description: token, partNumber: existing.display })
  }
  if (pendingCurrentDim) invalidField('current', pendingCurrentDim)
  if (pendingDcr && category === 'inductor') invalidField('dcr', 'DCR')
  // 电阻的 TCR 缺值只是“未参与”的依据，不构成阻断
  if (pendingTcr) {
    if (category === 'resistor') {
      if (!walk.tcrNotes.includes('TCR')) walk.tcrNotes.push('TCR')
    } else {
      invalidField('tcr', 'TCR')
    }
  }
  // 同行已有合法核心也不能遮蔽明确非法核心（负值/多小数 R 码/重复分隔符歧义）：
  // 清除本次核心及 value 来源，让既有 evaluator missingCore 门禁阻断候选。
  if (negativeCoreSeen || invalidCoreExpressionSeen) {
    query.value = undefined
    query.unitlessValue = undefined
    walk.hasCoreValue = false
    walk.fieldOrigins = walk.fieldOrigins.filter((origin) => origin.field !== 'value')
  }
  return walk
}
