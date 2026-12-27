/**
 * Würth Elektronik / 顺络 电感料号规则
 *
 * Würth 数字料号: 744xxx...
 * 顺络 SWPA 系列: SWPA5040S100MT
 */

import type { ManufacturerRule, ParsedParam } from '../../types'

// ═══════════════════════════════════════════════════════
// Würth WE 系列 (数字料号)
// 例: 744042100 → WE-TPC 2828, 10μH
//     744777xxx → WE-PD 系列
// ═══════════════════════════════════════════════════════

const wurthWe: ManufacturerRule = {
  id: 'wurth-we',
  manufacturer: 'Würth Elektronik',
  category: 'inductor',
  series: 'WE 系列功率电感',
  patterns: [
    {
      // 744 + type(3) + value(3)
      regex: /^(744)(0\d{2})(\d{3})$/,
      parse: (m) => {
        const typeNum = m[2]
        const seriesMap: Record<string, string> = {
          '042': 'WE-TPC',
          '043': 'WE-LHMI',
          '777': 'WE-PD',
          '778': 'WE-PD2',
          '373': 'WE-LQS',
          '040': 'WE-LQS'
        }
        const series = seriesMap[typeNum] || `744${typeNum}`
        const valCode = parseInt(m[3])
        const lVal = valCode / 10 // 10x = x.x μH

        const params: ParsedParam[] = [
          { name: '系列', value: series, description: 'Würth 功率电感' },
          { name: '料号类型', value: `744${typeNum}`, description: '产品族' },
          { name: '电感量', value: `${lVal.toFixed(1)} μH`, description: '标称值' }
        ]
        return params
      }
    }
  ]
}

// ═══════════════════════════════════════════════════════
// 顺络 Sunlord (SWPA/MWSA 系列)
// 例: SWPA5040S100MT → 5.0×5.0mm, 10μH
//
// 尺寸语义：`5040` / `5012` 都是 type code，不是 L×W。原厂 SWPA 系列规格书
// 「SHAPE AND DIMENSIONS」表：SWPA5040S → A(L) 5.0±0.2 / B(W) 5.0±0.2 / C 4.0 Max.；
// SWPA5012S → A(L) 5.0±0.2 / B(W) 5.0±0.2 / C 1.2 Max.
// 因此两者名义 L×W 均为 5.0×5.0mm；高度（4.0 / 1.2 Max.）不进入 `尺寸`。
// 只登记经原厂核对的 code，不外推公式（旧实现按 code 拆位推导，已证伪）。
// ═══════════════════════════════════════════════════════

/** 经原厂核对的 SWPA type code → 名义 L×W footprint（只登记已核实项，不外推） */
const SWPA_VERIFIED_LXW: Record<string, string> = {
  // 顺络 SWPA 系列规格书 SHAPE AND DIMENSIONS：SWPA5040S → 5.0±0.2 × 5.0±0.2 × 4.0 Max.
  '5040': '5.0×5.0mm',
  // 顺络 SWPA 系列规格书（Revised 2026/6/23）：
  // - 第 1 页「外形尺寸 (L×W×H)」表：5012 → 5.0×5.0×1.2
  // - 第 2 页「SHAPE AND DIMENSIONS」表：SWPA5012S → A(L) 5.0±0.2 / B(W) 5.0±0.2 / C Max. 1.2
  // 高度 1.2 Max. 不进入名义 L×W；`5012` 是 type code，不是 L×W（旧按 code 拆位会得到 5.0×1.2）。
  '5012': '5.0×5.0mm'
}

const sunlordSwpa: ManufacturerRule = {
  id: 'sunlord-swpa',
  manufacturer: 'Sunlord (顺络)',
  category: 'inductor',
  series: 'SWPA 功率电感',
  patterns: [
    {
      regex: /^(SWPA)(\d{4})([A-Z])(\d+)([MKN])T?$/i,
      parse: (m) => {
        const code = m[2]
        const verified = SWPA_VERIFIED_LXW[code]
        // 未核对的 code 不臆测 footprint，只按系列码展示，避免 series code 被当作 L×W
        const sizeMm = verified ?? `${code}（未核对，按系列码展示）`
        const sizeDesc = verified ? 'L×W mm（原厂名义尺寸）' : '系列码（未核对名义 L×W）'
        const lCode = parseInt(m[4])
        const lVal = lCode / 10
        const tol: Record<string, string> = { M: '±20%', K: '±10%', N: '±30%' }

        const params: ParsedParam[] = [
          { name: '系列', value: 'SWPA', description: '顺络绕线功率电感' },
          { name: '尺寸', value: sizeMm, description: sizeDesc },
          { name: '电感量', value: `${lVal.toFixed(1)} μH`, description: '标称值' },
          { name: '精度', value: tol[m[5].toUpperCase()] || '±20%', description: '' }
        ]
        return params
      }
    }
  ]
}

/** Shared immutable rule assets; registration belongs to the calling engine. */
export const ruleDefinitions: readonly ManufacturerRule[] = Object.freeze([wurthWe, sunlordSwpa])
