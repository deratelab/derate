/**
 * 电路计算器 ↔ 电子物料选型 双向内存联动交接服务（应用级一次性内存状态）。
 *
 * 硬边界：
 * - 全程不写粘性 URL query、不写 localStorage、不污染「最近查询」与「选型结果」；
 * - 正向交接令牌仅消费一次（`consumed` 置 true 后切 Tab / 跳设置返回 / 前进后退绝不重复触发）；
 * - 反向参数提取坚持数据诚实与严格局部合并：缺失字段保持 `undefined` 并显式列出，绝不填 0 或猜测；
 * - 真实保留候选的来源与三态信任（`catalog-verified` / `unverified` / `history-only`），绝不将草稿或规则候选伪装为原厂核验。
 */
import { shallowRef, type ShallowRef } from 'vue'
import { isNavigationFailure } from 'vue-router'
import type { BusinessDecision } from '@/features/materials/part-number/candidate-evaluation'
import { getCatalogApplication, hasNativeCatalog } from '@/features/catalog'
import { hydrateCurrentCatalogFact } from '@/features/catalog/read'
import {
  hasVerifiedLocalCatalogFact,
  ruleCatalogKey
} from '@/features/catalog-records/local-catalog-projection'
import {
  type CatalogCustomParameter,
  type LocalCatalogDetail,
  type LocalCatalogItem
} from '@/features/catalog-records/local-catalog'
import {
  CURRENT_VALUE,
  canonicalManufacturerName,
  extractResistorSpec,
  inductorDcrWarning,
  parseCurrentAmps,
  readInductorDcr,
  supportsPassiveLinkage
} from '@/domain/part-number'
import {
  parseCapacitance,
  parseCurrent,
  parseDcr,
  parseDcrValue,
  parseInductance,
  parsePower,
  parseVoltage
} from '@/shared/units'
import { buildEntrySummary } from '@/features/materials/part-number/part-summary'
import type { CalculatorLinkageFormFields } from './calculator-linkage-contract'

export type CalculatorId =
  | 'buck-calculator'
  | 'boost-calculator'
  | 'lc-filter-calculator'
  | 'rc-snubber-calculator'
  | 'ripple-estimator'
  | 'class-d-lc-filter'
  | 'ldo-calculator'
  | 'resistor-network-calculator'

export type CalculatorLinkageErrorCode = 'unsupported-passive-candidate' | 'slot-category-mismatch'
export class CalculatorLinkageError extends Error {
  constructor(readonly code: CalculatorLinkageErrorCode) {
    super(code)
  }
}

export type LinkagePassiveCategory = 'resistor' | 'mlcc' | 'inductor'
export type LinkageTrustState = 'catalog-verified' | 'unverified' | 'history-only'
export type LinkageTopology = 'buck' | 'boost'
export type LinkageSubmode = 'design' | 'ripple'

export interface LinkageSourceContext {
  topology?: LinkageTopology
  submode?: LinkageSubmode
}

export type ReverseSlotFieldKey =
  | 'resistance'
  | 'tolerance'
  | 'power'
  | 'capacitance'
  | 'esr'
  | 'voltage'
  | 'dielectric'
  | 'inductance'
  | 'dcr'
  | 'isat'
  | 'irms'

const FIELD_LABELS: Readonly<Record<ReverseSlotFieldKey, string>> = {
  resistance: '阻值 R',
  tolerance: '精度',
  power: '额定功率',
  capacitance: '容值 C',
  esr: 'ESR',
  voltage: '额定耐压',
  dielectric: '介质',
  inductance: '感值 L',
  dcr: 'DCR',
  isat: '饱和电流 Isat',
  irms: '温升电流 Irms'
}

/** 反向带回计算器的局部电性参数补丁（缺失字段严格为 undefined） */
export interface ReversePassivePatch {
  category: LinkagePassiveCategory
  resistanceOhm?: number
  tolerance?: string
  ratedPowerW?: number
  capacitanceF?: number
  esrOhm?: number
  ratedVoltageV?: number
  dielectric?: string
  inductanceH?: number
  dcrOhm?: number
  saturationCurrentA?: number
  rmsCurrentA?: number
  ratedCurrentA?: number
}

/** 槽位绑定的器件来源、信任与字段带入审计记录 */
export type BoundCalculatorSourceKind =
  | 'verified'
  | 'history'
  | 'catalog-embedded'
  | 'catalog-local'
  | 'rule-generated'
  | 'rule-parsed'
  | 'bundled-unverified'
  | 'manual-unverified'
  | 'unknown'

export interface BoundCalculatorPart {
  partNumber: string
  manufacturer: string
  category: LinkagePassiveCategory
  trust: LinkageTrustState
  sourceLabel: string
  sourceKind?: BoundCalculatorSourceKind
  appliedFields: string[]
  referenceFields: string[]
  missingFields: string[]
  appliedFieldKeys?: ReverseSlotFieldKey[]
  referenceFieldKeys?: ReverseSlotFieldKey[]
  missingFieldKeys?: ReverseSlotFieldKey[]
  summary: string
  dcrWarning?: 'zero-applied' | 'zero-reference' | 'invalid-dcr'
}

/** 正向（计算器 → 选型页）交接会话 */
export interface CalculatorLinkageSession {
  readonly id: string
  readonly calculatorId: CalculatorId
  readonly calculatorName: string
  readonly calculatorRoute: string
  readonly sourceTopology?: LinkageTopology
  readonly sourceSubmode?: LinkageSubmode
  readonly slotKey: string
  readonly slotLabel: string
  readonly category: LinkagePassiveCategory
  /** 结构化预填至规格草稿的字段 */
  readonly formFields: Partial<CalculatorLinkageFormFields>
  /** 槽位关注的反向回填电性字段列表，用于计算已带入/缺失提示 */
  readonly expectedReverseFields: readonly ReverseSlotFieldKey[]
  readonly summaryNote: string
  readonly advisoryNote?: string
  /** 一次性预填与自动查询消费标记 */
  consumed: boolean
}

/** 反向（选型页 → 计算器）一次性回填载荷 */
export interface SelectionReturnPayload {
  readonly id: string
  readonly calculatorId: CalculatorId
  readonly sourceTopology?: LinkageTopology
  readonly sourceSubmode?: LinkageSubmode
  readonly slotKey: string
  readonly patch: ReversePassivePatch
  readonly binding: BoundCalculatorPart
}

/** 计算器离场上下文快照（按三层结构组织，支持任意计算器平滑扩展） */
export interface CalculatorContextSnapshot<
  TConditions = Record<string, unknown>,
  TChip = Record<string, unknown>,
  TParts = Record<string, unknown>,
  TUi = Record<string, unknown>
> {
  readonly calculatorId: CalculatorId
  readonly sourceTopology?: LinkageTopology
  readonly sourceSubmode?: LinkageSubmode
  readonly savedAt: number
  readonly conditions: TConditions
  readonly chip: TChip
  readonly parts: TParts
  readonly boundParts: Record<string, BoundCalculatorPart>
  readonly ui?: TUi
}

export type LinkageNavigator = (
  to: string | { path: string; query?: Record<string, string> }
) => unknown

let registeredNavigator: LinkageNavigator | null = null
const activeSessionRef: ShallowRef<CalculatorLinkageSession | null> = shallowRef(null)
const pendingReturnRef: ShallowRef<SelectionReturnPayload | null> = shallowRef(null)
const calculatorSnapshots = new Map<string, CalculatorContextSnapshot>()
// While the router is settling, the target may mount and consume the payload.
// Keep ownership of precisely this attempt so a failed older navigation cannot
// clear or revive a newer handoff.
let returnAttempt: {
  session: CalculatorLinkageSession
  payload: SelectionReturnPayload | null
} | null = null

async function navigateOrFail(
  navigator: LinkageNavigator | null,
  to: Parameters<LinkageNavigator>[0]
): Promise<void> {
  const result = await navigator?.(to)
  if (result instanceof Error && isNavigationFailure(result)) throw result
}

function abandonReturn(): void {
  returnAttempt = null
  pendingReturnRef.value = null
}

async function navigateBack(
  session: CalculatorLinkageSession,
  payload: SelectionReturnPayload | null,
  navigator: LinkageNavigator | null
): Promise<void> {
  const attempt = { session, payload }
  returnAttempt = attempt
  pendingReturnRef.value = payload
  activeSessionRef.value = null
  try {
    await navigateOrFail(navigator, session.calculatorRoute)
  } catch (reason) {
    if (returnAttempt === attempt) {
      abandonReturn()
      // No route transition or newer handoff superseded this one. Preserve its
      // consumed status and snapshot, so the user can explicitly retry.
      activeSessionRef.value = session
    }
    throw reason
  }
  if (!payload && returnAttempt === attempt) returnAttempt = null
}

function snapshotStorageKey(calculatorId: CalculatorId, context?: LinkageSourceContext): string {
  const topology = context?.topology ?? ''
  const submode = context?.submode ?? ''
  return topology || submode ? `${calculatorId}:${topology}:${submode}` : calculatorId
}

function matchesSourceContext(
  record: { sourceTopology?: LinkageTopology; sourceSubmode?: LinkageSubmode },
  context?: LinkageSourceContext
): boolean {
  if (record.sourceTopology !== undefined || context?.topology !== undefined) {
    if (record.sourceTopology !== context?.topology) return false
  }
  if (record.sourceSubmode !== undefined || context?.submode !== undefined) {
    if (record.sourceSubmode !== context?.submode) return false
  }
  return true
}

export function registerLinkageNavigator(navigator: LinkageNavigator | null): void {
  registeredNavigator = navigator
}

export function useCalculatorLinkageState(): {
  activeSession: ShallowRef<CalculatorLinkageSession | null>
  pendingReturn: ShallowRef<SelectionReturnPayload | null>
} {
  return {
    activeSession: activeSessionRef,
    pendingReturn: pendingReturnRef
  }
}

export function getActiveCalculatorLinkage(): CalculatorLinkageSession | null {
  return activeSessionRef.value
}

export function saveCalculatorSnapshot(snapshot: CalculatorContextSnapshot): void {
  const key = snapshotStorageKey(snapshot.calculatorId, {
    topology: snapshot.sourceTopology,
    submode: snapshot.sourceSubmode
  })
  calculatorSnapshots.set(key, snapshot)
}

export function consumeCalculatorSnapshot<T extends CalculatorContextSnapshot>(
  calculatorId: CalculatorId,
  context?: LinkageSourceContext
): T | null {
  const key = snapshotStorageKey(calculatorId, context)
  const existing = calculatorSnapshots.get(key)
  if (!existing || !matchesSourceContext(existing, context)) return null
  calculatorSnapshots.delete(key)
  return existing as T
}

export function peekCalculatorSnapshot<T extends CalculatorContextSnapshot>(
  calculatorId: CalculatorId,
  context?: LinkageSourceContext
): T | null {
  const key = snapshotStorageKey(calculatorId, context)
  const existing = calculatorSnapshots.get(key)
  if (!existing || !matchesSourceContext(existing, context)) return null
  return existing as T
}

type LinkagePresentationText = string | (() => string)

function present(text: LinkagePresentationText): string {
  return typeof text === 'function' ? text() : text
}

export interface StartLinkageOptions {
  calculatorId: CalculatorId
  calculatorName: LinkagePresentationText
  calculatorRoute: string
  sourceTopology?: LinkageTopology
  sourceSubmode?: LinkageSubmode
  slotKey: string
  slotLabel: LinkagePresentationText
  category: LinkagePassiveCategory
  formFields: Partial<CalculatorLinkageFormFields>
  expectedReverseFields: readonly ReverseSlotFieldKey[]
  summaryNote: LinkagePresentationText
  advisoryNote?: LinkagePresentationText
  snapshot: CalculatorContextSnapshot
  navigator?: LinkageNavigator | null
}

/** 发起正向联动：保存计算器内存快照、建立一次性交接会话，并导航至目标品类规格匹配（不写粘性参数） */
export async function startCalculatorToSelectionLinkage(
  options: StartLinkageOptions
): Promise<CalculatorLinkageSession> {
  const snapshotWithContext: CalculatorContextSnapshot = {
    ...options.snapshot,
    ...(options.sourceTopology !== undefined ? { sourceTopology: options.sourceTopology } : {}),
    ...(options.sourceSubmode !== undefined ? { sourceSubmode: options.sourceSubmode } : {})
  }
  saveCalculatorSnapshot(snapshotWithContext)
  abandonReturn()
  // Retain only presentation descriptors over immutable handoff values, not the options
  // object (which also owns the navigation callback and source context snapshot).
  const { calculatorName, slotLabel, summaryNote, advisoryNote } = options
  const session: CalculatorLinkageSession = {
    id: crypto.randomUUID(),
    calculatorId: options.calculatorId,
    get calculatorName() {
      return present(calculatorName)
    },
    calculatorRoute: options.calculatorRoute,
    ...(options.sourceTopology !== undefined ? { sourceTopology: options.sourceTopology } : {}),
    ...(options.sourceSubmode !== undefined ? { sourceSubmode: options.sourceSubmode } : {}),
    slotKey: options.slotKey,
    get slotLabel() {
      return present(slotLabel)
    },
    category: options.category,
    formFields: { ...options.formFields },
    expectedReverseFields: [...options.expectedReverseFields],
    get summaryNote() {
      return present(summaryNote)
    },
    get advisoryNote() {
      return advisoryNote === undefined ? undefined : present(advisoryNote)
    },
    consumed: false
  }
  activeSessionRef.value = session
  try {
    await navigateOrFail(options.navigator ?? registeredNavigator, {
      path: '/tools/part-number/selector',
      query: { view: options.category }
    })
  } catch (reason) {
    const key = snapshotStorageKey(snapshotWithContext.calculatorId, {
      topology: snapshotWithContext.sourceTopology,
      submode: snapshotWithContext.sourceSubmode
    })
    if (calculatorSnapshots.get(key) === snapshotWithContext) calculatorSnapshots.delete(key)
    if (activeSessionRef.value === session) activeSessionRef.value = null
    throw reason
  }
  return session
}

/** 仅消费一次正向预填标记；已消费返回 null，杜绝切 Tab / 跳设置返回重复触发 */
export function consumePendingForwardHandoff(): CalculatorLinkageSession | null {
  const session = activeSessionRef.value
  if (!session || session.consumed) return null
  session.consumed = true
  return session
}

/** 结束联动但不回填，返回原计算器并保留其待恢复快照 */
export async function returnToCalculatorWithoutApply(
  navigator?: LinkageNavigator | null
): Promise<boolean> {
  const session = activeSessionRef.value
  if (!session) return false
  try {
    await navigateBack(session, null, navigator ?? registeredNavigator)
    return true
  } catch {
    return false
  }
}

/** 关闭联动条并清理关联内存状态 */
export function clearCalculatorLinkage(clearSnapshots = false): void {
  activeSessionRef.value = null
  abandonReturn()
  if (clearSnapshots) calculatorSnapshots.clear()
}

/** 路由离开物料选型与设置时自动清理未完成的联动横幅，防止常态页面残留联动按钮 */
export function syncLinkageWithRoute(path: string, submode?: LinkageSubmode): void {
  // The shell supplies the same resolved mode as the converter page. A
  // redirected or superseded return cannot linger until an independent visit.
  if (returnAttempt) {
    const session = returnAttempt.session
    const targetPath = session.calculatorRoute.split('?', 1)[0]
    if (
      path !== targetPath ||
      (session.sourceSubmode !== undefined && session.sourceSubmode !== submode)
    )
      abandonReturn()
  }
  if (path !== '/tools/part-number/selector' && path !== '/tools/settings')
    activeSessionRef.value = null
}

function customCurrent(text: string): number {
  return CURRENT_VALUE.test(text) ? parseCurrentAmps(text) : 0
}

function readCustomParamNumber(
  rawSpecs: Record<string, unknown>,
  keyPattern: RegExp,
  parser: (text: string) => number
): number | undefined {
  const custom = rawSpecs.customParams as readonly CatalogCustomParameter[] | undefined
  if (!Array.isArray(custom)) return undefined
  for (const item of custom) {
    const label = `${item.key.replaceAll('_', ' ')} ${item.label}`
    if (!keyPattern.test(label) || !item.value) continue
    const combined = `${item.value}${item.unit ?? ''}`.trim()
    const parsed = parser(combined)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return undefined
}

function resolveTrustAndSource(decision: BusinessDecision): {
  trust: LinkageTrustState
  sourceLabel: string
  sourceKind: BoundCalculatorSourceKind
} {
  const fact = decision.fact
  if (hasVerifiedLocalCatalogFact(fact) && !fact.evidence.ruleConflict) {
    return { trust: 'catalog-verified', sourceLabel: '已核验库 · 已核验', sourceKind: 'verified' }
  }
  if (fact.source === 'history-only') {
    return { trust: 'history-only', sourceLabel: '历史记录 · 未核验', sourceKind: 'history' }
  }
  if (fact.source === 'catalog-local') {
    const item = fact.evidence.localCatalogItem as LocalCatalogItem | undefined
    return {
      trust: 'unverified',
      sourceKind: item?.origin === 'embedded' ? 'catalog-embedded' : 'catalog-local',
      sourceLabel:
        item?.origin === 'embedded'
          ? 'Catalog 1.0 内置虚拟参考，不可采购'
          : 'Catalog 1.0 本地记录 · 手动应用'
    }
  }
  const sourceNames: Record<string, string> = {
    'rule-generated': '规则生成',
    'rule-parsed': '规则解析',
    'bundled-unverified': '离线参考',
    'manual-unverified': '人工录入'
  }
  const base = sourceNames[fact.source] ?? '本地候选'
  return {
    trust: 'unverified',
    sourceLabel: `${base} · 未核验`,
    sourceKind: Object.prototype.hasOwnProperty.call(sourceNames, fact.source)
      ? (fact.source as BoundCalculatorSourceKind)
      : 'unknown'
  }
}

/**
 * 从真实无源候选（BusinessDecision）严格提取可解析电性参数补丁。
 * 缺失字段保持 undefined，并对照槽位预期字段生成透明的 appliedFields / missingFields 列表。
 */
export function extractReversePassiveData(
  decision: BusinessDecision,
  expectedFields: readonly ReverseSlotFieldKey[],
  appliedKeys: readonly ReverseSlotFieldKey[] = expectedFields
): { patch: ReversePassivePatch; binding: BoundCalculatorPart } {
  const fact = decision.fact
  const category = fact.entry.category
  if (!supportsPassiveLinkage(category)) {
    throw new CalculatorLinkageError('unsupported-passive-candidate')
  }

  const specs = fact.entry.specs ?? {}
  const numeric = fact.entry.numeric
  const detail = fact.evidence?.catalogDetail as LocalCatalogDetail | undefined
  const localItem = fact.evidence?.localCatalogItem as LocalCatalogItem | undefined
  const rawSpecs = (detail?.record.specs ?? localItem?.record.specs ?? numeric ?? {}) as Record<
    string,
    unknown
  >
  const patch: ReversePassivePatch = { category }
  const sourceDcrWarning = inductorDcrWarning(fact.entry, fact.evidence.invalidDcr === true)

  if (category === 'resistor') {
    if (
      typeof rawSpecs.resistanceOhm === 'number' &&
      Number.isFinite(rawSpecs.resistanceOhm) &&
      rawSpecs.resistanceOhm >= 0
    ) {
      patch.resistanceOhm = rawSpecs.resistanceOhm
    } else if (
      fact.entry.catalogResistorFacts?.resistanceOhm !== null &&
      fact.entry.catalogResistorFacts?.resistanceOhm !== undefined
    ) {
      const v = Number(fact.entry.catalogResistorFacts.resistanceOhm)
      if (Number.isFinite(v) && v >= 0) patch.resistanceOhm = v
    } else if (!numeric && specs.resistance) {
      const parsed = extractResistorSpec(specs.resistance)
      if (parsed && (parsed.resistance > 0 || parsed.resistanceSpecified)) {
        patch.resistanceOhm = parsed.resistance
      }
    }

    if (
      typeof rawSpecs.tolerancePercent === 'number' &&
      Number.isFinite(rawSpecs.tolerancePercent) &&
      rawSpecs.tolerancePercent > 0
    ) {
      patch.tolerance = `±${rawSpecs.tolerancePercent}%`
    } else if (specs.tolerance?.trim()) {
      patch.tolerance = specs.tolerance.trim()
    }

    if (
      typeof rawSpecs.ratedPowerW === 'number' &&
      Number.isFinite(rawSpecs.ratedPowerW) &&
      rawSpecs.ratedPowerW > 0
    ) {
      patch.ratedPowerW = rawSpecs.ratedPowerW
    } else if (fact.entry.catalogResistorFacts?.ratedPowerW) {
      const p = Number(fact.entry.catalogResistorFacts.ratedPowerW)
      if (Number.isFinite(p) && p > 0) patch.ratedPowerW = p
    } else if (!numeric && specs.power) {
      const p = parsePower(specs.power)
      if (Number.isFinite(p) && p > 0) patch.ratedPowerW = p
    }
  } else if (category === 'mlcc') {
    if (
      typeof rawSpecs.capacitanceF === 'number' &&
      Number.isFinite(rawSpecs.capacitanceF) &&
      rawSpecs.capacitanceF > 0
    ) {
      patch.capacitanceF = rawSpecs.capacitanceF
    } else if (fact.entry.catalogFacts?.capacitanceF) {
      const c = Number(fact.entry.catalogFacts.capacitanceF)
      if (Number.isFinite(c) && c > 0) patch.capacitanceF = c
    } else if (!numeric && specs.capacitance) {
      const c = parseCapacitance(specs.capacitance)
      if (Number.isFinite(c) && c > 0) patch.capacitanceF = c
    }

    if (
      typeof rawSpecs.esrOhm === 'number' &&
      Number.isFinite(rawSpecs.esrOhm) &&
      rawSpecs.esrOhm >= 0
    ) {
      patch.esrOhm = rawSpecs.esrOhm
    } else if (specs.esr) {
      const esr = parseDcr(specs.esr)
      if (Number.isFinite(esr) && esr > 0) patch.esrOhm = esr
    } else {
      const customEsr = readCustomParamNumber(rawSpecs, /\besr\b/i, parseDcrValue)
      if (customEsr !== undefined) patch.esrOhm = customEsr
    }

    if (
      typeof rawSpecs.ratedVoltageV === 'number' &&
      Number.isFinite(rawSpecs.ratedVoltageV) &&
      rawSpecs.ratedVoltageV > 0
    ) {
      patch.ratedVoltageV = rawSpecs.ratedVoltageV
    } else if (fact.entry.catalogFacts?.ratedVoltageV) {
      const v = Number(fact.entry.catalogFacts.ratedVoltageV)
      if (Number.isFinite(v) && v > 0) patch.ratedVoltageV = v
    } else if (!numeric && specs.voltage) {
      const v = parseVoltage(specs.voltage)
      if (Number.isFinite(v) && v > 0) patch.ratedVoltageV = v
    }

    if (typeof rawSpecs.dielectric === 'string' && rawSpecs.dielectric.trim()) {
      patch.dielectric = rawSpecs.dielectric.trim()
    } else if (specs.dielectric?.trim()) {
      patch.dielectric = specs.dielectric.trim()
    }
  } else {
    // inductor
    if (
      typeof rawSpecs.inductanceH === 'number' &&
      Number.isFinite(rawSpecs.inductanceH) &&
      rawSpecs.inductanceH > 0
    ) {
      patch.inductanceH = rawSpecs.inductanceH
    } else if (!numeric && specs.inductance) {
      const l = parseInductance(specs.inductance)
      if (Number.isFinite(l) && l > 0) patch.inductanceH = l
    }

    if (sourceDcrWarning !== 'invalid-dcr') {
      if (rawSpecs.dcrOhm !== undefined) {
        if (
          typeof rawSpecs.dcrOhm === 'number' &&
          Number.isFinite(rawSpecs.dcrOhm) &&
          rawSpecs.dcrOhm >= 0
        ) {
          patch.dcrOhm = rawSpecs.dcrOhm
        }
      } else {
        const dcr = readInductorDcr(fact.entry)
        if (dcr !== null) patch.dcrOhm = dcr
      }
    }

    if (
      typeof rawSpecs.saturationCurrentA === 'number' &&
      Number.isFinite(rawSpecs.saturationCurrentA) &&
      rawSpecs.saturationCurrentA > 0
    ) {
      patch.saturationCurrentA = rawSpecs.saturationCurrentA
    } else if (!numeric && specs.saturationCurrent) {
      const isat = parseCurrent(specs.saturationCurrent)
      if (Number.isFinite(isat) && isat > 0) patch.saturationCurrentA = isat
    } else {
      const customIsat = readCustomParamNumber(rawSpecs, /\bisat\b|饱和电流/i, customCurrent)
      if (customIsat !== undefined) patch.saturationCurrentA = customIsat
    }

    if (
      typeof rawSpecs.rmsCurrentA === 'number' &&
      Number.isFinite(rawSpecs.rmsCurrentA) &&
      rawSpecs.rmsCurrentA > 0
    ) {
      patch.rmsCurrentA = rawSpecs.rmsCurrentA
    } else if (numeric?.rmsCurrentA !== undefined) {
      patch.rmsCurrentA = numeric.rmsCurrentA
    } else if (!numeric && specs.rmsCurrent) {
      const irms = parseCurrent(specs.rmsCurrent)
      if (Number.isFinite(irms) && irms > 0) patch.rmsCurrentA = irms
    } else {
      const customIrms = readCustomParamNumber(rawSpecs, /\birms\b|温升电流/i, customCurrent)
      if (customIrms !== undefined) patch.rmsCurrentA = customIrms
    }

    if (
      typeof rawSpecs.ratedCurrentA === 'number' &&
      Number.isFinite(rawSpecs.ratedCurrentA) &&
      rawSpecs.ratedCurrentA > 0
    ) {
      patch.ratedCurrentA = rawSpecs.ratedCurrentA
    } else if (!numeric && specs.ratedCurrent) {
      const irated = parseCurrent(specs.ratedCurrent)
      if (Number.isFinite(irated) && irated > 0) patch.ratedCurrentA = irated
    }
  }

  const hasField = (field: ReverseSlotFieldKey): boolean => {
    switch (field) {
      case 'resistance':
        return patch.resistanceOhm !== undefined
      case 'tolerance':
        return patch.tolerance !== undefined
      case 'power':
        return patch.ratedPowerW !== undefined
      case 'capacitance':
        return patch.capacitanceF !== undefined
      case 'esr':
        return patch.esrOhm !== undefined
      case 'voltage':
        return patch.ratedVoltageV !== undefined
      case 'dielectric':
        return patch.dielectric !== undefined
      case 'inductance':
        return patch.inductanceH !== undefined
      case 'dcr':
        return patch.dcrOhm !== undefined
      case 'isat':
        return patch.saturationCurrentA !== undefined
      case 'irms':
        return patch.rmsCurrentA !== undefined
    }
  }

  const appliedFieldKeys: ReverseSlotFieldKey[] = []
  const referenceFieldKeys: ReverseSlotFieldKey[] = []
  const missingFieldKeys: ReverseSlotFieldKey[] = []
  for (const field of expectedFields) {
    if (!hasField(field)) missingFieldKeys.push(field)
    else if (appliedKeys.includes(field)) appliedFieldKeys.push(field)
    else referenceFieldKeys.push(field)
  }

  const { trust, sourceLabel, sourceKind } = resolveTrustAndSource(decision)
  const dcrWarning =
    category !== 'inductor'
      ? undefined
      : sourceDcrWarning === 'invalid-dcr' ||
          (rawSpecs.dcrOhm !== undefined && patch.dcrOhm === undefined)
        ? 'invalid-dcr'
        : patch.dcrOhm === 0
          ? expectedFields.includes('dcr') && appliedKeys.includes('dcr')
            ? 'zero-applied'
            : 'zero-reference'
          : undefined
  const binding: BoundCalculatorPart = {
    partNumber: fact.entry.partNumber,
    manufacturer: canonicalManufacturerName(fact.entry.manufacturer, category),
    category,
    trust,
    sourceLabel,
    sourceKind,
    appliedFields: appliedFieldKeys.map((field) => FIELD_LABELS[field]),
    referenceFields: referenceFieldKeys.map((field) => FIELD_LABELS[field]),
    missingFields: missingFieldKeys.map((field) => FIELD_LABELS[field]),
    appliedFieldKeys,
    referenceFieldKeys,
    missingFieldKeys,
    ...(dcrWarning ? { dcrWarning } : {}),
    summary: buildEntrySummary(fact.entry)
  }

  return { patch, binding }
}

// 只有实际写入计算模型的字段可标为已带入，其余候选参数仅供核对。
const converterInputs = [
  'inductance',
  'dcr',
  'isat',
  'irms',
  'capacitance',
  'esr',
  'resistance'
] as const
const calculatorInputs: Record<CalculatorId, readonly ReverseSlotFieldKey[]> = {
  'buck-calculator': converterInputs,
  'boost-calculator': converterInputs,
  'ldo-calculator': ['capacitance', 'voltage', 'resistance'],
  'resistor-network-calculator': ['resistance'],
  'lc-filter-calculator': ['inductance', 'capacitance'],
  'class-d-lc-filter': ['inductance', 'capacitance'],
  'ripple-estimator': ['inductance', 'capacitance', 'esr'],
  'rc-snubber-calculator': ['capacitance', 'resistance']
}

/** 发起反向带回：提取局部参数补丁，消费当前联动会话并跳回原计算器 */
export async function commitCandidateBackToCalculator(
  decision: BusinessDecision,
  navigator?: LinkageNavigator | null
): Promise<SelectionReturnPayload | null> {
  const session = activeSessionRef.value
  if (!session) return null
  if (decision.fact.entry.category !== session.category) {
    throw new CalculatorLinkageError('slot-category-mismatch')
  }
  let effectiveDecision = decision
  if (hasNativeCatalog()) {
    const catalog = getCatalogApplication()
    const local = catalog.localProjectionForRun()!
    const fact = decision.fact
    if (fact.source === 'catalog-local') {
      const hydrated = await hydrateCurrentCatalogFact(fact, local.facts, 'linkage')
      if (catalog.localProjectionForRun() !== local || activeSessionRef.value !== session)
        throw new Error('catalog-local-refresh-required')
      effectiveDecision = { ...decision, fact: hydrated }
    } else {
      const key = ruleCatalogKey(fact)
      if (key && local.rules.ownedKeys.includes(key))
        throw new Error('catalog-local-refresh-required')
    }
  }
  const { patch, binding } = extractReversePassiveData(
    effectiveDecision,
    session.expectedReverseFields,
    calculatorInputs[session.calculatorId]
  )
  const payload: SelectionReturnPayload = {
    id: crypto.randomUUID(),
    calculatorId: session.calculatorId,
    ...(session.sourceTopology !== undefined ? { sourceTopology: session.sourceTopology } : {}),
    ...(session.sourceSubmode !== undefined ? { sourceSubmode: session.sourceSubmode } : {}),
    slotKey: session.slotKey,
    patch,
    binding
  }
  await navigateBack(session, payload, navigator ?? registeredNavigator)
  return payload
}

/** 原计算器挂载时一次性消费反向带回载荷（同时校验来源拓扑与子模式） */
export function consumeSelectionReturn(
  calculatorId: CalculatorId,
  context?: LinkageSourceContext
): SelectionReturnPayload | null {
  const payload = pendingReturnRef.value
  if (!payload || payload.calculatorId !== calculatorId) return null
  if (!matchesSourceContext(payload, context)) return null
  abandonReturn()
  return payload
}
