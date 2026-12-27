import { describe, expect, it } from 'vitest'
import { calculateFeedback, referenceFeedback } from '@/domain/electrical'
import {
  evaluateBuckSelection,
  evaluateBoostSelection,
  type SelectedParts
} from '@/domain/electrical'
import {
  feedbackGroups,
  formatCcmRatio,
  numericItem,
  selectionGroups
} from '@/features/calculator/presentation/selection-display'
const parts: SelectedParts = {
  l: 8.2e-6,
  cin: 22e-6,
  cout: 22e-6,
  esrIn: 0.01,
  esrOut: 0.01,
  capacityBasis: 'effective'
}
const buck = {
  vin: 12,
  vout: 3.318,
  iout: 2,
  fsw: 500000,
  deltaIl: 0.3,
  deltaVout: 0.033,
  deltaVin: 0.06,
  vref: 0.6
}
const boost = {
  vinMin: 3.3,
  vinMax: 5,
  vout: 12,
  iout: 1,
  fsw: 500000,
  deltaIl: 0.3,
  deltaVout: 0.12,
  vref: 0.6
}
function near(actual: number, expected: number) {
  expect(Math.abs(actual - expected) / Math.max(Math.abs(expected), 1e-300)).toBeLessThan(1e-10)
}
describe('反馈与分支负载', () => {
  it('选用电压、偏差、微安分压及独立功耗；负载只加一次', () => {
    const f = calculateFeedback(3.3, 0.6, 45300, 10000, 2)
    near(f.voltage, 3.318)
    near(f.deviation, 0.5454545454545)
    near(f.dividerCurrent, 0.00006)
    near(f.dividerPower, 0.00019908)
    near(f.totalCurrent, 2.00006)
    const scaled = calculateFeedback(3.3, 0.6, 453000, 100000, 0)
    near(scaled.dividerCurrent, 0.000006)
    near(scaled.dividerPower, 0.000019908)
    expect(
      feedbackGroups(scaled)[0]
        .items.map((x) => x.value)
        .join(' ')
    ).toContain('6.000 uA')
    expect(
      feedbackGroups(f)[0]
        .items.map((x) => x.value)
        .join(' ')
    ).toContain('+0.545%')
  })
  it('参考阻值可调、目标往返浮点噪声不构成偏差、0Ω提示边界可表示', () => {
    for (const target of [1.8, 13.8]) {
      const f = referenceFeedback(target, 0.6, 10000, 0)
      expect(f.voltage).toBe(target)
      expect(f.deviation).toBe(0)
      expect(() => feedbackGroups(f)).not.toThrow()
    }
    expect(referenceFeedback(3.3, 0.6, 100000, 0).rt).toBe(450000)
    expect(calculateFeedback(0.6, 0.6, 0, 10000, 0).topPower).toBe(0)
  })
  it('拒绝非法阻值、非有限与下溢', () => {
    for (const rt of [-1, Infinity])
      expect(() => calculateFeedback(3.3, 0.6, rt, 10000, 1)).toThrow()
    expect(() => calculateFeedback(3.3, 0.6, 45300, 0, 1)).toThrow()
    expect(() => calculateFeedback(3.3, 1e-200, 1, 1e200, 0)).toThrow()
  })
})
describe('Buck选用功率级', () => {
  it('使用反馈3.318V而非目标3.3V，与独立算例一致', () => {
    const r = evaluateBuckSelection(buck, parts)
    near(r.deltaIL, 0.585505609756)
    near(r.iPeak, 2.292752804878)
    near(r.iValley, 1.707247195122)
    near(r.iRms, 2.007129310297)
    near(r.outputRipple.total!, 0.012508528936)
    near(r.inputRipple.total!, 0.059299846231)
    expect(r.ccm).toBe(true)
  })
  it('未知ESR不作零，明确零保留容性估算；CCM不足和简化式不适用分别诊断', () => {
    const unknown = evaluateBuckSelection(buck, { ...parts, esrIn: null })
    expect(unknown.inputRipple.total).toBeNull()
    expect(unknown.inputRipple.meetsTarget).toBeNull()
    const zero = evaluateBuckSelection(buck, { ...parts, esrIn: 0 })
    expect(zero.inputRipple.esr).toBe(0)
    expect(zero.inputRipple.total).toBe(zero.inputRipple.capacitive)
    const unsupported = evaluateBuckSelection({ ...buck, vout: 10 }, { ...parts, l: 1e-6 })
    expect(unsupported.ccm).toBe(true)
    expect(unsupported.inputRipple.applicable).toBe(false)
    expect(unsupported.inputRipple.total).toBeNull()
    expect(evaluateBuckSelection(buck, { ...parts, l: 1e-8 }).ccm).toBe(false)
  })
})
describe('Boost选用全区间解析极值', () => {
  it('峰值与输入纹波工况不同', () => {
    const r = evaluateBoostSelection(boost, { ...parts, l: 4.7e-6 })
    near(r.iPeak, 4.787117419502)
    near(r.outputRipple.total!, 0.113780265104)
    near(r.deltaIL, 1.241134751773)
    near(r.inputRipple.capacitive!, 0.014103803997)
    expect(r.peakVin).toBe(3.3)
    expect(r.deltaVinAt).toBe(5)
  })
  it('区间内部V/2与2V/3分别检查，而非采样或只检查两端', () => {
    const r = evaluateBoostSelection({ ...boost, vinMin: 4, vinMax: 10 }, { ...parts, l: 15e-6 })
    near(r.deltaIL, 0.4)
    expect(r.deltaVinAt).toBe(6)
    expect(r.ccmVin).toBe(8)
    near(r.ccmRatio, 0.201481481481)
    expect(numericItem('CCM 比率', r.ccmRatio, '').value).toMatch(/^0\.20148148148\d+$/)
    near(r.inputRipple.capacitive!, 0.0045454545454545)
  })
  it('输出简化式专属内极值：两端适用仍须拒绝区间内部失效', () => {
    const r = evaluateBoostSelection({ ...boost, vinMin: 9, vinMax: 10 }, { ...parts, l: 4.06e-6 })
    expect(r.ccm).toBe(true)
    expect(r.outputRipple.applicable).toBe(false)
    expect(r.outputRipple.total).toBeNull()
    for (const vin of [9, 10])
      expect(
        evaluateBoostSelection({ ...boost, vinMin: vin, vinMax: vin }, { ...parts, l: 4.06e-6 })
          .outputRipple.applicable
      ).toBe(true)
  })
  it('10→12V CCM成立仍不能给输出纹波通过结论', () => {
    const r = evaluateBoostSelection({ ...boost, vinMin: 10, vinMax: 10 }, { ...parts, l: 2e-6 })
    expect(r.ccm).toBe(true)
    expect(r.outputRipple.meetsTarget).toBeNull()
  })
  it('最大 CCM 纹波比率格式化控制有效数字，且临近 2 的 CCM 比率绝不四舍五入为 2.000', () => {
    expect(formatCcmRatio(0.201481481481, true)).toBe('0.201')
    expect(formatCcmRatio(0.30000000000000004, true)).toBe('0.300')
    expect(formatCcmRatio(1.9998, true)).toBe('1.999')
    expect(formatCcmRatio(1.9999999, true)).toBe('1.999')
    expect(formatCcmRatio(2.0001, false)).toBe('2.000')
    expect(formatCcmRatio(0.0001234, true)).toBe('1.234e-4')

    const nearEdge = evaluateBuckSelection(
      { ...buck, vin: 12, vout: 5, iout: 1, fsw: 500e3 },
      { ...parts, l: 2.917e-6 }
    )
    expect(nearEdge.ccm).toBe(true)
    expect(nearEdge.ccmRatio).toBeGreaterThan(1.9995)
    expect(nearEdge.ccmRatio).toBeLessThan(2)
    const displayItem = selectionGroups(nearEdge)[0].items.find(
      (item) => item.label === '最大 CCM 纹波比率'
    )!
    expect(displayItem.value).toBe('1.999')
    expect(displayItem.value).not.toBe('2.000')
  })

  it('拒绝非法选值和数值中间量溢出', () => {
    expect(() => evaluateBoostSelection(boost, { ...parts, l: 0 })).toThrow()
    expect(() => evaluateBoostSelection(boost, { ...parts, esrIn: -1 })).toThrow()
    expect(() => evaluateBoostSelection({ ...boost, iout: 1e200 }, parts)).toThrow()
  })
})

it('转换器工作台拒绝溢出，保留极小正值与直接反馈真零', () => {
  expect(() => numericItem('峰值', Number.MAX_VALUE * 1.2, 'A')).toThrow()
  expect(numericItem('电感', 1e-30, 'H').value).toBe('1.000e-30 H')
  expect(numericItem('反馈', 0, 'Ω').value).toBe('0 Ω')
})
