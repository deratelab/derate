/**
 * LC 滤波器计算器
 *
 * 三种互算模式求出 LC 特征频率或元件值；可选纯阻负载用于幅频分析。
 *
 * fc = 1 / (2π × √(L×C))
 */

import { positive, assertNumbers, checkedGroups, CalcResultGroup, formatFreq, formatInductance, formatCapacitance, formatResistance } from './common'

/** LC 计算模式 */
export type LcMode = 'calc-fc' | 'calc-l' | 'calc-c'

/** LC 滤波器输入参数 */
export interface LcInput {
  mode: LcMode
  fc: number        // 特征频率 (Hz)
  l: number         // 电感 (H)
  c: number         // 电容 (F)
  z: number         // 保留旧输入结构的占位值；非负载，不参与计算
}

/** LC 滤波器计算结果 */
export interface LcResult {
  fc: number        // 特征频率 (Hz)
  l: number         // 电感 (H)
  c: number         // 电容 (F)
  z0: number        // 特性阻抗 (Ω) = sqrt(L/C)
  fcLow: number     // 保留旧结果结构的占位值，不代表截止频率
}

export const LC_READOUT_FREQUENCY = 20e3

export interface LcResponse {
  naturalFrequency: number
  cutoffFrequency: number
  dampingTerm: number   // 1/Q = sqrt(L/C) / R_load
  gainAt20kHz: number
}

/** 默认 LC 参数 */
export function defaultLcInput(): LcInput {
  return {
    mode: 'calc-fc',
    fc: 100e3,
    l: 10e-6,
    c: 100e-9,
    z: 50
  }
}

/** LC 滤波器计算 */
export function calculateLc(input: LcInput): LcResult {
  if (!['calc-fc', 'calc-l', 'calc-c'].includes(input.mode)) throw new Error('未知 LC 计算模式')
  if (input.mode !== 'calc-fc') positive(input.fc, '特征频率')
  if (input.mode !== 'calc-l') positive(input.l, '电感')
  if (input.mode !== 'calc-c') positive(input.c, '电容')
  const pi = Math.PI

  let fc = input.fc
  let l = input.l
  let c = input.c

  switch (input.mode) {
    case 'calc-fc':
      // 已知 L 和 C，计算 fc
      fc = 1 / (2 * pi * Math.sqrt(positive(l * c, 'LC 乘积')))
      break
    case 'calc-l':
      // 已知 fc 和 C，计算 L
      l = 1 / (positive(positive(4 * pi * pi * fc * fc, '频率平方') * c, 'LC 分母'))
      break
    case 'calc-c':
      // 已知 fc 和 L，计算 C
      c = 1 / (positive(positive(4 * pi * pi * fc * fc, '频率平方') * l, 'LC 分母'))
      break
  }

  const z0 = Math.sqrt(positive(l / c, '特性阻抗比值'))

  assertNumbers({ fc, l, c, z0 })
  return { fc, l, c, z0, fcLow: 0 }
}

/** 理想电压源、串联 L、并联 C 和纯阻负载，低频增益为 1。 */
export function calculateLcResponse(result: LcResult, resistance: number): LcResponse {
  const dampingTerm = positive(result.z0 / positive(resistance, '纯阻负载'), '阻尼项')
  const naturalFrequency = positive(result.fc, '特征频率')
  // 令 x = f/f₀，|H|² = 1/2 等价于 (x²)² + (d²−2)x² − 1 = 0。
  // 大阻尼用等价的分母形式，避免 d² 溢出和正根的减法消去。
  let cutoffRatio: number
  if (dampingTerm >= 2) {
    const inverseDamping = 1 / dampingTerm
    const inverseSquared = inverseDamping ** 2
    const b = 1 - 2 * inverseSquared
    cutoffRatio = inverseDamping * Math.sqrt(2 / (Math.hypot(b, 2 * inverseSquared) + b))
  } else {
    const b = dampingTerm ** 2 - 2
    cutoffRatio = Math.sqrt((Math.hypot(b, 2) - b) / 2)
  }
  return {
    naturalFrequency,
    cutoffFrequency: positive(naturalFrequency * cutoffRatio, '−3 dB 频率'),
    dampingTerm,
    gainAt20kHz: lcGainDb(naturalFrequency, dampingTerm, LC_READOUT_FREQUENCY)
  }
}

/** |H|⁻¹ = hypot(1−x², x/Q)。在对数域合并两项，避免极端阻尼或频率下溢出。 */
export function lcGainDb(naturalFrequency: number, dampingTerm: number, frequency: number): number {
  positive(frequency, '频率')
  positive(naturalFrequency, '特征频率')
  positive(dampingTerm, '阻尼项')
  const relativeDelta = (frequency - naturalFrequency) / naturalFrequency
  const logX = Math.abs(relativeDelta) < 0.5
    ? Math.log1p(relativeDelta)
    : Math.log(frequency) - Math.log(naturalFrequency)
  const logImaginary = logX + Math.log(dampingTerm)
  if (logX < -Math.LN2 && logImaginary < 0) {
    // 接近单位增益时，直接用 log1p 处理 |H|⁻² 相对 1 的微小偏差。
    const xSquared = Math.exp(2 * logX)
    const delta = dampingTerm < 2
      ? xSquared * (xSquared + (dampingTerm - Math.SQRT2) * (dampingTerm + Math.SQRT2))
      : Math.exp(2 * logImaginary) + xSquared * (xSquared - 2)
    return -10 * Math.log1p(delta) / Math.LN10
  }
  const logReal = logX > 350 ? 2 * logX : Math.log(Math.abs(Math.expm1(2 * logX)))
  const logScale = Math.max(logReal, logImaginary)
  const scaled = Math.hypot(Math.exp(logReal - logScale), Math.exp(logImaginary - logScale))
  return -20 * (logScale + Math.log(scaled)) / Math.LN10
}

export function formatLcResponseFrequency(frequency: number): string {
  return frequency < 0.1 || frequency >= 1e9 ? `${frequency.toExponential(2)} Hz` : formatFreq(frequency)
}

/** 格式化 LC 结果 */
export function formatLcResult(r: LcResult): CalcResultGroup[] {
  return checkedGroups([
    {
      title: '滤波器参数',
      items: [
        { label: 'LC 特征频率 f₀', value: formatFreq(r.fc), unit: '' },
        { label: '电感值', value: formatInductance(r.l), unit: '' },
        { label: '电容值', value: formatCapacitance(r.c), unit: '' },
        { label: '特性阻抗', value: formatResistance(r.z0), unit: '' }
      ]
    },
    {
      title: '设计参考',
      items: [
        { label: '周期 T = 1/f₀', value: `${positive(positive(1 / r.fc, '周期') * 1e6, '显示周期').toFixed(2)}`, unit: 'μs' },
        { label: '角频率 ω₀', value: `${(positive(2 * Math.PI * r.fc, '角频率') / 1e3).toFixed(2)}`, unit: 'k rad/s' }
      ]
    }
  ])
}
