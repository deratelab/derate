import { ElectricalCalculationError } from './calculation-error'
/**
 * RC 吸收电路 (Snubber) 计算器
 *
 * 用于抑制开关节点振铃，典型应用：反激/正激/推挽的开关管漏极
 *
 * 原理：
 * - Cs 吸收振铃能量，建议等于寄生电容 Cp
 * - Rs 阻尼振铃，Rs = 1 / (2π × fr × Cp)
 * - ΔV 能量功率估算：假设跨压为 Vpeak−Vdc，每周期一次完整充放电
 */

import { assertNumbers, positive } from '@/shared/numbers'

/** RC Snubber 输入参数 */
export interface SnubberInput {
  fr: number // 振铃频率 (Hz)
  cp: number // 寄生电容 (F)，通常为 MOSFET Coss + 变压器寄生
  vpeak: number // 振铃峰值电压 (V)
  vdc: number // 直流母线电压 (V)
  fsw: number // 开关频率 (Hz)
}

/** RC Snubber 计算结果 */
export interface SnubberResult {
  cs: number // 吸收电容 (F)
  rs: number // 吸收电阻 (Ω)
  rsPower: number // 假设跨压为 ΔV 且每周期完整充放电时的能量功率估算 (W)
}

/** RC Snubber 计算 */
export function calculateSnubber(input: SnubberInput): SnubberResult {
  const { fr, cp, vpeak, vdc, fsw } = input
  positive(fr, '振铃频率')
  positive(cp, '寄生电容')
  positive(fsw, '开关频率')
  if (!Number.isFinite(vdc) || vdc < 0 || !Number.isFinite(vpeak) || vpeak < vdc)
    throw new ElectricalCalculationError(
      'voltages-must-satisfy-0-vdc-vpeak',
      '电压必须满足 0 ≤ Vdc ≤ Vpeak'
    )
  const pi = Math.PI

  // 当前模型以 Cp 作为外加吸收电容 Cs 的参考值。
  const cs = cp

  // Rs = 1 / (2π × fr × Cp)
  const rs = 1 / positive(2 * pi * fr * cp, '阻尼电阻分母')

  // 假设电容跨压为 ΔV、每周期一次完整充放电；不代表总损耗或器件额定功率。
  const rsPower = snubberEnergyPower(cs, vpeak - vdc, fsw)

  assertNumbers({ cs, rs, rsPower }, ['rsPower'])
  return { cs, rs, rsPower }
}

/** 完整充放电模型的能量功率估算，不是总损耗或额定功率。 */
export function snubberEnergyPower(cs: number, deltaV: number, fsw: number): number {
  if (deltaV === 0) return 0
  const energy = positive(cs * positive(deltaV * deltaV, '电压差平方'), '周期能量')
  return positive(energy * fsw, '能量功率估算')
}

/** 在同一 A–B 节点并接已知试验电容，按寄生电感近似不变估算 Cp。 */
export function estimateSnubberParasiticCapacitance(
  originalFrequency: number,
  loadedFrequency: number,
  addedCapacitance: number
): number {
  positive(originalFrequency, '并接前振铃频率')
  positive(loadedFrequency, '并接后振铃频率')
  positive(addedCapacitance, '试验电容 Cadd')
  if (originalFrequency <= loadedFrequency)
    throw new ElectricalCalculationError(
      'unloaded-ringing-frequency-must-exceed-loaded-ringing-frequency',
      '并接前的振铃频率必须高于并接后'
    )

  // (f₀/f₁)²−1 = (f₀/f₁−1)(f₀/f₁+1)；近似等频时先相减保留频差。
  const ratioDelta = (originalFrequency - loadedFrequency) / loadedFrequency
  const denominator = positive(ratioDelta * (ratioDelta + 2), '频率比平方差')
  return positive(addedCapacitance / denominator, '寄生电容估算')
}
