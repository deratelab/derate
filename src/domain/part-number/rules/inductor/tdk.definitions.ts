/**
 * TDK 电感料号规则
 *
 * 常见系列: VLS, CLF, NLV, MLF, SPM, TFM 等
 * 例: VLS252010HBX-100M → 2520, 10μH, ±20%
 */

import type { ManufacturerRule, ParsedParam } from '../../types'

const TDK_TOLERANCE: Readonly<Record<string, string>> = {
  M: '±20%',
  K: '±10%',
  N: '±30%',
  J: '±5%',
  R: '±15%'
}

function decodeTdkInductanceUh(code: string): string | null {
  const upper = code.toUpperCase()
  if (upper.includes('R')) {
    const decimal = upper.startsWith('R') ? `0.${upper.slice(1)}` : upper.replace('R', '.')
    const value = Number(decimal)
    if (!Number.isFinite(value) || value <= 0) return null
    const fractionalDigits = decimal.includes('.') ? decimal.split('.')[1].length : 0
    return fractionalDigits > 1 ? `${value} μH` : `${value.toFixed(1)} μH`
  }
  if (!/^\d{3}$/.test(upper)) return null
  const mantissa = Number(upper.slice(0, 2))
  const exponent = Number(upper.slice(2))
  const value = mantissa * 10 ** exponent
  if (!Number.isFinite(value) || value <= 0) return null
  return `${value.toFixed(1)} μH`
}

// ═══════════════════════════════════════════════════════
// VLS 系列 (金属功率电感)
// 例: VLS252010HBX-100M
//     VLS = 系列
//     252010 = 2.5×2.0×1.0mm
//     HBX = 材料/结构
//     100 = 10μH
//     M = ±20%
// ═══════════════════════════════════════════════════════

const tdkVlsRule: ManufacturerRule = {
  id: 'tdk-vls',
  manufacturer: 'TDK',
  category: 'inductor',
  series: 'VLS 金属功率电感',
  patterns: [
    {
      // 电感量段支持三位 EIA 码（100 → 10μH、101 → 100μH）与 R 小数记法（4R7 → 4.7μH、R47 → 0.47μH）
      regex: /^(VLS)(\d{6})([A-Z]+)-(\d*R\d+|\d{3})([MKNJR])$/i,
      parse: (m) => {
        const sizeMm = `${parseFloat(m[2].substring(0, 2)) / 10}×${parseFloat(m[2].substring(2, 4)) / 10}×${parseFloat(m[2].substring(4)) / 10}mm`
        const inductance = decodeTdkInductanceUh(m[4])
        if (!inductance) return null

        const params: ParsedParam[] = [
          { name: '系列', value: 'VLS', description: 'TDK 金属功率电感' },
          { name: '尺寸', value: sizeMm, description: 'L×W×T mm' },
          { name: '封装代号', value: m[2], description: '252010 = 2.5×2.0mm' },
          { name: '电感量', value: inductance, description: '标称值' },
          { name: '精度', value: TDK_TOLERANCE[m[5].toUpperCase()] || '±20%', description: '' }
        ]
        return params
      }
    }
  ]
}

// ═══════════════════════════════════════════════════════
// CLF 系列 (绕线功率电感)
// 例: CLF7045T-100M → 7.0×4.5mm, 10μH
// ═══════════════════════════════════════════════════════

const tdkClfRule: ManufacturerRule = {
  id: 'tdk-clf',
  manufacturer: 'TDK',
  category: 'inductor',
  series: 'CLF 绕线功率电感',
  patterns: [
    {
      regex: /^(CLF)(\d{4})([A-Z]*)-(\d*R\d+|\d{3})([MKNJ])$/i,
      parse: (m) => {
        const sizeMm = `${parseFloat(m[2].substring(0, 2)) / 10}×${parseFloat(m[2].substring(2)) / 10}mm`
        const inductance = decodeTdkInductanceUh(m[4])
        if (!inductance) return null

        const params: ParsedParam[] = [
          { name: '系列', value: 'CLF', description: 'TDK 绕线功率电感' },
          { name: '尺寸', value: sizeMm, description: 'Φ×H mm' },
          { name: '电感量', value: inductance, description: '标称值' },
          { name: '精度', value: TDK_TOLERANCE[m[5].toUpperCase()] || '±20%', description: '' }
        ]
        return params
      }
    }
  ]
}

// ═══════════════════════════════════════════════════════
// SPM 系列 (大电流功率电感)
// 例: SPM5030T-4R7M → 5.2×5.0mm, 4.7μH
//
// 尺寸口径（2026-09-28 核对 TDK 原厂）：
// `5030` 是该 type 的**编码标识**，不是可逐位套用的物理尺寸公式。
// TDK SPM5030 type datasheet 的 Part Number Construction 把整段 `5030`
// 映射为 L×W×H 5.2×5.0×3.0mm；外形图为 L 5.20±0.30 / W 5.00±0.30 / H 3.00mm Max.。
// 因此本规则的 `尺寸` 只输出**名义 L×W footprint**（与 catalog `specs.size` 同口径，
// 说明 'L×W mm'）；高度 3.0mm max 属独立信息，不塞进 footprint 的第二维。
//
// 仅对已核实的 `5030` 建窄映射，不把 `/10` 算法外推到其它未经核对的 SPM code。
// ═══════════════════════════════════════════════════════

/** 经原厂核对的 SPM type code → 名义 L×W footprint（只登记已核实项，不外推） */
const SPM_VERIFIED_LXW: Record<string, string> = {
  // TDK SPM5030 datasheet：5030 → L×W×H 5.2×5.0×3.0mm（L 5.20±0.30 / W 5.00±0.30 / H 3.00 Max.）
  '5030': '5.2×5.0mm'
}

const tdkSpmRule: ManufacturerRule = {
  id: 'tdk-spm',
  manufacturer: 'TDK',
  category: 'inductor',
  series: 'SPM 大电流功率电感',
  patterns: [
    {
      regex: /^(SPM)(\d{4})([A-Z]*)-(\d+R\d)([MKNJ])$/i,
      parse: (m) => {
        const code = m[2]
        const verified = SPM_VERIFIED_LXW[code]
        // 未核对的 type code 仅展示原码；不能按数字外推物理 footprint。
        const lVal = m[4].replace('R', '.')

        const params: ParsedParam[] = [
          { name: '系列', value: 'SPM', description: 'TDK 大电流功率电感' },
          ...(verified
            ? [{ name: '尺寸', value: verified, description: 'L×W mm（原厂名义尺寸）' }]
            : [
                {
                  name: '封装代号',
                  value: code,
                  description: '未核实物理尺寸，不作 footprint 约束'
                }
              ]),
          { name: '电感量', value: `${lVal} μH`, description: '标称值' },
          { name: '精度', value: TDK_TOLERANCE[m[5].toUpperCase()] || '±20%', description: '' }
        ]
        return params
      }
    }
  ]
}

/** Shared immutable rule assets; registration belongs to the calling engine. */
export const ruleDefinitions: readonly ManufacturerRule[] = Object.freeze([
  tdkVlsRule,
  tdkClfRule,
  tdkSpmRule
])
