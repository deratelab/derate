/**
 * 权威电阻 typed facts：只读取 Catalog 规格投影，禁止从 PN 推断阻值/系列。
 * Decimal 保留原字符串；0R 表示标称跳线，不是实测零欧。
 */

export interface ResistorTemperatureFact {
  readonly minC?: string
  readonly maxC?: string
}
export interface ResistorCatalogFacts {
  readonly resistanceOhm: string | null
  readonly tolerancePercent: string | null
  readonly ratedPowerW: string | null
  readonly tcrPpmPerC: { readonly min: string | null; readonly max: string | null } | null
  readonly package: {
    readonly code: string | null
    readonly name: string | null
    readonly standard: string | null
  } | null
  readonly operatingTemperature: ResistorTemperatureFact | null
}
