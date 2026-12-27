/**
 * Samsung 三星 MLCC 料号规则
 *
 * 系列：CL（通用）
 * 例：CL10B104KB8NNNC → 0603, 100nF, ±10%, 50V, X7R
 */
import type { ManufacturerRule, ParsedParam } from '../../types'
import { fmtMlccSize } from '@/shared/units/component-units'
import { MLCC_TOL, parseCapacitanceCode } from './shared'

/** Samsung 尺寸短码 → EIA */
const SAMSUNG_SIZE: Record<string, string> = {
  '03': '0201',
  '05': '0402',
  '10': '0603',
  '21': '0805',
  '31': '1206',
  '32': '1210',
  '43': '1812',
  '55': '2220'
}

/**
 * Samsung 介质单字母 → 展示值
 *
 * **整体按原厂 `TEMPERATURE CHARACTERISTIC` 表校准**（14 个码，逐字转录）。
 * 来源：原厂 Part Numbering Guide `basic-search.do` 快照，见
 * `docs/maintenance/evidence/part-number/samsung-cl-source-alignment/SOURCE_EVIDENCE.md`。
 *
 * 官方脚注：**`*` K Code X7R(S) : X7R (DC Bias 0.5vr TCC)** —— `K` 的限定语义即
 * 「X7R，且在 DC Bias 0.5Vr 下测 TCC」，故展示为 `X7R(S)`，**不得**与普通 `B`(X7R) 混同。
 *
 * 展示值约定：官方 STD 写作 `C0G`，本仓库跨厂商统一渲染为 `C0G(NP0)`
 * （与 `mlcc/shared.ts` / `mlcc/tdk.ts` / `mlcc/yageo.ts` 及 `categories/mlcc` 的归一化一致）；
 * Samsung 沿用同一约定。
 *
 * **fail-closed**：表外的码不猜测——解析时回退为原码。
 */
const SAMSUNG_DIEL: Record<string, string> = {
  // 官方 TEMPERATURE CHARACTERISTIC 全表（14 码）
  C: 'C0G(NP0)', // 官方 STD：C0G
  A: 'X5R',
  X: 'X6S',
  W: 'X6T',
  B: 'X7R',
  K: 'X7R(S)', // 官方脚注：X7R (DC Bias 0.5vr TCC)
  Y: 'X7S',
  Z: 'X7T',
  F: 'Y5V',
  G: 'X8G',
  M: 'X8M',
  E: 'X8L',
  D: 'X8R',
  J: 'JIS-B'
}

/**
 * Samsung 耐压单字母 → 展示值
 *
 * **整体按原厂 `RATED VOLTAGE CODE` 表校准**（16 个码，逐字转录）。
 * 来源：原厂 Part Numbering Guide `basic-search.do` 快照，见
 * `docs/maintenance/evidence/part-number/samsung-cl-source-alignment/SOURCE_EVIDENCE.md` §2。
 *
 * 三条 exact-PN 控制锚点（其原厂产品页另有独立核对）：
 * **B=50V**（`CL10B104KB8NNNC`）、**A=25V**（`CL10B104KA8NNNC`）、**L=35V**（`CL31B106KLHNNNE`）。
 *
 * **fail-closed**：官方码表**未定义**的码（如历史映射里的 `Z`）一律**不猜测**——
 * 本表不登记，解析时回退为原码，绝不伪造电压值。若需要更强的 unsupported 契约
 * （例如返回显式“不支持”标记），须另行裁决，不在本规则内隐式改变解析契约。
 */
const SAMSUNG_VOLT: Record<string, string> = {
  // 官方 RATED VOLTAGE CODE 全表（16 码）
  R: '4V',
  O: '16V',
  B: '50V',
  E: '250V',
  H: '630V',
  K: '3000V',
  Q: '6.3V',
  A: '25V',
  C: '100V',
  F: '350V',
  I: '1000V',
  P: '10V',
  L: '35V',
  D: '200V',
  G: '500V',
  J: '2000V'
  // 注：官方码表不含 Z；历史值 Z: '630V' 属无来源猜测，已移除（fail-closed）。
}

const samsungCl: ManufacturerRule = {
  id: 'samsung-cl',
  manufacturer: 'Samsung (三星)',
  category: 'mlcc',
  series: 'CL 通用MLCC',
  patterns: [
    {
      // CL10B104KB8NNNC
      regex: /^(CL)(\d{2})([A-Z])(\d{3}|[0-9]R[0-9])([BCDFGJKMZ])([A-Z0-9])([A-Z0-9]+)$/i,
      parse: (m): ParsedParam[] => [
        { name: '厂商', value: 'Samsung (三星)', description: '' },
        { name: '系列', value: 'CL 通用MLCC', description: 'Samsung MLCC' },
        { name: '封装', value: fmtMlccSize(SAMSUNG_SIZE[m[2]] || m[2]), description: 'EIA 封装' },
        { name: '容值', value: parseCapacitanceCode(m[4]), description: '标称容值' },
        { name: '耐压', value: SAMSUNG_VOLT[m[6].toUpperCase()] || m[6], description: '' },
        { name: '介质', value: SAMSUNG_DIEL[m[3].toUpperCase()] || m[3], description: '' },
        { name: '精度', value: MLCC_TOL[m[5].toUpperCase()] || m[5], description: '' }
      ]
    }
  ]
}

/** Shared immutable rule assets; registration belongs to the calling engine. */
export const ruleDefinitions: readonly ManufacturerRule[] = Object.freeze([samsungCl])
