/**
 * 电阻料号规则 — 通用厚膜系列
 *
 * 覆盖品牌: 国巨(Yageo)、三星(Samsung)、Vishay、风华高科(Fenghua)、
 *           厚声(UniOhm)、三环(CCTC)、华新(Walsin)、Ralec、鼎声(GaintOhm)
 *
 * 所有解释结果包含功率参数（低阻值时功率可能变化）
 */

import type { ManufacturerRule, ParsedParam } from '../../types'
import { getPower } from '../../package-config'
import { ohmDisplayDecimals } from '@/shared/units/component-units'
import { GR_TOLERANCE_RUNTIME_CLASS, grToleranceText } from './gr-tolerance'

// ═══════════════════════════════════════════
// 辅助函数
// ═══════════════════════════════════════════

/**
 * 解析含 M/k/R 乘数的阻值代码为可读字符串
 *  参考: yudao-tauri-app/src/utils/resistor/common.ts
 *  - R 作为小数点:   4R7=4.7Ω,  R10=0.1Ω,  0R=0Ω
 *  - K 作为小数点:   4K7=4.7kΩ, K 在末尾则仅千倍: 100K=100kΩ
 *  - M 作为小数点:   4M7=4.7MΩ, M 在末尾则仅兆倍: 1M=1MΩ
 *  - 纯数字:         103=10kΩ(3位), 1002=10kΩ(4位)
 *  - 兼容 mΩ/mR/mohm (毫欧，小写 m 区分于兆欧 M)
 *
 * S1 精度卡：各分支小数位经共享 helper `ohmDisplayDecimals` 计算
 * （至少保留分支原预算的尾零风格，按需扩展至精确表示原数值，不清洗
 * 业务含义、不四舍五入、不近似接受）。原 `toFixed(1)/toFixed(2)` 固定
 * 预算会把 1K234 显示成 1.23kΩ（=1230Ω）、1M234 显示成 1.23MΩ。
 */
function parseResCode(code: string): string {
  if (!code) return '?'
  const upper = code.toUpperCase()

  // mΩ / mR / mohm 毫欧（优先于 MΩ 检查，m 区分大小写）
  const mOhmMatch = code.match(/^(\d+\.?\d*)m(?:[ΩR]|ohm)$/i)
  if (mOhmMatch) {
    const val = parseFloat(mOhmMatch[1])
    return isNaN(val) ? code : `${val.toFixed(ohmDisplayDecimals(val, 3))} mΩ`
  }

  // R 作为小数点 (始终在数字之间或末尾): 4R7=4.7Ω, 0R=0Ω, R10=0.1Ω
  if (upper.includes('R')) {
    const v = upper.replace(/R/g, '.')
    const val = parseFloat(v)
    if (isNaN(val)) return code
    if (val === 0) return '0 Ω'
    if (val >= 1e6) return `${(val / 1e6).toFixed(ohmDisplayDecimals(val / 1e6, 1))} MΩ`
    if (val >= 1e3) return `${(val / 1e3).toFixed(ohmDisplayDecimals(val / 1e3, 2))} kΩ`
    if (val >= 1) return `${val} Ω`
    return `${(val * 1000).toFixed(ohmDisplayDecimals(val * 1000, 3))} mΩ`
  }

  // M 在数字之间 = 小数点 + 兆欧:  4M7=4.7MΩ
  // M 在末尾             = 仅兆欧:      1M=1MΩ
  if (/^\d+M\d+$/.test(upper)) {
    const v = parseFloat(upper.replace('M', '.'))
    return isNaN(v) ? code : `${v.toFixed(ohmDisplayDecimals(v, 2))} MΩ`
  }
  if (/^\d+M$/.test(upper)) {
    const v = parseFloat(upper.replace('M', ''))
    return isNaN(v) ? code : `${v} MΩ`
  }

  // K 在数字之间 = 小数点 + 千欧:  4K7=4.7kΩ
  // K 在末尾             = 仅千欧:     100K=100kΩ
  if (/^\d+K\d+$/.test(upper)) {
    const v = parseFloat(upper.replace('K', '.'))
    return isNaN(v) ? code : `${v.toFixed(ohmDisplayDecimals(v, 2))} kΩ`
  }
  if (/^\d+K$/.test(upper)) {
    const v = parseFloat(upper.replace('K', ''))
    return isNaN(v) ? code : `${v} kΩ`
  }

  // 纯数字编码
  const num = parseInt(code)
  if (isNaN(num)) return code

  if (code.length <= 3) {
    if (num < 100) return `${num} Ω`
    const mant = Math.floor(num / 10)
    const exp = num % 10
    const val = mant * Math.pow(10, exp)
    if (val >= 1e6) return `${(val / 1e6).toFixed(1)} MΩ`
    if (val >= 1e3) return `${(val / 1e3).toFixed(1)} kΩ`
    return `${val} Ω`
  }
  const mant = Math.floor(num / 10)
  const exp = num % 10
  const val = mant * Math.pow(10, exp)
  if (val >= 1e6) return `${(val / 1e6).toFixed(ohmDisplayDecimals(val / 1e6, 2))} MΩ`
  if (val >= 1e3) return `${(val / 1e3).toFixed(ohmDisplayDecimals(val / 1e3, 2))} kΩ`
  return `${val} Ω`
}

function parseTol(code: string): string {
  const t: Record<string, string> = {
    B: '±0.1%',
    C: '±0.25%',
    D: '±0.5%',
    F: '±1%',
    G: '±2%',
    J: '±5%',
    K: '±10%',
    M: '±20%'
  }
  return t[code.toUpperCase()] || code || ''
}

function fmtSize(code: string): string {
  const s: Record<string, string> = {
    '0105': '01005 (0.4×0.2mm)',
    '0100': '01005 (0.4×0.2mm)',
    '0201': '0201 (0.6×0.3mm)',
    '0402': '0402 (1.0×0.5mm)',
    '0603': '0603 (1.6×0.8mm)',
    '0805': '0805 (2.0×1.25mm)',
    '1206': '1206 (3.2×1.6mm)',
    '1210': '1210 (3.2×2.5mm)',
    '2010': '2010 (5.0×2.5mm)',
    '2512': '2512 (6.4×3.2mm)'
  }
  return s[code] || code
}

function fmtMetricSize(code: string): string {
  const m: Record<string, string> = {
    '0603': '0201',
    '1005': '0402',
    '1608': '0603',
    '2012': '0805',
    '3216': '1206',
    '3225': '1210',
    '5025': '2010',
    '6432': '2512'
  }
  const eia = m[code]
  return eia ? `${code}m (${eia}EIA)` : code
}

/**
 * 标准厚膜功率（常规阻值 ≥1Ω）
 * 权威来源：package-config.ts 封装配置表（getPower 委托查询，避免两处维护不一致）。
 */
function stdPower(size: string): string {
  return getPower(size)
}

/**
 * 鼎声低阻值功率（根据阻值范围变化，0805/1206 低阻分支）
 * 统一由 package-config.ts 处理：resistanceOhm < 0.1 → 升档（1/4W / 1/3W）。
 */
function grLowPower(size: string, rOhm: number): string {
  return getPower(size, rOhm)
}

/** 解析阻值代码为 Ω 数值（对齐 parseResCode：R 为小数点；K/M 在数字之间为小数点+乘数、末尾为乘数） */
function resToOhm(code: string): number {
  const upper = code.toUpperCase()
  if (upper.includes('R')) return parseFloat(upper.replace(/R/g, '.'))
  if (/^\d+M\d+$/.test(upper)) return parseFloat(upper.replace('M', '.')) * 1e6
  if (/^\d+M$/.test(upper)) return parseFloat(upper.replace('M', '')) * 1e6
  if (/^\d+K\d+$/.test(upper)) return parseFloat(upper.replace('K', '.')) * 1e3
  if (/^\d+K$/.test(upper)) return parseFloat(upper.replace('K', '')) * 1e3
  const num = parseInt(code)
  if (isNaN(num)) return Infinity
  if (code.length <= 3) {
    if (num < 100) return num
    return Math.floor(num / 10) * Math.pow(10, num % 10)
  }
  return Math.floor(num / 10) * Math.pow(10, num % 10)
}

/** 创建电阻参数列表 */
function mkParams(
  mfg: string,
  series: string,
  sizeCode: string,
  tolCode: string,
  valueCode: string,
  power?: string
): ParsedParam[] {
  const size = fmtSize(sizeCode)
  const tol = parseTol(tolCode)
  const val = parseResCode(valueCode)
  const rOhm = resToOhm(valueCode)
  const pwr = power || grLowPower(sizeCode, rOhm)
  return [
    { name: '厂商', value: mfg, description: '' },
    { name: '系列', value: series, description: '通用厚膜电阻' },
    { name: '封装', value: size, description: 'EIA 封装' },
    { name: '功率', value: pwr, description: rOhm < 1 ? '低阻值功率' : '额定功率' },
    { name: '精度', value: tol, description: '' },
    { name: '阻值', value: val, description: '标称阻值' }
  ]
}

// ═══════════════════════════════════════════════
// 鼎声 GaintOhm — GR 系列 / AG 系列 (按规格书)
// GR1206J100KT5G00 / AG0402J200KTBG00
// ═══════════════════════════════════════════════

const grSizes = '(0105|0201|0402|0603|0805|1206|1210|1812|2010|2512)'

/**
 * 鼎声通用厚膜规则工厂：GR（工业级）与 AG（车规级）编码完全同构，仅前缀/系列不同。
 * 结构：前缀 + 封装码 + 精度码 + 阻值码 + 包装码 + G00
 *   - 封装码：EIA 尺寸（复用 grSizes，0201/0402/0603/0805/1206/1210/1812/2010/2512）
 *   - 精度码：**运行时按 `GR_TOLERANCE_RUNTIME` 解析**（见 `./gr-tolerance.ts`，
 *     与 consumer 共用同一映射，不再各持一套）。该集合 = 官方 grammar
 *     `B/D/F/J`（`QA-SP-001` Version N 印刷页 1 Tol. 行逐字）∪ 历史兼容 `G/K`。
 *     官方 grammar 与运行时兼容集合**分别表达**：`G/K` 仅因不破坏 SI-1 基线的既有
 *     兼容解析而保留，**不视为官方支持**；`B` 是官方 Version N 新增、此前解析缺失的码。
 *     AG 未单独取证，共用工厂也接受 B，但这不赋予 AG 官方 grammar；既有 G/K 保持兼容。
 *   - 阻值码：R/K/M 小数点编码（复用 parseResCode/resToOhm）
 *   - 包装码：T+SPQ（官方 SPQ：`4=4K 5=5K A=10K B=15K C=20K D=50K E=60K`；
 *     现行 regex 的 SPQ 集合缺 `C`，PKG 含官方 MPN 表未列的 `B`，TCR 收任意两位而
 *     官方只定义 `00`——这三项为**已知来源差异**，本轮按裁决保持现状并登记为 gap，
 *     不做无关收窄）
 *   - 后缀：G00（与 GR 一致，标准品、00 TCR）
 */
function makeDingshengRule(id: string, series: string, prefix: string): ManufacturerRule {
  return {
    id,
    manufacturer: 'GaintOhm (鼎声)',
    category: 'resistor',
    series,
    patterns: [
      {
        // GR1206J100KT5G00 / GR0603F1002TBG00 / AG0402J200KTBG00 / AG0603F10KT5G00
        // value 支持: 0R, 0R01, 0R47, 1R, 4R7, 4K7, 100K, 4M7, 1001
        // 精度码用共享的运行时集合（官方 B/D/F/J ∪ 历史兼容 G/K），与 consumer 同源。
        regex: new RegExp(
          `^(${prefix})${grSizes}([${GR_TOLERANCE_RUNTIME_CLASS}])(\\d+[RKM]?\\d*)([TB])([45ABDE]?)([GS])(\\d{2})$`,
          'i'
        ),
        parse: (m) => {
          const valueCode = m[4]
          const rOhm = resToOhm(valueCode)
          const pwr = grLowPower(m[2], rOhm)
          const packing = m[5] === 'T' ? '卷装(T/R)' : '散装(Bulk)'
          const feature = m[7] === 'G' ? '标准品' : '定制品'
          const params: ParsedParam[] = [
            { name: '厂商', value: 'GaintOhm (鼎声)', description: '' },
            { name: '系列', value: series, description: '' },
            { name: '封装', value: fmtSize(m[2]), description: 'EIA 封装' },
            { name: '功率', value: pwr, description: rOhm < 1 ? '低阻值功率' : '额定功率' },
            // 复用共享映射（不再走本文件的 parseTol 通用表），确保与 consumer 一致
            { name: '精度', value: grToleranceText(m[3]) ?? m[3], description: '' },
            { name: '阻值', value: parseResCode(valueCode), description: '标称阻值' },
            { name: '包装', value: packing, description: '' },
            { name: '特性', value: feature, description: '' },
            { name: 'TCR', value: m[8], description: '详见规格书' }
          ]
          return params
        }
      }
    ]
  }
}

/** 鼎声 GR — 工业级通用厚膜电阻 */
const dingshengGR = makeDingshengRule('dingsheng-gr', 'GR 厚膜电阻', 'GR')

/** 鼎声 AG — 车规级通用厚膜电阻（编码与 GR 完全同构，仅前缀/系列不同） */
const dingshengAG = makeDingshengRule('dingsheng-ag', 'AG 车规级厚膜电阻', 'AG')

// ═══════════════════════════════════════════════
// Yageo 国巨 — RC/AC 系列 (修正版)
// RC0100JR-07100KL / RC0805FR-0710KL
// ═══════════════════════════════════════════════

const yageoRC: ManufacturerRule = {
  id: 'yageo-rc',
  manufacturer: 'Yageo (国巨)',
  category: 'resistor',
  series: 'RC/AC 厚膜电阻',
  patterns: [
    {
      // value 含 K/M/R 乘数: 10KL, 100KL, 1M, 4R7, 0R1, 10R
      // 阻值组末尾不用 [RKM]?（会贪心吞掉后缀 R，如 RC0201FR-077K32RL 的 '7K32R' → parseFloat 截断为 7Ω）
      // RC codes fully covered by the richer rc-reel-series grammar are
      // excluded here; suffix variants outside that grammar remain supported.
      regex:
        /^(?!RC\d{4}[BDFJ]R-?07(?:\d+[RKM]?\d*|0R[0-9A-Z]*)[A-Z]?$)([AR]C)(\d{4})([D-K])R-?0?7(\d+[RKM]?\d*)(L?[A-Z]*)$/i,
      parse: (m) => {
        const isAuto = m[1].startsWith('A')
        const sizeCode = m[2]
        const valueCode = m[4]
        return mkParams(
          'Yageo (国巨)',
          isAuto ? 'AC 车规厚膜' : 'RC 厚膜电阻',
          sizeCode,
          m[3],
          valueCode,
          stdPower(m[2])
        )
      }
    }
  ]
}

// ═══════════════════════════════════════════════
// 厚声 UniOhm
// ═══════════════════════════════════════════════

const uniohm: ManufacturerRule = {
  id: 'uniohm',
  manufacturer: 'UniOhm (厚声)',
  category: 'resistor',
  series: '厚膜电阻',
  patterns: [
    {
      // Standard UniOhm SKUs have a dedicated structured grammar above.
      // Exclude that full structure here instead of silently preferring rule order.
      regex: /^(\d{4})W[MG]([FJ])(?!\d{3}[0-9JKLMN][\s\S]{0,6}$)(\d+[RrKkMm]?\d*)([A-Z0-9？]*)$/i,
      parse: (m) => mkParams('UniOhm (厚声)', '厚膜电阻', m[1], m[2], m[3], stdPower(m[1]))
    }
  ]
}

// ═══════════════════════════════════════════════
// Samsung 三星 — RC(metric size)
// ═══════════════════════════════════════════════

const samsung: ManufacturerRule = {
  id: 'samsung-rc',
  manufacturer: 'Samsung (三星)',
  category: 'resistor',
  series: 'RC 厚膜电阻',
  patterns: [
    {
      regex: /^(RC)(1\d{3})([A-Z])(\d+)([A-Z]*)$/i,
      parse: (m) => {
        const eia = fmtMetricSize(m[2])
        const eiaCode = eia.split('(')[0] || ''
        return mkParams(
          'Samsung (三星)',
          `RC (${eia})`,
          eiaCode || m[2],
          m[3],
          m[4],
          stdPower(eiaCode)
        )
      }
    }
  ]
}

// ═══════════════════════════════════════════════
// Vishay
// ═══════════════════════════════════════════════

const vishay: ManufacturerRule = {
  id: 'vishay-crcw',
  manufacturer: 'Vishay',
  category: 'resistor',
  series: 'CRCW 厚膜',
  patterns: [
    {
      regex: /^(CRCW)(\d{4})(\d+[RKM]?\d*)([A-Z])([A-Z0-9]*)$/i,
      parse: (m) => mkParams('Vishay', 'CRCW 厚膜', m[2], m[4], m[3], stdPower(m[2]))
    }
  ]
}

// ═══════════════════════════════════════════════
// 风华高科 Fenghua
// ═══════════════════════════════════════════════

const fenghua: ManufacturerRule = {
  id: 'fenghua',
  manufacturer: 'Fenghua (风华高科)',
  category: 'resistor',
  series: '厚膜电阻',
  patterns: [
    {
      regex: /^(FRC)(\d{4})([A-Z])(\d+[Rr]?\d*)([A-Z]+)$/i,
      parse: (m) => mkParams('Fenghua (风华高科)', 'FRC 厚膜', m[2], m[3], m[4], stdPower(m[2]))
    },
    {
      regex: /^(RS)-0(\d)([A-Z])(\d+[Rr]?\d*)([A-Z]+)$/i,
      parse: (m) => {
        const sz: Record<string, string> = {
          '1': '0201',
          '2': '0402',
          '3': '0603',
          '5': '0805',
          '6': '1206',
          '7': '1210'
        }
        return mkParams(
          'Fenghua (风华高科)',
          'RS 抗浪涌',
          sz[m[2]] || m[2],
          m[3],
          m[4],
          stdPower(sz[m[2]] || m[2])
        )
      }
    }
  ]
}

// ═══════════════════════════════════════════════
// Ralec / Walsin / CCTC
// ═══════════════════════════════════════════════

const ralec: ManufacturerRule = {
  id: 'ralec',
  manufacturer: 'Ralec (旺诠)',
  category: 'resistor',
  series: 'RTT 厚膜',
  patterns: [
    {
      regex: /^(RTT)(\d{2})(\d+[RKM]?\d*)([A-Z])([A-Z]+)$/i,
      parse: (m) => {
        const sz: Record<string, string> = {
          '01': '0201',
          '02': '0402',
          '03': '0603',
          '05': '0805',
          '06': '1206'
        }
        return mkParams(
          'Ralec (旺诠)',
          'RTT 厚膜',
          sz[m[2]] || m[2],
          m[4],
          m[3],
          stdPower(sz[m[2]] || m[2])
        )
      }
    }
  ]
}

const walsin: ManufacturerRule = {
  id: 'walsin',
  manufacturer: 'Walsin (华新科)',
  category: 'resistor',
  series: 'WR 厚膜',
  patterns: [
    {
      regex: /^(WR)(\d{2})([A-Z])(\d+[Rr]?\d*)([A-Z])([A-Z]+)$/i,
      parse: (m) => {
        const sz: Record<string, string> = {
          '04': '0402',
          '06': '0603',
          '08': '0805',
          '12': '1206',
          '10': '1210',
          '20': '2010',
          '25': '2512'
        }
        return mkParams(
          'Walsin (华新科)',
          'WR 厚膜',
          sz[m[2]] || m[2],
          m[5],
          m[4],
          stdPower(sz[m[2]] || m[2])
        )
      }
    }
  ]
}

const cctc: ManufacturerRule = {
  id: 'cctc',
  manufacturer: 'CCTC (三环)',
  category: 'resistor',
  series: 'TC 厚膜',
  patterns: [
    {
      regex: /^(TC)-0(\d)([A-Z])(\d+[Rr]?\d*)([A-Z]+)$/i,
      parse: (m) => {
        const sz: Record<string, string> = { '2': '0402', '3': '0603', '5': '0805', '6': '1206' }
        return mkParams(
          'CCTC (三环)',
          'TC 厚膜',
          sz[m[2]] || m[2],
          m[3],
          m[4],
          stdPower(sz[m[2]] || m[2])
        )
      }
    }
  ]
}

// ═══════════════════════════════════════════════
// 新增品牌/系列（2026-08-25）：厚声标准料号 / RC 卷盘系列 / YAGEO RL / MS 合金 / CR 系列
// ═══════════════════════════════════════════════

/** 负乘幂字母 → 10 的负指数（厚声标准/MS 合金的 4 位阻值码第 4 位；M/N 仅 MS 系列） */
const NEG_MULT_EXP: Record<string, number> = { J: 1, K: 2, L: 3, M: 4, N: 5 }

/**
 * 解析 4 位阻值码中的「3 位有效数字 + 负乘幂字母」（如 150L=0.15Ω、150M=0.015Ω）。
 * 命中返回数值；未命中（数字乘幂码等）返回 null（调用方回退 resToOhm）。
 */
function parseNegMultOhm(code: string): number | null {
  const m = code.toUpperCase().match(/^(\d{3})([JKL]|[MN])$/)
  if (!m) return null
  const exp = NEG_MULT_EXP[m[2]]
  if (exp === undefined) return null
  return parseFloat(m[1]) * Math.pow(10, -exp)
}

/**
 * 负乘幂/低阻值结果文本：<1Ω → mΩ（0.15 → '150.000 mΩ'，与 parseResCode 风格一致）；
 * ≥1Ω → Ω/kΩ（负乘幂结果可能 ≥1Ω，如 022J=2.2Ω → '2.2 Ω'，避免误显示为 mΩ）。
 */
function fmtMilliohm(ohm: number): string {
  if (!Number.isFinite(ohm) || ohm <= 0) return ohm === 0 ? '0 Ω' : '?'
  if (ohm >= 1e3) return `${parseFloat((ohm / 1e3).toPrecision(15))} kΩ`
  if (ohm >= 1) return `${parseFloat(ohm.toPrecision(15))} Ω`
  return `${parseFloat((ohm * 1000).toPrecision(15)).toFixed(3)} mΩ`
}

/** 统一电阻参数构造（含可选附加字段：包装/数量/特性等） */
function resistorParams(
  mfg: string,
  series: string,
  sizeCode: string,
  tolText: string,
  valText: string,
  ohm: number,
  power: string,
  extra?: ParsedParam[]
): ParsedParam[] {
  return [
    { name: '厂商', value: mfg, description: '' },
    { name: '系列', value: series, description: '' },
    { name: '封装', value: fmtSize(sizeCode), description: 'EIA 封装' },
    { name: '功率', value: power, description: ohm < 1 ? '低阻值功率' : '额定功率' },
    { name: '精度', value: tolText, description: '' },
    { name: '阻值', value: valText, description: '标称阻值' },
    ...(extra || [])
  ]
}

// ── 1. 厚声 UniOhm — 标准料号（14 位：尺寸+功率+精度+阻值+包装+数量+特性）
// 0805W8J0103T5E → 0805 / 1/8W / ±5% / 10kΩ / 卷盘 / 5000PCS / 无铅
// 兼容性（实测反馈 2026-08-26）：
//   - 阻值负乘幂支持 J/K/L/M/N（E-24 首位 0 固定、E-96 3 位有效 + 第 4 位乘幂 0-9/J-N）；
//   - 尾部（原 包装+数量+特性）允许未知编码（如 'T?E'、'***'），尽力解析 T/数量/E，其余忽略。
const uniohmStd: ManufacturerRule = {
  id: 'uniohm-std',
  manufacturer: 'UniOhm (厚声)',
  category: 'resistor',
  series: '厚膜电阻 (标准料号)',
  patterns: [
    {
      regex: /^(\d{4})(WH|WM|WG|WA|W8|W3|W4|W2|07|1W)([DFGJ])(\d{3}[0-9JKLMN])(.{0,6})$/i,
      parse: (m) => {
        const powerMap: Record<string, string> = {
          WH: '1/32W',
          WM: '1/20W',
          WG: '1/16W',
          WA: '1/10W',
          W8: '1/8W',
          W3: '1/3W',
          W4: '1/4W',
          W2: '1/2W',
          '07': '3/4W',
          '1W': '1W'
        }
        const qtyMap: Record<string, string> = {
          '1': '1k',
          '2': '2k',
          '3': '3k',
          '4': '4k',
          '5': '5k',
          C: '10k',
          D: '20k',
          E: '15k'
        }
        const valueCode = m[4]
        const negOhm = parseNegMultOhm(valueCode)
        const ohm = negOhm ?? resToOhm(valueCode)
        const valText = negOhm !== null ? fmtMilliohm(ohm) : parseResCode(valueCode)
        // 尾部尽力解析：T + 数量码 + E 特性；未知字符（如 '?E'、'***'）跳过
        const tail = m[5] || ''
        const extra: ParsedParam[] = []
        if (tail[0] === 'T') {
          extra.push({ name: '包装', value: '编带卷盘(T/R)', description: '' })
          const q = tail[1]
          if (q && qtyMap[q])
            extra.push({ name: '数量', value: `${qtyMap[q]} PCS/卷`, description: '' })
          if (tail[2] === 'E')
            extra.push({ name: '特性', value: '无铅环保(RoHS)', description: 'E 后缀' })
        }
        return resistorParams(
          'UniOhm (厚声)',
          '厚膜电阻 (标准料号)',
          m[1],
          parseTol(m[3]),
          valText,
          ohm,
          powerMap[m[2]],
          extra
        )
      }
    }
  ]
}

// ── 2. RC 系列（带卷盘段/默认码 P；制造商 Yageo 国巨（用户确认 2026-08-25），结构含 0075/0100 尺寸、7N/7W 卷盘）
// RC0805FR-0797R6P → 0805 / ±1% / 纸带 / 7 英寸卷盘 / 97.6Ω / 无铅
// 实测反馈 2026-08-26：RC2010JK-070RL（0Ω 跳线，K=凹槽卷盘）需可解析——阻值段支持 0R 跳线码（0RL），
// 默认码 P 可选；K 为包装方式（Embossed），07 为卷盘尺寸（不显示数量）。
const rcSeries: ManufacturerRule = {
  id: 'rc-reel-series',
  manufacturer: 'Yageo (国巨)',
  category: 'resistor',
  series: 'RC 厚膜 (卷盘 07/13)',
  patterns: [
    {
      // 阻值段支持 0R 跳线码(0RL)与 K/M 小数点；默认码 P/L/K 等单字母后缀（实测 RC0603FR-7W2R2L 以 L 结尾）
      regex: /^RC(\d{4})([BDFJ])([RKS])(-)?(07|13|7N|7W)(\d+[RKM]?\d*|0R[0-9A-Z]*)([A-Z])?$/i,
      parse: (m) => {
        const pkgMap: Record<string, string> = {
          R: '纸带卷盘(Paper T/R)',
          K: '凹槽卷盘(Embossed T/R)',
          S: 'ESD 卷盘(0100)'
        }
        const reelMap: Record<string, string> = {
          '07': '7 英寸卷盘',
          '13': '13 英寸卷盘',
          '7N': '7 英寸 ESD 卷盘',
          '7W': '7 英寸 2×功率卷盘'
        }
        const valueCode = m[6]
        return resistorParams(
          'Yageo (国巨)',
          'RC 厚膜 (卷盘 07/13)',
          m[1],
          parseTol(m[2]),
          parseResCode(valueCode),
          resToOhm(valueCode),
          stdPower(m[1]),
          [
            { name: '包装', value: pkgMap[m[3]] || m[3], description: '' },
            { name: '卷盘', value: reelMap[m[5]] || m[5], description: '' },
            { name: '特性', value: '无铅(RoHS)', description: m[7] === 'P' ? 'P 默认码' : '' }
          ]
        )
      }
    }
  ]
}

// ── 3. Yageo 国巨 — RL 系列（全球料号，默认码 L）
// RL0805FR-079R76L → 0805 / ±1% / 纸带 / 7 英寸卷盘 / 9.76Ω
const yageoRL: ManufacturerRule = {
  id: 'yageo-rl',
  manufacturer: 'Yageo (国巨)',
  category: 'resistor',
  series: 'RL 精密厚膜',
  patterns: [
    {
      // 默认码 L 为必填位（用户编码结构第 7 段）
      regex: /^RL(\d{4})([FGJ-])([RK])(-)?(07|10|13|7W)(\d+[RKM]?\d*)(L)$/i,
      parse: (m) => {
        const pkgMap: Record<string, string> = {
          R: '纸带卷盘(Paper T/R)',
          K: '凹槽卷盘(Embossed T/R)'
        }
        const reelMap: Record<string, string> = {
          '07': '7 英寸卷盘',
          '10': '10 英寸卷盘',
          '13': '13 英寸卷盘',
          '7W': '7 英寸 2×功率卷盘'
        }
        return resistorParams(
          'Yageo (国巨)',
          'RL 精密厚膜',
          m[1],
          parseTol(m[2]),
          parseResCode(m[6]),
          resToOhm(m[6]),
          stdPower(m[1]),
          [
            { name: '包装', value: pkgMap[m[3]] || m[3], description: '' },
            { name: '卷盘', value: reelMap[m[5]] || m[5], description: '' },
            { name: '特性', value: '系统默认订货码', description: 'L 后缀' }
          ]
        )
      }
    }
  ]
}

// ── 4. MS 金属模压/合金电阻（14 位：系列尺寸+功率+精度+阻值+包装+数量+特性；制造商 UniOhm 厚声）
// MS122WF150LT4E → MS12 / 2W / ±1% / 0.15Ω(150mΩ) / 卷盘 / 4000PCS / 无铅
// 功率-封装映射表（用户提供 2026-08-26）：系列 → { 实际封装尺寸, 额定功率 }；
// 料号中的功率码字段保留用于正则匹配，展示功率以映射表为权威。
// MS12/MS20/MS27 的功率由阻值区间决定（用户提供 2026-08-26，单位 mΩ）：
//   MS12: 1~100mΩ→3W、101~250mΩ→2W；MS20: 2~9mΩ→3W、10~20mΩ→5W、21~50mΩ→3W；
//   MS27: 2~9mΩ→3W、10~30mΩ→5W、31~50mΩ→3W
interface MsConf {
  size: string
  power: string
  powerByResistance?: Array<[number, number, string]>
}
const MS_SIZE_POWER: Record<string, MsConf> = {
  '05': { size: '0805', power: '1/2W' },
  '06': { size: '1206', power: '1W' },
  '07': { size: '1210', power: '1.5W' },
  '10': { size: '2010', power: '1.5W' },
  '11': { size: '1812', power: '2W' },
  '12': {
    size: '2512',
    power: '2W',
    powerByResistance: [
      [1, 100, '3W'],
      [101, 250, '2W']
    ]
  },
  '17': { size: '2817', power: '3W' },
  '20': {
    size: '4320',
    power: '5W',
    powerByResistance: [
      [2, 9, '3W'],
      [10, 20, '5W'],
      [21, 50, '3W']
    ]
  },
  '27': {
    size: '4527',
    power: '5W',
    powerByResistance: [
      [2, 9, '3W'],
      [10, 30, '5W'],
      [31, 50, '3W']
    ]
  },
  '28': { size: '2628', power: '4W' }
}
const msSeries: ManufacturerRule = {
  id: 'ms-metal-strip',
  manufacturer: 'UniOhm (厚声)',
  category: 'resistor',
  series: '金属模压/合金 (Metal Strip)',
  patterns: [
    {
      regex:
        /^MS(05|06|07|10|11|12|17|20|27|28)(W2|1W|WJ|2W|3W|4W|5W)([FJ])(\d{3}[0-9JKLMN])(T)([A12345])(E)?$/i,
      parse: (m) => {
        const qtyMap: Record<string, string> = {
          A: '500',
          '1': '1k',
          '2': '2k',
          '3': '3k',
          '4': '4k',
          '5': '5k'
        }
        const conf = MS_SIZE_POWER[m[1]] || { size: 'MS' + m[1], power: '' }
        const valueCode = m[4]
        const negOhm = parseNegMultOhm(valueCode)
        const ohm = negOhm ?? resToOhm(valueCode)
        const valText = negOhm !== null ? fmtMilliohm(ohm) : parseResCode(valueCode)
        // 功率：有阻值区间表（MS12/20/27）时按阻值（mΩ）查区间定功率，未命中/无表用固定映射
        let power = conf.power
        if (conf.powerByResistance && ohm > 0) {
          const mOhm = ohm * 1000
          for (const [min, max, p] of conf.powerByResistance) {
            if (mOhm >= min && mOhm <= max) {
              power = p
              break
            }
          }
        }
        return resistorParams(
          'UniOhm (厚声)',
          '金属模压/合金 (Metal Strip)',
          conf.size,
          parseTol(m[3]),
          valText,
          ohm,
          power,
          [
            { name: '包装', value: '编带卷盘(T/R)', description: '' },
            { name: '数量', value: `${qtyMap[m[6]]} PCS/卷`, description: '' },
            { name: '特性', value: '无铅环保(Lead-Free)', description: m[7] ? 'E 后缀' : '' }
          ]
        )
      }
    }
  ]
}
// ── 4b. 厚声 UniOhm — CS 系列（结构与 MS 相同，功率-封装映射用户提供 2026-08-26）
// CS02 1/8W 0402、CS03 1/5W 0603、CS05 1/4W 0805、CS06 1/3W 1206、
// CS07 1/2W 1210、CS10 3/4W 2010、CS12 1W 2512
const CS_SIZE_POWER: Record<string, { size: string; power: string }> = {
  '02': { size: '0402', power: '1/8W' },
  '03': { size: '0603', power: '1/5W' },
  '05': { size: '0805', power: '1/4W' },
  '06': { size: '1206', power: '1/3W' },
  '07': { size: '1210', power: '1/2W' },
  '10': { size: '2010', power: '3/4W' },
  '12': { size: '2512', power: '1W' }
}
const csSeries: ManufacturerRule = {
  id: 'uniohm-cs',
  manufacturer: 'UniOhm (厚声)',
  category: 'resistor',
  series: 'CS 合金/低阻',
  patterns: [
    {
      // 结构同 MS：CS + 系列 + 功率码(可省略/宽匹配) + 精度 + 阻值4位 + 包装 + 数量 + 特性
      regex: /^CS(02|03|05|06|07|10|12)([A-Z0-9]{1,2})?([FJ])(\d{3}[0-9JKLMN])(T)([A12345])(E)?$/i,
      parse: (m) => {
        const qtyMap: Record<string, string> = {
          A: '500',
          '1': '1k',
          '2': '2k',
          '3': '3k',
          '4': '4k',
          '5': '5k'
        }
        const conf = CS_SIZE_POWER[m[1]] || { size: 'CS' + m[1], power: '' }
        const valueCode = m[4]
        const negOhm = parseNegMultOhm(valueCode)
        const ohm = negOhm ?? resToOhm(valueCode)
        const valText = negOhm !== null ? fmtMilliohm(ohm) : parseResCode(valueCode)
        return resistorParams(
          'UniOhm (厚声)',
          'CS 合金/低阻',
          conf.size,
          parseTol(m[3]),
          valText,
          ohm,
          conf.power,
          [
            { name: '包装', value: '编带卷盘(T/R)', description: '' },
            { name: '数量', value: `${qtyMap[m[6]]} PCS/卷`, description: '' },
            { name: '特性', value: '无铅环保(Lead-Free)', description: m[7] ? 'E 后缀' : '' }
          ]
        )
      }
    }
  ]
}

// ── 5. CR 系列贴片电阻（13 位：系列+尺寸+精度+功率+阻值+包装；制造商 LIZ 丽智电子（用户确认 2026-08-25））
// CR0805J80472G → 0805 / ±5% / 1/8W / 4.7kΩ / 卷盘
const crSeries: ManufacturerRule = {
  id: 'cr-13-series',
  manufacturer: 'LIZ (丽智电子)',
  category: 'resistor',
  series: 'CR 贴片电阻',
  patterns: [
    {
      regex: /^CR(\d{4})([BCDFGJK])([12348AFH])(\d{1,3}R\d{1,2}|\d{4})([GVD])$/i,
      parse: (m) => {
        const powerMap: Record<string, string> = {
          '1': '1W',
          '2': '1/2W',
          '3': '1/3W',
          '4': '1/4W',
          '8': '1/8W',
          A: '1/10W',
          F: '1/16W',
          H: '1/20W'
        }
        const pkgMap: Record<string, string> = { G: '卷盘(Reel)', V: '散装(Bulk)', D: '特殊定制' }
        return resistorParams(
          'LIZ (丽智电子)',
          'CR 贴片电阻',
          m[1],
          parseTol(m[2]),
          parseResCode(m[4]),
          resToOhm(m[4]),
          powerMap[m[3]],
          [{ name: '包装', value: pkgMap[m[5]] || m[5], description: '' }]
        )
      }
    }
  ]
}

// 注册顺序：新品牌/系列优先（避免被宽松通用规则误吞）→ 原有规则

/** Shared immutable rule assets; registration belongs to the calling engine. */
export const ruleDefinitions: readonly ManufacturerRule[] = Object.freeze([
  rcSeries,
  uniohmStd,
  yageoRL,
  msSeries,
  csSeries,
  crSeries,
  dingshengGR,
  dingshengAG,
  yageoRC,
  uniohm,
  samsung,
  vishay,
  fenghua,
  ralec,
  walsin,
  cctc
])
