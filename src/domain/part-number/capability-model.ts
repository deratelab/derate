/**
 * capability 模型（`PART_NUMBER_MATCH_RECOMMENDATION_IMPLEMENTATION`）。
 *
 * 长期契约：docs/architecture.md#candidate-contract
 * - Inductor current：`effectiveCurrentLimit` / `ratedCurrent` / `saturationCurrent` / `rmsCurrent`
 *   四维字段不得互相替代或回填；
 * - Temperature：单值 = required operating point，范围 = required operating range；
 *   候选只有单值/测试温度/无法确认语义的字段时按 unknown 处理；
 * - TCR：`±N ppm/℃` 与可解析非对称范围按上限归一化；厂商等级码/复合温区等产生
 *   `UNSUPPORTED_TCR_FORMAT`。
 *
 * 边界：候选侧只读取**语义可证明的字段名**；字段缺失一律按 unknown/未提供处理，
 * 不派生、不回填、不补造数据（缺失不是 blocker，规则冻结为 `reference / actual=unknown`）。
 */
import type { PartDatabaseEntry } from './types'
import type { ReferenceReason } from './types'
import { normalizeQueryTokens } from './query-tokens'
import { parseCurrent } from '@/shared/units'

/** current 请求维度（四维固定，不得互相替代） */
export type CurrentDimension = 'effective' | 'rated' | 'saturation' | 'rms'

/** current 请求（每个维度独立；未输入为 undefined） */
export interface CurrentRequest {
  effective?: number
  rated?: number
  saturation?: number
  rms?: number
}

/** 温度请求：单值 = operating point；范围 = required operating range */
export type TemperatureRequest =
  | { kind: 'point'; value: number; raw: string }
  | { kind: 'range'; min: number; max: number; raw: string }

/** TCR 请求/候选：可解析上限值，或无法数值化的形式 */
export type TcrValue =
  | { kind: 'value'; upper: number; raw: string }
  | { kind: 'unsupported'; raw: string; code: 'UNSUPPORTED_TCR_FORMAT' }

/** 请求侧错误（终止候选判定，不返回正常候选） */
export interface RequestError {
  code:
    | 'UNSUPPORTED_TCR_FORMAT'
    | 'CURRENT_DIMENSION_CONFLICT'
    /** B 卡：同一请求出现多个不同电压值 → 拒绝本次查询（不取首/末值） */
    | 'VOLTAGE_CONFLICT'
    /** B 卡：形似电压但不支持该格式 → 显式诊断，不当作未输入或自由关键词 */
    | 'UNSUPPORTED_VOLTAGE_FORMAT'
    /** B 卡：查询内的类别标签与已声明类别冲突（类别是 hard structural constraint） */
    | 'CATEGORY_LABEL_CONFLICT'
  field: string
  raw: string
}

/** 请求维度 → 展示/原因字段名 */
export const CURRENT_FIELD_BY_DIMENSION: Record<CurrentDimension, string> = {
  effective: 'effectiveCurrentLimit',
  rated: 'ratedCurrent',
  saturation: 'saturationCurrent',
  rms: 'rmsCurrent'
}

/**
 * current 标签 → 维度（严格等于 docs/architecture.md#candidate-contract 已批准输入）：
 * - 无修饰 `current` / 裸电流值 → `effectiveCurrentLimit`（裸值由 classifyToken 处理）；
 * - `Irated` / `rated current` / `额定电流` → `ratedCurrent`；
 * - `Isat` / `saturation current` / `饱和电流` → `saturationCurrent`；
 * - `Irms` / `heat rating current` / `温升电流` → `rmsCurrent`。
 *
 * 未冻结的短标签（`rated`、`额定`、`saturation`、`饱和`、`温升` 等）**不得**被解释为对应维度，
 * 也不得据此推导 capability（REWORK 收敛项）。
 */
const CURRENT_LABELS: ReadonlyArray<[CurrentDimension, readonly string[]]> = [
  ['rated', ['irated', 'ratedcurrent', '额定电流']],
  ['saturation', ['isat', 'saturationcurrent', '饱和电流']],
  ['rms', ['irms', 'heatratingcurrent', '温升电流']],
  ['effective', ['current', '电流']]
]

/** 候选 TCR 字段名（语义可证明：明确为温度系数/电阻温度系数） */
const CANDIDATE_TCR_FIELDS: readonly string[] = ['tcr', 'temperatureCoefficient']

/** 候选 operating range 字段名（语义可证明为工作温度范围；单值/测试温度字段不得推断） */
const CANDIDATE_TEMPERATURE_FIELDS: readonly string[] = [
  'operatingTemperature',
  'operatingTemperatureRange'
]

const TEMPERATURE_UNIT = '(?:℃|°C|C)'
const TEMPERATURE_POINT = new RegExp(`^\\s*([-+]?\\d+(?:\\.\\d+)?)\\s*${TEMPERATURE_UNIT}\\s*$`)
const TEMPERATURE_RANGE = new RegExp(
  `^\\s*([-+]?\\d+(?:\\.\\d+)?)\\s*(?:~|～|至)\\s*([-+]?\\d+(?:\\.\\d+)?)\\s*${TEMPERATURE_UNIT}\\s*$`
)
/**
 * TCR 已批准数值形式（严格等于 docs/architecture.md#candidate-contract 已批准格式）：
 * - `±N ppm/℃`（对称，按绝对值上限比较）；
 * - 可明确解析的非对称数值范围 `a~b ppm/℃`（归一化为 `max(abs(a), abs(b))`）。
 *
 * 未冻结形式（裸 `N ppm`、`+N ppm`、缺 `/℃` 单位、`ppm/K` 等）**不得**被解释为有效 capability：
 * 含 `ppm` 但不匹配上述格式时按 `UNSUPPORTED_TCR_FORMAT` 处理（见 `parseTcrRequest`）。
 * 单位符号 `℃` 与 `°C` 视为同一单位的等价写法。
 */
const TCR_UNIT = '(?:℃|°C)'
const TCR_SYMMETRIC = new RegExp(`^\\s*±\\s*(\\d+(?:\\.\\d+)?)\\s*ppm\\s*\\/\\s*${TCR_UNIT}\\s*$`)
const TCR_RANGE = new RegExp(
  `^\\s*([-+]?\\d+(?:\\.\\d+)?)\\s*(?:~|～|至)\\s*([-+]?\\d+(?:\\.\\d+)?)\\s*ppm\\s*\\/\\s*${TCR_UNIT}\\s*$`
)

/** 数值 token → 安培（委托唯一电流解析实现，支持 uA/µA/μA/mA/A） */
export function parseCurrentAmps(text: string): number {
  return parseCurrent(text)
}

/** 归一化标签（去空格/下划线/连字符/冒号、小写） */
function normalizeLabel(text: string): string {
  return text.replace(/[\s_\-:：=]/g, '').toLowerCase()
}

/**
 * current 标签识别：命中返回维度，未命中返回 null。
 * 支持单 token（`Irated`、`额定电流`、`Isat:1A` 的标签部分）与短语（由调用方拼接相邻 token）。
 */
export function currentDimensionLabel(text: string): CurrentDimension | null {
  const key = normalizeLabel(text)
  if (!key) return null
  for (const [dim, aliases] of CURRENT_LABELS) {
    if (aliases.includes(key)) return dim
  }
  return null
}

/** TCR 标签（用于「标签 + 值」形式：`TCR M`、`温度系数 M`） */
const TCR_LABELS: readonly string[] = ['tcr', 'temperaturecoefficient', '温度系数', '电阻温度系数']

/**
 * 多词电流标签短语（`rated current` / `saturation current` / `heat rating current`）：
 * 相邻 token 拼接后**最长优先**匹配（3 词先于 2 词），返回维度与占用的 token 数。
 */
export function matchCurrentLabelPhrase(
  tokens: readonly string[],
  index: number
): { dim: CurrentDimension; span: number } | null {
  for (let span = 3; span >= 2; span--) {
    if (index + span > tokens.length) continue
    const dim = currentDimensionLabel(tokens.slice(index, index + span).join(' '))
    if (dim) return { dim, span }
  }
  return null
}

/** 是否为 TCR 标签 token */
export function isTcrLabel(text: string): boolean {
  return TCR_LABELS.includes(normalizeLabel(text))
}

/** 已输入的电流请求与既有标签区间（用于同维度冲突检测） */
function readDimension(current: CurrentRequest, dim: CurrentDimension): number | undefined {
  return current[dim]
}

/**
 * 写入电流请求：同一维度出现互相冲突的多个要求 → 返回冲突错误（调用方停止判定），不任取其一。
 */
export function mergeCurrentRequest(
  current: CurrentRequest,
  dim: CurrentDimension,
  value: number
): RequestError | null {
  const existing = readDimension(current, dim)
  if (existing !== undefined && Math.abs(existing - value) > 1e-12) {
    return {
      code: 'CURRENT_DIMENSION_CONFLICT',
      field: CURRENT_FIELD_BY_DIMENSION[dim],
      raw: `${existing}A / ${value}A`
    }
  }
  current[dim] = value
  return null
}

/**
 * current 标签 token：`Irated`、`额定电流`、`Isat:1A`、`Irms=1.5A`（标签 + 值同 token）。
 *
 * 与 `parseSearchQuery` 的 current 分支共用：整段文本解析与单字段（表单「电流」）解析都走本函数，
 * 不另立一套标签规则。
 */
export function parseCurrentLabelToken(
  token: string
): { dim: CurrentDimension; value?: number } | null {
  const label = currentDimensionLabel(token)
  if (label) return { dim: label }
  const match = token.match(/^([A-Za-z\u4e00-\u9fa5]+)\s*[:=]\s*(.+)$/)
  if (!match) return null
  const dim = currentDimensionLabel(match[1])
  if (!dim) return null
  const value = parseCurrentAmps(match[2])
  return { dim, value: value > 0 ? value : undefined }
}

/** 电流字段解析结果：四维请求（无电流 token 时缺省）+ 同维冲突错误（不静默丢弃） */
export interface CurrentFieldParse {
  current?: CurrentRequest
  errors: RequestError[]
}

/** 电流数值 token 边界，字段与自由文本分类共用。 */
export const CURRENT_VALUE = /^\d+(?:\.\d+)?\s*(?:u|\u00b5|\u03bc|m)?A$/i

export interface CurrentTokenState {
  pending: CurrentDimension | null
}

/** 消费标签或待定维度值；返回占用 token 数，0 表示交回原调用方继续分类。 */
export function consumeCurrentLabel(
  tokens: readonly string[],
  index: number,
  state: CurrentTokenState,
  apply: (dim: CurrentDimension, value: number) => void,
  invalid?: (raw: string) => void
): number {
  const token = tokens[index]
  if (state.pending) {
    const dim = state.pending
    state.pending = null
    const amps = parseCurrentAmps(token)
    if (amps > 0) {
      apply(dim, amps)
      return 1
    }
    invalid?.(dim + ' ' + token)
  }
  const phrase = matchCurrentLabelPhrase(tokens, index)
  if (phrase) {
    state.pending = phrase.dim
    return phrase.span
  }
  const label = parseCurrentLabelToken(tokens[index])
  if (label) {
    if (label.value !== undefined) {
      apply(label.dim, label.value)
      state.pending = null
    } else if (invalid && /[:=]/.test(token)) invalid(token)
    else {
      state.pending = label.dim
    }
    return 1
  }
  return 0
}

/**
 * 电流字段（表单单个「电流」输入）→ 四维请求。
 *
 * 与 `parseSearchQuery` 的 current 分支**同一规则**：标签短语 → 标签 token → 待定维度取值 →
 * 无标签裸电流 → `effective`。只解析该字段自身文本，不把封装/精度/其它字段内容当电流；
 * 同维冲突按既有 `CURRENT_DIMENSION_CONFLICT` 返回错误（调用方与 requestErrors 一样终止判定）。
 */
export function parseCurrentField(text: string): CurrentFieldParse {
  const errors: RequestError[] = []
  const current: CurrentRequest = {}
  const tokens = normalizeQueryTokens(text)
  const state: CurrentTokenState = { pending: null }
  const apply = (dim: CurrentDimension, value: number) => {
    const error = mergeCurrentRequest(current, dim, value)
    if (error) errors.push(error)
  }
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]
    const span = consumeCurrentLabel(tokens, i, state, apply)
    if (span) {
      i += span - 1
      continue
    }
    const amps = CURRENT_VALUE.test(token) ? parseCurrentAmps(token) : 0
    if (amps > 0) {
      apply('effective', amps)
    }
  }
  return {
    current: Object.keys(current).length > 0 ? current : undefined,
    errors
  }
}

/** 温度请求解析：单值 → point；`a~b℃` → range；无法归一化 → null */
export function parseTemperatureRequest(raw: string): TemperatureRequest | null {
  const text = raw.trim()
  if (!text) return null
  const range = text.match(TEMPERATURE_RANGE)
  if (range) {
    const min = parseFloat(range[1])
    const max = parseFloat(range[2])
    if (Number.isFinite(min) && Number.isFinite(max)) {
      return { kind: 'range', min: Math.min(min, max), max: Math.max(min, max), raw: text }
    }
  }
  const point = text.match(TEMPERATURE_POINT)
  if (point) {
    const value = parseFloat(point[1])
    if (Number.isFinite(value)) return { kind: 'point', value, raw: text }
  }
  return null
}

/**
 * TCR 解析：
 * - 可数值化（±N / 裸 N / 非对称范围）→ `{kind:'value', upper}`（范围取 `max(abs(lower), abs(upper))`）；
 * - 出现 ppm 但无法数值化（厂商等级码、复合温区等）→ `{kind:'unsupported'}` 并保留原始值；
 * - 完全不含 TCR 语义 → null。
 */
export function parseTcrRequest(raw: string): TcrValue | null {
  const text = raw.trim()
  if (!text) return null
  const range = text.match(TCR_RANGE)
  if (range) {
    const lower = parseFloat(range[1])
    const upper = parseFloat(range[2])
    if (Number.isFinite(lower) && Number.isFinite(upper)) {
      return { kind: 'value', upper: Math.max(Math.abs(lower), Math.abs(upper)), raw: text }
    }
  }
  const symmetric = text.match(TCR_SYMMETRIC)
  if (symmetric) {
    return { kind: 'value', upper: parseFloat(symmetric[1]), raw: text }
  }
  if (/ppm/i.test(text)) return { kind: 'unsupported', raw: text, code: 'UNSUPPORTED_TCR_FORMAT' }
  return null
}

/** 带标签的 TCR 值（`TCR: M`）：无法解析时按 unsupported 处理并保留原始值 */
export function tcrFromLabeledValue(value: string): TcrValue {
  const parsed = parseTcrRequest(value)
  if (parsed) return parsed
  return { kind: 'unsupported', raw: value.trim(), code: 'UNSUPPORTED_TCR_FORMAT' }
}

/** 请求侧 TCR 判定结果 */
export type TcrRequestOutcome = { ok: true; tcr?: TcrValue } | { ok: false; error: RequestError }

/** 请求侧 TCR：unsupported 形式终止候选判定（§4.3） */
export function acceptTcrRequest(raw: string, value: TcrValue): TcrRequestOutcome {
  if (value.kind === 'unsupported') {
    return { ok: false, error: { code: 'UNSUPPORTED_TCR_FORMAT', field: 'tcr', raw } }
  }
  return { ok: true, tcr: value }
}

// ═══════════════════════════════════════════
// 候选侧（只读可信字段名；缺失 → unknown，不派生/不回填/不补造）
// ═══════════════════════════════════════════

/** 候选电流数据（仅可信字段；未标注为 undefined） */
export interface CandidateCurrents {
  rated?: number
  saturation?: number
  rms?: number
}

/** 读取候选 label/current 字段（不派生 effective） */
export function candidateCurrents(entry: PartDatabaseEntry): CandidateCurrents {
  if (entry.numeric)
    return {
      rated: entry.numeric.ratedCurrentA,
      saturation: entry.numeric.saturationCurrentA,
      rms: entry.numeric.rmsCurrentA
    }
  const specs = entry.specs ?? {}
  const read = (keys: readonly string[]): number | undefined => {
    for (const key of keys) {
      const raw = specs[key]
      if (raw === undefined) continue
      const value = parseCurrentAmps(raw)
      if (value > 0) return value
    }
    return undefined
  }
  return {
    rated: read(['ratedCurrent', 'rated current']),
    saturation: read(['saturationCurrent', 'isat']),
    rms: read(['rmsCurrent', 'irms'])
  }
}

/**
 * `effectiveCurrentLimit` 求值（§4.1，派生结果不得写回任何来源字段）：
 * - Isat 与 Irms **同时存在且可比较** → 取较小值；
 * - 仅存在 Isat 或仅存在 Irms → 无法证明另一限制维度 → unknown；
 * - **仅存在 `ratedCurrent` → unknown（不产出 effective）**；
 * - 均缺失 → unknown。
 *
 * 「仅存在 ratedCurrent 时使用 rated」的旧 fallback 已按
 * `PART_NUMBER_INDUCTOR_CURRENT_MAPPING_RULES` §8.2 移除：docs/architecture.md#candidate-contract 所说的
 * 「**可信** ratedCurrent」需要「原厂独立列 + 原厂声明的角色(能力下界) + 测试条件」三项前提，
 * 当前 schema 无法在运行期判定这些前提，故**默认不信任**——单个可解析数字不再自动成为
 * 可信 effective limit。`ratedCurrent` 仍可服务于**显式** `Irated` 维度请求。
 */
export function resolveEffectiveCurrentLimit(currents: CandidateCurrents): number | undefined {
  const { saturation, rms } = currents
  if (saturation === undefined || rms === undefined) return undefined
  return Math.min(saturation, rms)
}

/** 候选 operating range（仅语义可证明字段名且必须为范围形式；单值/测试温度 → null = unknown） */
export function candidateTemperatureRange(
  entry: PartDatabaseEntry
): { min: number; max: number; raw: string } | null {
  const specs = entry.specs ?? {}
  for (const key of CANDIDATE_TEMPERATURE_FIELDS) {
    const raw = specs[key]
    if (raw === undefined) continue
    const parsed = parseTemperatureRequest(raw)
    if (parsed?.kind === 'range') return { min: parsed.min, max: parsed.max, raw: parsed.raw }
  }
  return null
}

/** 候选 TCR（缺字段 → null = unknown；存在但无法数值化 → unsupported 并保留原始值） */
export function candidateTcr(entry: PartDatabaseEntry): TcrValue | null {
  const specs = entry.specs ?? {}
  for (const key of CANDIDATE_TCR_FIELDS) {
    const raw = specs[key]
    if (raw === undefined) continue
    return (
      parseTcrRequest(raw) ?? {
        kind: 'unsupported',
        raw: raw.trim(),
        code: 'UNSUPPORTED_TCR_FORMAT'
      }
    )
  }
  return null
}

// ═══════════════════════════════════════════
// capability 判定（返回不兼容原因；null = 满足）
// ═══════════════════════════════════════════

/** current 单维度判定 */
export function evaluateCurrentDimension(
  dim: CurrentDimension,
  required: number,
  currents: CandidateCurrents
): ReferenceReason | null {
  const field = CURRENT_FIELD_BY_DIMENSION[dim]
  const requiredText = `${required}A`
  const actual =
    dim === 'effective'
      ? resolveEffectiveCurrentLimit(currents)
      : dim === 'rated'
        ? currents.rated
        : dim === 'saturation'
          ? currents.saturation
          : currents.rms
  if (actual === undefined) {
    return { field, actual: 'unknown', required: requiredText, text: 'current unknown' }
  }
  if (actual < required) {
    return { field, actual: `${actual}A`, required: requiredText, text: 'current < required' }
  }
  return null
}

/** temperature 判定（单点包含边界；范围须完整覆盖，两端含边界） */
export function evaluateTemperature(
  request: TemperatureRequest,
  candidate: { min: number; max: number; raw: string } | null
): ReferenceReason | null {
  if (!candidate) {
    return {
      field: 'temperature',
      actual: 'unknown',
      required: request.raw,
      text: 'temperature unknown'
    }
  }
  if (request.kind === 'point') {
    if (request.value >= candidate.min && request.value <= candidate.max) return null
    return {
      field: 'temperature',
      actual: candidate.raw,
      required: request.raw,
      text: 'temperature point outside range'
    }
  }
  if (candidate.min <= request.min && candidate.max >= request.max) return null
  return {
    field: 'temperature',
    actual: candidate.raw,
    required: request.raw,
    text: 'temperature range not covered'
  }
}

/** TCR 判定（候选 unsupported 与 unknown 明确区分） */
export function evaluateTcr(request: TcrValue, candidate: TcrValue | null): ReferenceReason | null {
  const required = request.raw
  if (!candidate) {
    return { field: 'tcr', actual: 'unknown', required, text: 'tcr unknown' }
  }
  if (candidate.kind === 'unsupported') {
    return {
      field: 'tcr',
      actual: candidate.raw,
      required,
      text: 'tcr unsupported format',
      code: 'UNSUPPORTED_TCR_FORMAT'
    }
  }
  if (request.kind === 'unsupported') {
    return {
      field: 'tcr',
      actual: candidate.raw,
      required,
      text: 'tcr unsupported format',
      code: 'UNSUPPORTED_TCR_FORMAT'
    }
  }
  if (candidate.upper > request.upper) {
    return { field: 'tcr', actual: candidate.raw, required, text: 'tcr > required' }
  }
  return null
}
