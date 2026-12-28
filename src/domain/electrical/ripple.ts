import { ElectricalCalculationError } from './calculation-error'
/**
 * 开关电源输出纹波估算
 *
 * 支持 BUCK 和 BOOST 两种拓扑
 *
 * Buck 输出电压纹波 ΔVout = ΔIL / (8 × fsw × Cout) + ΔIL × ESR
 *   第一部分：电容容值贡献
 *   第二部分：ESR 贡献
 */

import { assertNumbers, positive } from '@/shared/numbers'

/** 支持拓扑 */
export type Topology = 'buck' | 'boost'

/** 纹波估算输入参数 */
export interface RippleInput {
  topology: Topology
  vin: number // 输入电压 (V)
  vout: number // 输出电压 (V)
  iout: number // 输出电流 (A)
  fsw: number // 开关频率 (Hz)
  l: number // 电感值 (H)
  cout: number // 输出电容值 (F)
  esr: number // 输出电容 ESR (Ω)
  numCaps: number // 并联电容数量
}

/** 纹波估算结果 */
export interface RippleResult {
  dutyCycle: number // 占空比
  deltaIl: number // 电感纹波电流 (A)
  rippleCap: number // 容值贡献纹波 (V)
  rippleEsr: number // ESR 贡献纹波 (V)
  rippleTotal: number // 总纹波 (V)
  rippleTotalPct: number // 纹波占比 (%)
  topology: Topology // 格式化说明绑定计算时拓扑
}

/** 纹波估算 */
export function calculateRipple(input: RippleInput): RippleResult {
  const { topology, vin, vout, iout, fsw, l, cout, esr, numCaps } = input

  if (topology !== 'buck' && topology !== 'boost')
    throw new ElectricalCalculationError('unknown-ripple-topology', '未知纹波拓扑')
  assertNumbers({
    输入电压: vin,
    输出电压: vout,
    输出电流: iout,
    开关频率: fsw,
    电感值: l,
    输出电容: cout
  })
  if (!Number.isFinite(esr) || esr < 0)
    throw new ElectricalCalculationError(
      'esr-must-be-finite-and-nonnegative',
      'ESR 必须为非负有限值'
    )
  if (!Number.isSafeInteger(numCaps) || numCaps <= 0)
    throw new ElectricalCalculationError(
      'parallel-part-count-must-be-a-positive-safe-integer',
      '并联数量必须为正安全整数'
    )
  if (topology === 'buck' ? !(vout < vin) : !(vin < vout))
    throw new ElectricalCalculationError(
      'input-and-output-voltages-do-not-match-this-topology',
      '输入输出电压不符合当前拓扑'
    )

  // 占空比
  const dutyCycle = topology === 'buck' ? vout / vin : 1 - vin / vout

  // 电感纹波电流
  const voltSeconds = topology === 'buck' ? (vin - vout) * dutyCycle : vin * dutyCycle
  const deltaIl = positive(voltSeconds / positive(l * fsw, '电感频率乘积'), '电感纹波')
  const average =
    topology === 'buck'
      ? iout
      : positive(iout / positive(1 - dutyCycle, '导通比例'), '平均电感电流')
  if (!(deltaIl / average < 2))
    throw new ElectricalCalculationError(
      'this-operating-point-is-outside-ccm-adjust-the-inputs',
      '当前工作点不满足 CCM，请调整参数'
    )

  // 有效电容值 (多并联)
  const coutEff = positive(cout * numCaps, '并联电容')
  const esrEff = esr / numCaps

  // 容值贡献: ΔV = ΔIL / (8 × fsw × Cout)
  const rippleCap =
    topology === 'buck'
      ? deltaIl / positive(8 * fsw * coutEff, '容值纹波分母')
      : positive(iout * dutyCycle, '电容放电电流') / positive(fsw * coutEff, '容值纹波分母')

  // ESR 贡献: ΔV = ΔIL × ESR
  const rippleEsr =
    esr === 0
      ? 0
      : positive(
          (topology === 'buck' ? deltaIl : positive(average + deltaIl / 2, '电感峰值电流')) *
            positive(esrEff, '有效 ESR'),
          'ESR 纹波'
        )

  // 总纹波 (电压叠加，非方和根，保守估算)
  const rippleTotal = rippleCap + rippleEsr

  // 百分比
  const rippleTotalPct = (rippleTotal / vout) * 100

  assertNumbers(
    { dutyCycle, deltaIl, rippleCap, rippleEsr, rippleTotal, rippleTotalPct },
    esr === 0 ? ['rippleEsr'] : []
  )
  if (!(dutyCycle < 1))
    throw new ElectricalCalculationError(
      'duty-cycle-cannot-be-represented',
      '计算结果不可表示：占空比'
    )
  return { dutyCycle, deltaIl, rippleCap, rippleEsr, rippleTotal, rippleTotalPct, topology }
}
