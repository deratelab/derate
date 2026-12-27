import { PACKAGE_POWER_OPTIONS } from '@/domain/part-number/package-config'
import { parsePower } from '@/shared/units/component-units'
import { selectResistorPowerTier, type QuantizedPowerTier } from '@/domain/electrical'

export {
  type ESeriesName,
  E12,
  E24,
  E96,
  E_SERIES_TABLES,
  type ESeriesQuantization,
  quantizeESeries,
  STANDARD_CAPACITOR_VOLTAGES_V,
  recommendCapacitorVoltageV,
  type QuantizedPowerTier
} from '@/domain/electrical'

/** 保持规格表单现有的有序封装档及功率文本解析。 */
export function quantizeResistorPowerTier(
  actualW: number,
  derating = 2
): QuantizedPowerTier | null {
  function* ratings() {
    for (const option of PACKAGE_POWER_OPTIONS) yield { option, ratedW: parsePower(option) }
  }
  return selectResistorPowerTier(actualW, derating, ratings())
}

function cleanNumberString(value: number, sigDigits = 4): string {
  const rounded = Number(value.toPrecision(sigDigits))
  if (!Number.isFinite(rounded)) return value.toExponential(2)
  return String(rounded)
}

/** 格式化为阻/容/感「规格匹配」表单可直接解析的紧凑单位文本 */
export function formatSpecFormValue(
  siValue: number,
  kind: 'resistance' | 'capacitance' | 'inductance' | 'voltage' | 'current' | 'dcr'
): string {
  if (!Number.isFinite(siValue)) return ''
  if (kind === 'resistance') {
    if (siValue === 0) return '0Ω'
    if (siValue < 0) return ''
    if (siValue >= 1e6) return `${cleanNumberString(siValue / 1e6)}MΩ`
    if (siValue >= 1e3) return `${cleanNumberString(siValue / 1e3)}kΩ`
    if (siValue >= 1) return `${cleanNumberString(siValue)}Ω`
    return `${cleanNumberString(siValue * 1e3)}mΩ`
  }
  if (siValue <= 0) return ''
  if (kind === 'capacitance') {
    if (siValue >= 1e-6) return `${cleanNumberString(siValue * 1e6)}uF`
    if (siValue >= 1e-9) return `${cleanNumberString(siValue * 1e9)}nF`
    return `${cleanNumberString(siValue * 1e12)}pF`
  }
  if (kind === 'inductance') {
    if (siValue >= 1) return `${cleanNumberString(siValue)}H`
    if (siValue >= 1e-3) return `${cleanNumberString(siValue * 1e3)}mH`
    if (siValue >= 1e-6) return `${cleanNumberString(siValue * 1e6)}uH`
    return `${cleanNumberString(siValue * 1e9)}nH`
  }
  if (kind === 'voltage') {
    if (siValue >= 1000) return `${cleanNumberString(siValue / 1000)}kV`
    return `${cleanNumberString(siValue)}V`
  }
  if (kind === 'dcr') {
    if (siValue >= 1) return `${cleanNumberString(siValue)}Ω`
    return `${cleanNumberString(siValue * 1e3)}mΩ`
  }
  // current
  if (siValue >= 1) return `${cleanNumberString(siValue, 3)}A`
  return `${cleanNumberString(siValue * 1e3, 3)}mA`
}
