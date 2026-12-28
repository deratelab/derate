/** GiantOhm QA-SP-001 GR Version N ordinary ratings, printed pages 1–2. */
/** 受来源支持的精度码（官方表 B/D/F/J；G/K 为历史运行时兼容，不取得本参考资格） */
type GrToleranceCode = 'B' | 'D' | 'F' | 'J'

/** 单个封装的官方普通阻值范围（含端点，Ω） */
interface GrResistanceRange {
  code: GrToleranceCode
  minOhm: number
  maxOhm: number
}

/** 单个 GR 封装行的冻结参考 */
export interface GrMwvRow {
  /** GR 编码封装段逐字（0105 与 0100 不共享资格） */
  readonly size: string
  /** 本卡参考 MWV（V） */
  readonly mwvV: number
  /** 官方普通档额定功率（文本，与 package-config 普通档一致） */
  readonly power: string
  /** 该封装受来源支持的各精度档阻值范围 */
  readonly ranges: readonly GrResistanceRange[]
}

const M = 1e6

/** GR 普通档封装的官方范围（0603 及 0805…2512 同表） */
const FULL_RANGES: readonly GrResistanceRange[] = [
  { code: 'B', minOhm: 10, maxOhm: 1 * M },
  { code: 'D', minOhm: 1, maxOhm: 10 * M },
  { code: 'F', minOhm: 1, maxOhm: 22 * M },
  { code: 'J', minOhm: 1, maxOhm: 100 * M }
]

/** 冻结的 GR 封装 MWV 表（唯一数值表；来源见文件头） */
export const GR_MWV_TABLE: readonly GrMwvRow[] = [
  {
    size: '0105',
    mwvV: 15,
    power: '1/32W',
    ranges: [
      { code: 'F', minOhm: 10, maxOhm: 10 * M },
      { code: 'J', minOhm: 1, maxOhm: 10 * M }
    ]
  },
  {
    size: '0201',
    mwvV: 25,
    power: '1/20W',
    ranges: [
      { code: 'F', minOhm: 1, maxOhm: 10 * M },
      { code: 'J', minOhm: 1, maxOhm: 10 * M }
    ]
  },
  {
    size: '0402',
    mwvV: 50,
    power: '1/16W',
    ranges: [
      { code: 'B', minOhm: 10, maxOhm: 1 * M },
      { code: 'D', minOhm: 1, maxOhm: 10 * M },
      { code: 'F', minOhm: 1, maxOhm: 22 * M },
      { code: 'J', minOhm: 1, maxOhm: 22 * M }
    ]
  },
  { size: '0603', mwvV: 75, power: '1/10W', ranges: FULL_RANGES },
  { size: '0805', mwvV: 150, power: '1/8W', ranges: FULL_RANGES },
  { size: '1206', mwvV: 200, power: '1/4W', ranges: FULL_RANGES },
  { size: '1210', mwvV: 200, power: '1/2W', ranges: FULL_RANGES },
  { size: '1812', mwvV: 200, power: '3/4W', ranges: FULL_RANGES },
  { size: '2010', mwvV: 200, power: '3/4W', ranges: FULL_RANGES },
  { size: '2512', mwvV: 200, power: '1W', ranges: FULL_RANGES }
]

/** 来源定位（写入结果元数据，供详情展示与回溯） */
export const GR_MWV_SOURCE =
  'GiantOhm QA-SP-001 GR Version N（印刷页 1 CHARACTERISTICS / 页 2 RATED VOLTAGE，SHA-256 e5e0b629…）'
