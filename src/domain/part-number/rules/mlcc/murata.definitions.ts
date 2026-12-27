/**
 * Murata 村田 MLCC 料号规则
 *
 * 系列：GRM（通用）/ GCM（车规）/ GRJ（软端）
 * 例：GRM188R71H104KA01 → 0603, 100nF, ±10%, 50V, X7R
 */
import type { ManufacturerRule, ParsedParam } from '../../types'
import { fmtMlccSize } from '@/shared/units/component-units'
import { MLCC_VOLT, MLCC_DIEL, MLCC_TOL, parseCapacitanceCode } from './shared'

/**
 * 厚度位 → 展示值。
 * 数字码为十分之一毫米（`8` → `0.8mm`）；字母码（0805/1206 等实际使用 `B`/`C`）
 * 无公开的毫米换算，按原码展示，不由 parser 猜测尺寸。
 */
function formatThickness(code: string): string {
  return /^\d$/.test(code) ? `${parseInt(code) / 10}mm` : code
}

const murataGrm: ManufacturerRule = {
  id: 'murata-grm',
  manufacturer: 'Murata (村田)',
  category: 'mlcc',
  series: 'GRM 通用MLCC',
  patterns: [
    {
      // GRM188R71H104KA01 / GCM188R71H104KA01 / GRJ188R71H104KA01
      // 厚度位接受字母码（0805/1206 实际使用 B/C 等），不再限于数字
      regex:
        /^(GRM|GCM|GRJ)(\d{2})([A-Z0-9])([A-Z0-9]{2,3})([0-9][A-Z])(\d{3}|[0-9]R[0-9])([BCDFGJKMZ])([A-Z0-9])(\d{2})$/i,
      parse: (m): ParsedParam[] => [
        { name: '厂商', value: 'Murata (村田)', description: '' },
        {
          name: '系列',
          value:
            m[1].toUpperCase() === 'GCM'
              ? 'GCM 车规MLCC'
              : m[1].toUpperCase() === 'GRJ'
                ? 'GRJ 软端MLCC'
                : 'GRM 通用MLCC',
          description: 'Murata MLCC'
        },
        { name: '封装', value: fmtMlccSize(m[2]), description: 'EIA 封装' },
        { name: '厚度', value: formatThickness(m[3]), description: '标称厚度' },
        { name: '容值', value: parseCapacitanceCode(m[6]), description: '标称容值' },
        { name: '耐压', value: MLCC_VOLT[m[5].toUpperCase()] || m[5], description: '' },
        { name: '介质', value: MLCC_DIEL[m[4].toUpperCase()] || m[4], description: '' },
        { name: '精度', value: MLCC_TOL[m[7].toUpperCase()] || m[7], description: '' }
      ]
    }
  ]
}

/** Shared immutable rule assets; registration belongs to the calling engine. */
export const ruleDefinitions: readonly ManufacturerRule[] = Object.freeze([murataGrm])
