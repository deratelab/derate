/**
 * TDK MLCC 料号规则
 *
 * 系列：C（通用，metric 尺寸）
 * 例：C1608X7R1H104K080AA → 0603, 100nF, ±10%, 50V, X7R
 */
import type { ManufacturerRule, ParsedParam } from '../../types'
import { fmtMlccSize } from '@/shared/units/component-units'
import { MLCC_VOLT, MLCC_TOL, parseCapacitanceCode } from './shared'

/** 介质码（TDK 直接用全码）→ 归一展示 */
const TDK_DIEL: Record<string, string> = {
  C0G: 'C0G(NP0)',
  NP0: 'C0G(NP0)',
  X5R: 'X5R',
  X7R: 'X7R',
  X6S: 'X6S',
  X7S: 'X7S',
  X8R: 'X8R',
  Y5V: 'Y5V'
}

const tdkC: ManufacturerRule = {
  id: 'tdk-c',
  manufacturer: 'TDK',
  category: 'mlcc',
  series: 'C 通用MLCC',
  patterns: [
    {
      // C1608X7R1H104K080AA
      regex:
        /^(C)(\d{4})(C0G|NP0|X5R|X6S|X7R|X7S|X8R|Y5V)([0-9][A-Z])(\d{3}|[0-9]R[0-9])([BCDFGJKMZ])([A-Z0-9]*)$/i,
      parse: (m): ParsedParam[] => [
        { name: '厂商', value: 'TDK', description: '' },
        { name: '系列', value: 'C 通用MLCC', description: 'TDK MLCC' },
        { name: '封装', value: fmtMlccSize(m[2]), description: 'EIA 封装' },
        { name: '容值', value: parseCapacitanceCode(m[5]), description: '标称容值' },
        { name: '耐压', value: MLCC_VOLT[m[4].toUpperCase()] || m[4], description: '' },
        { name: '介质', value: TDK_DIEL[m[3].toUpperCase()] || m[3], description: '' },
        { name: '精度', value: MLCC_TOL[m[6].toUpperCase()] || m[6], description: '' }
      ]
    }
  ]
}

/** Shared immutable rule assets; registration belongs to the calling engine. */
export const ruleDefinitions: readonly ManufacturerRule[] = Object.freeze([tdkC])
