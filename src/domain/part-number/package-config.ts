/**
 * 电阻封装参数配置表（唯一权威来源）
 *
 * 统一维护 EIA 封装 → SPQ 编码 / 编带数量 / 额定功率 的映射，
 * 供料号解析（rules/resistor）、V2 GR/AG RuleCore 生成、通用描述生成（part-description）共用。
 *
 * ## 权威性说明（重要）
 * - 本表是额定功率的「唯一权威来源」。rules/resistor/index.ts 中的 stdPower / grLowPower
 *   已改为委托本表查询（getPower），避免两处维护导致不一致。
 * - 0805 / 1206 额定功率按阻值分支（低阻值大电流升档）：调用方需传入 resistanceOhm 判断；
 *   不传时按常规阻值（≥0.1Ω）处理。
 *
 * ## SPQ 编码与 GR 料号包装码的关系
 * - SPQ 编码对应鼎声 GR 料号中的包装码（GR_PATTERN 第 6 组 [45ABDE] 段）：
 *   0201→B、0402→A、0603/0805/1206/1210→5、1812/2010→4、2512→4、0100/0105→B。
 * - categories/resistor.getPackageCode 生成的 GR 包装码段直接由本表 SPQ 派生（'T'+SPQ），
 *   本表为唯一权威来源（实测反馈问题 3：0402→TA、1812/2010/2512→T4）。
 */
import { parsePower } from '@/shared/units/component-units'

/** 封装配置（对外查询结果） */
export interface PackageConfig {
  /** SPQ 编码（编带代码） */
  spq: string
  /** 编带数量（每卷/盘） */
  reelCount: number
  /** 额定功率文本（分数形式，如 '1/16W'） */
  power: string
}

/** 封装配置内部条目 */
interface PackageConfigEntry {
  /** SPQ 编码 */
  spq: string
  /** 编带数量 */
  reelCount: number
  /** 常规（阻值 ≥0.1Ω 或固定功率）功率 */
  power: string
  /** 低阻值分支功率（阻值 <0.1Ω 时生效，0805/1206 专用） */
  lowResistancePower?: string
}

/** 低阻值阈值：阻值小于该值视为低阻值大电流场景（0805/1206 升档） */
export const LOW_RESISTANCE_THRESHOLD_OHM = 0.1

const PACKAGE_CONFIGS: Record<string, PackageConfigEntry> = {
  // 0100 / 0105 均为 01005 封装（EIA 标准写法），供 RC0100 等用例
  '0100': { spq: 'B', reelCount: 15000, power: '1/32W' },
  '0105': { spq: 'B', reelCount: 15000, power: '1/32W' },
  '0201': { spq: 'B', reelCount: 15000, power: '1/20W' },
  '0402': { spq: 'A', reelCount: 10000, power: '1/16W' },
  '0603': { spq: '5', reelCount: 5000, power: '1/10W' },
  '0805': { spq: '5', reelCount: 5000, power: '1/8W', lowResistancePower: '1/4W' },
  '1206': { spq: '5', reelCount: 5000, power: '1/4W', lowResistancePower: '1/3W' },
  '1210': { spq: '5', reelCount: 5000, power: '1/2W' },
  '1812': { spq: '4', reelCount: 4000, power: '3/4W' },
  '2010': { spq: '4', reelCount: 4000, power: '3/4W' },
  '2512': { spq: '4', reelCount: 4000, power: '1W' }
}

/**
 * 全部合法封装尺寸 token（派生自本表的键集合，唯一权威来源）。
 * 供「从描述/料号文本提取封装」的校验使用：只接受合法封装，禁止把数量、编号等
 * 任意 4 位数字（1000 / 1205 / 2015）当作封装。含 0100/0105 两种 01005 写法。
 */
export const PACKAGE_SIZES: readonly string[] = Object.keys(PACKAGE_CONFIGS)

/**
 * 查询封装额定功率文本。
 * 0805/1206 按阻值分支：resistanceOhm < 0.1 → 低阻值升档（1/4W / 1/3W）；
 * 其余（含不传 resistanceOhm）按常规功率。
 */
export function getPower(size: string, resistanceOhm?: number): string {
  const entry = PACKAGE_CONFIGS[size]
  if (!entry) return ''
  if (
    resistanceOhm !== undefined &&
    resistanceOhm < LOW_RESISTANCE_THRESHOLD_OHM &&
    entry.lowResistancePower
  ) {
    return entry.lowResistancePower
  }
  return entry.power
}

/** 查询 SPQ 编码（未知封装返回 ''） */
export function getSpq(size: string): string {
  return PACKAGE_CONFIGS[size]?.spq ?? ''
}

/** 查询编带数量（未知封装返回 0） */
export function getReelCount(size: string): number {
  return PACKAGE_CONFIGS[size]?.reelCount ?? 0
}

/**
 * 查询完整封装配置。
 * 0805/1206 请传入 resistanceOhm 以正确分支功率（如 getPackageConfig('0805', 0.05).power === '1/4W'）。
 * 未知封装返回 null。
 */
export function getPackageConfig(size: string, resistanceOhm?: number): PackageConfig | null {
  const entry = PACKAGE_CONFIGS[size]
  if (!entry) return null
  return {
    spq: entry.spq,
    reelCount: entry.reelCount,
    power: getPower(size, resistanceOhm)
  }
}

/**
 * 全部封装功率文本集合（唯一权威来源，供规格匹配功率下拉使用）。
 * 含常规功率与低阻值升档功率（0805→1/4W、1206→1/3W），共 10 项，
 * 覆盖 10 个常见功率（1/32W ~ 1W），与 docs/architecture.md#resistor-input-boundaries 的选项来源约定一致。
 * 按 parsePower 数值升序（1/32W → 1/20W → … → 3/4W → 1W），避免字典序
 * （1/10W < 1/16W < 1/2W …）导致下拉乱序（实测反馈问题 4）。
 */
export const PACKAGE_POWER_OPTIONS: string[] = Array.from(
  new Set(
    Object.values(PACKAGE_CONFIGS).flatMap((e) => [
      e.power,
      ...(e.lowResistancePower ? [e.lowResistancePower] : [])
    ])
  )
).sort((a, b) => parsePower(a) - parsePower(b))
