import type { CalcPresetPayload } from '@/features/calculator/calcPreset'
import type { PlainLocaleMessageKey } from '@/composables/useLocale'
import type { Topology } from '@/features/calculator/presentation/ripple'
import type { BoundCalculatorPart } from '@/features/materials/calculator-linkage'

export type ConverterSubmode = 'design' | 'ripple'

/** 独立纹波预设持久化命名空间（严格沿用旧路由 name，绝不与 Buck/Boost 设计预设冲突） */
export const RIPPLE_PRESET_NAMESPACE = 'Tool_ripple-estimator' as const

export const CONVERTER_RIPPLE_QUERY_VALUE = 'ripple' as const

/**
 * 解析 Buck / Boost 工作台子模式：
 * 仅当 query.mode 严格为单值字符串 `'ripple'` 时进入快速纹波验算；
 * 缺省、未知、重复数组或非法值一律安全回退至设计计算。
 */
export function resolveConverterSubmode(rawMode: unknown): ConverterSubmode {
  return rawMode === CONVERTER_RIPPLE_QUERY_VALUE ? 'ripple' : 'design'
}

export function converterSubmodeRoute(topology: Topology, submode: ConverterSubmode): string {
  const base = topology === 'boost' ? '/tools/circuit-calc/boost' : '/tools/circuit-calc/buck'
  return submode === 'ripple' ? `${base}?mode=${CONVERTER_RIPPLE_QUERY_VALUE}` : base
}

export interface RippleSessionState {
  ui: Record<string, number | string>
  unitScales: Record<string, number>
  boundParts: Partial<Record<'l' | 'cout', BoundCalculatorPart>>
  decoupledNotes: Partial<Record<'l' | 'cout', PlainLocaleMessageKey>>
}

export function defaultRippleDraftForTopology(topology: Topology): CalcPresetPayload {
  if (topology === 'boost') {
    return {
      values: {
        topology: 'boost',
        vin: 5,
        vout: 12,
        iout: 1,
        fsw: 500,
        l: 10,
        cout: 47,
        esr: 0.01,
        numCaps: 1
      },
      unitScales: { fsw: 1e3, l: 1e-6, cout: 1e-6 }
    }
  }
  return {
    values: {
      topology: 'buck',
      vin: 12,
      vout: 3.3,
      iout: 2,
      fsw: 500,
      l: 10,
      cout: 22,
      esr: 0.01,
      numCaps: 1
    },
    unitScales: { fsw: 1e3, l: 1e-6, cout: 1e-6 }
  }
}

export function createRippleSessionState(topology: Topology): RippleSessionState {
  const defaults = defaultRippleDraftForTopology(topology)
  return {
    ui: { ...defaults.values },
    unitScales: { ...defaults.unitScales },
    boundParts: {},
    decoupledNotes: {}
  }
}

/** 跨拓扑确认恢复旧纹波预设的一次性内存交接槽（消费即清，不落盘、不写粘性 query） */
let stagedCrossTopologyPreset: { targetTopology: Topology; payload: CalcPresetPayload } | null =
  null

export function stageCrossTopologyRipplePreset(
  targetTopology: Topology,
  payload: CalcPresetPayload
): () => void {
  const staged = {
    targetTopology,
    payload: {
      values: { ...payload.values, topology: targetTopology },
      unitScales: { ...payload.unitScales }
    }
  }
  stagedCrossTopologyPreset = staged
  return () => {
    if (stagedCrossTopologyPreset === staged) stagedCrossTopologyPreset = null
  }
}

export function consumeCrossTopologyRipplePreset(
  targetTopology: Topology
): CalcPresetPayload | null {
  if (!stagedCrossTopologyPreset || stagedCrossTopologyPreset.targetTopology !== targetTopology) {
    return null
  }
  const payload = stagedCrossTopologyPreset.payload
  stagedCrossTopologyPreset = null
  return payload
}

export function clearStagedCrossTopologyRipplePreset(): void {
  stagedCrossTopologyPreset = null
}
