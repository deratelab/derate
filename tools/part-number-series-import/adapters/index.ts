/**
 * Series Import adapter 注册表（SI-2）。
 *
 * adapter 是来源侧声明；corpus 用它做 expected，再对真实注册的 `ManufacturerRule` 断言。
 * 顺序即实施顺序：TCC → SKFB → GR。
 */
import type { SeriesAdapter } from './types'
import { cctcTccAdapter } from './cctc-tcc'
import { scienticSkfbAdapter } from './scientic-skfb'
import { giantohmGrAdapter } from './giantohm-gr'
import { samsungClAdapter } from './samsung-cl'

export type { SeriesAdapter, AdapterNegativeKind, AdapterPositiveCase, AdapterNegativeCase } from './types'

/**
 * 注册顺序：SI-1/2 的 TCC → SKFB → GR 三家保持原顺序在前，
 * Samsung CL 作为后续维护侧接入追加在末尾（新增注册项不改旧三家集合语义）。
 */
export const SERIES_ADAPTERS: readonly SeriesAdapter[] = [
  cctcTccAdapter,
  scienticSkfbAdapter,
  giantohmGrAdapter,
  samsungClAdapter
]

export function adapterBySeriesKey(seriesKey: string): SeriesAdapter | undefined {
  return SERIES_ADAPTERS.find((adapter) => adapter.seriesKey === seriesKey)
}
