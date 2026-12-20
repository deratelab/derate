import { describe, expect, it } from 'vitest'
import {
  calculateCurrentLimit,
  calculateCurrentSense,
  calculateDivider,
  formatCurrentLimitResult,
  formatCurrentSenseResult,
  formatDividerResult,
  formatResistorNetworkCopyText,
  pairDividerResistor
} from '@/features/calculator/presentation/resistor-network'

describe('通用分压 / 限流 / 采样电阻计算引擎', () => {
  it('分压网络支持 E96 与 E24 配对并计算功耗与标准功率档', () => {
    const paired96 = pairDividerResistor(12, 3.3, 'r2', 10e3, 'E96')
    expect(paired96.r1).toBe(26100)
    expect(Math.abs(paired96.deviationPct)).toBeLessThan(1)

    const paired24 = pairDividerResistor(12, 3.3, 'r2', 10e3, 'E24')
    expect(paired24.r1).toBe(27000)

    const res = calculateDivider(
      { vin: 12, voutTarget: 3.3, series: 'E96', derating: 2 },
      { anchor: 'r2', r1: paired96.r1, r2: paired96.r2 }
    )
    expect(res.voutActual).toBeCloseTo((12 * 10e3) / (26.1e3 + 10e3), 5)
    expect(res.r1PowerTier?.standardPower).toBe('1/32W')
    expect(formatDividerResult(res)).toHaveLength(2)
  })

  it('限流电阻计算理论值、标准值偏差与功耗降额档', () => {
    const res = calculateCurrentLimit({
      vSupply: 5,
      vForward: 2.0,
      iTarget: 0.01,
      series: 'E24',
      derating: 2
    })
    expect(res.rIdeal).toBeCloseTo(300, 6)
    expect(res.standard.nominal).toBe(300)
    expect(res.powerW).toBeCloseTo(0.03, 6)
    expect(res.powerTier?.standardPower).toBe('1/16W') // 0.06W -> 1/16W (0.0625W)
    expect(formatCurrentLimitResult(res)).toHaveLength(1)
  })

  it('电流采样电阻计算 mΩ 阻值与高功耗超档判定', () => {
    const normal = calculateCurrentSense({
      iMax: 2,
      vSenseTarget: 0.1,
      series: 'E24',
      derating: 2
    })
    expect(normal.rIdeal).toBeCloseTo(0.05, 6)
    expect(normal.standard.nominal).toBeCloseTo(0.051, 6)
    expect(normal.powerW).toBeCloseTo(4 * 0.051, 6)
    expect(normal.powerTier?.standardPower).toBe('1/2W') // 0.408W -> 1/2W
    expect(formatCurrentSenseResult(normal)).toHaveLength(1)

    const highPower = calculateCurrentSense({
      iMax: 10,
      vSenseTarget: 0.1,
      series: 'E24',
      derating: 2
    })
    expect(highPower.powerTier).toBeNull() // 1W * 2 = 2W > 1W max
  })

  it('复制文本序列化保留所有电阻功耗、跨压与降额功率档明细', () => {
    const div = calculateDivider(
      { vin: 12, voutTarget: 3.3, series: 'E96', derating: 2 },
      { anchor: 'r2', r1: 26.1e3, r2: 10e3 }
    )
    const divText = formatResistorNetworkCopyText(formatDividerResult(div))
    expect(divText).toContain('【分压网络结果】')
    expect(divText).toContain('【电阻功耗与耐压参考】')
    expect(divText).toContain('上端电阻 R1')
    expect(divText).toContain('下端电阻 R2')
    expect(divText).toContain('跨压')
    expect(divText).toContain('功耗')
    expect(divText).toContain('1/32W')

    const limit = calculateCurrentLimit({
      vSupply: 5,
      vForward: 2.0,
      iTarget: 0.01,
      series: 'E24',
      derating: 2
    })
    const limitText = formatResistorNetworkCopyText(formatCurrentLimitResult(limit))
    expect(limitText).toContain('电阻功耗')
    expect(limitText).toContain('1/16W')
  })

  it('高阻低功耗分压（100kΩ / 1MΩ）自动切换 µA / µW 单位，不再误报显示归零，极端超大阻值仍拦截', () => {
    // Vin = 12 V, Vout = 3.3 V, R2 = 100 kΩ -> E96 R1 = 261 kΩ
    const paired100k = pairDividerResistor(12, 3.3, 'r2', 100e3, 'E96')
    expect(paired100k.r1).toBe(261e3)
    const div100k = calculateDivider(
      { vin: 12, voutTarget: 3.3, series: 'E96', derating: 2 },
      { anchor: 'r2', r1: paired100k.r1, r2: paired100k.r2 }
    )
    const groups100k = formatDividerResult(div100k)
    const text100k = formatResistorNetworkCopyText(groups100k)
    expect(text100k).toContain('33.24 µA')
    expect(text100k).toContain('398.89 µW')
    expect(text100k).toContain('288.40 µW')

    // 兆欧级分压：Vin = 12 V, Vout = 3.3 V, R2 = 1 MΩ -> E96 R1 = 2.61 MΩ
    const paired1m = pairDividerResistor(12, 3.3, 'r2', 1e6, 'E96')
    expect(paired1m.r1).toBe(2.61e6)
    const div1m = calculateDivider(
      { vin: 12, voutTarget: 3.3, series: 'E96', derating: 2 },
      { anchor: 'r2', r1: paired1m.r1, r2: paired1m.r2 }
    )
    const text1m = formatResistorNetworkCopyText(formatDividerResult(div1m))
    expect(text1m).toContain('3.32 µA')
    expect(text1m).toContain('39.89 µW')

    // 极端超大阻值导致电流真实下溢为 0 或显示归零时仍抛出拦截
    expect(() =>
      calculateDivider(
        { vin: 12, voutTarget: 3.3, series: 'E96', derating: 2 },
        { anchor: 'r2', r1: 1e308, r2: 1e308 }
      )
    ).toThrow()
    const tinyDiv = calculateDivider(
      { vin: 12, voutTarget: 3.3, series: 'E96', derating: 2 },
      { anchor: 'r2', r1: 2.61e16, r2: 1e16 }
    )
    expect(() => formatDividerResult(tinyDiv)).toThrow(/归零/)
  })

  it('调大功率降额系数跨越 31.25 mW 时建议标准功率档正确升档且不改变阻值求解', () => {
    const lowDerating = calculateCurrentLimit({
      vSupply: 5,
      vForward: 2.0,
      iTarget: 0.01,
      series: 'E24',
      derating: 1
    })
    const highDerating = calculateCurrentLimit({
      vSupply: 5,
      vForward: 2.0,
      iTarget: 0.01,
      series: 'E24',
      derating: 2
    })
    expect(lowDerating.rActual).toBe(highDerating.rActual)
    expect(lowDerating.powerTier?.standardPower).toBe('1/32W')
    expect(highDerating.powerTier?.standardPower).toBe('1/16W')
  })
})
