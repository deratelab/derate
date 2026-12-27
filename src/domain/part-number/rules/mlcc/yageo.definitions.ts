/**
 * Yageo 国巨 MLCC 料号规则
 *
 * 系列：CC（通用，EIA 尺寸直接出现在料号中）
 * 例：CC0603KRX7R9BB104 → 0603, 100nF, ±10%, 50V, X7R
 */
import type { ManufacturerRule, ParsedParam } from '../../types'
import { fmtMlccSize } from '@/shared/units/component-units'
import { MLCC_TOL, parseCapacitanceCode } from './shared'

/** Yageo 耐压码 → 展示值 */
const YAGEO_VOLT: Record<string, string> = {
  '4R': '4V',
  '5R': '6.3V',
  '6R': '6.3V',
  '8R': '25V',
  '9A': '10V',
  '9C': '16V',
  '9E': '25V',
  '9B': '50V',
  '2A': '100V',
  '2E': '250V'
}

/** Yageo 介质码（全码）→ 归一展示 */
const YAGEO_DIEL: Record<string, string> = {
  NP0: 'C0G(NP0)',
  NPO: 'C0G(NP0)',
  C0G: 'C0G(NP0)',
  X5R: 'X5R',
  X7R: 'X7R',
  X6S: 'X6S',
  X7S: 'X7S',
  X8R: 'X8R',
  Y5V: 'Y5V'
}

const yageoCc: ManufacturerRule = {
  id: 'yageo-cc',
  manufacturer: 'Yageo (国巨)',
  category: 'mlcc',
  series: 'CC 通用MLCC',
  patterns: [
    {
      // CC0603KRX7R9BB104
      // 介质段同时接受 `NP0` 与 `NPO`：Yageo 料号实际使用字母 O（合法编码），
      // 不将 catalog 改写为 NP0，而在 parser 侧识别。
      regex:
        /^(CC)(\d{4})([BCDFGJKMZ])([A-Z0-9])(C0G|NP0|NPO|X5R|X6S|X7R|X7S|X8R|Y5V)([0-9][A-Z])([A-Z0-9]?)(\d{3}|[0-9]R[0-9])$/i,
      parse: (m): ParsedParam[] => [
        { name: '厂商', value: 'Yageo (国巨)', description: '' },
        { name: '系列', value: 'CC 通用MLCC', description: 'Yageo MLCC' },
        { name: '封装', value: fmtMlccSize(m[2]), description: 'EIA 封装' },
        { name: '容值', value: parseCapacitanceCode(m[8]), description: '标称容值' },
        { name: '耐压', value: YAGEO_VOLT[m[6].toUpperCase()] || m[6], description: '' },
        { name: '介质', value: YAGEO_DIEL[m[5].toUpperCase()] || m[5], description: '' },
        { name: '精度', value: MLCC_TOL[m[3].toUpperCase()] || m[3], description: '' }
      ]
    }
  ]
}

/** Shared immutable rule assets; registration belongs to the calling engine. */
export const ruleDefinitions: readonly ManufacturerRule[] = Object.freeze([yageoCc])
