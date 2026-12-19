import { checkedGroups, formatValue, type CalcResultGroup, type CalcResult } from './common'
import type { FeedbackResult } from './feedback'
import type { SelectionResult, RippleCheck } from './selection'
/** 分压的微安/微瓦也须通过现有显示归零保护。 */
export function numericItem(label: string, n: number, unit: string, precision = 3): CalcResult {
  const formatted = unit ? formatValue(Math.abs(n), unit, precision) : String(Math.abs(n))
  const value =
    n !== 0 && Number.parseFloat(formatted) === 0
      ? Math.abs(n).toExponential(3) + (unit ? ' ' + unit : '')
      : formatted
  checkedGroups([{ title: '', items: [{ label, value, unit: '' }] }], n === 0 ? [label] : [])
  return { label, value: n < 0 ? '-' + value : value, unit: '' }
}
export function formatCcmRatio(ratio: number, ccm: boolean): string {
  if (!Number.isFinite(ratio) || ratio < 0) {
    throw new Error('最大 CCM 纹波比率无效')
  }
  if (ratio === 0) return '0'
  if (ratio < 0.0005) return ratio.toExponential(3)
  if (ratio >= 1000) return ratio.toPrecision(4)
  const rounded = ratio.toFixed(3)
  // 底层严格以 ratio < 2 判 CCM；临近边界（如 1.9998）不得四舍五入显示为 2.000 而与结论矛盾。
  if (ccm && ratio < 2 && Number(rounded) >= 2) {
    return (Math.floor(ratio * 1000) / 1000).toFixed(3)
  }
  return rounded
}

export function formatFeedbackDeviation(deviation: number): string {
  const value =
    deviation === 0
      ? '0'
      : Math.abs(deviation) < 0.0005
        ? deviation.toExponential(3)
        : deviation.toFixed(3)
  return (deviation > 0 ? '+' : '') + value + '%'
}

export function feedbackGroups(f: FeedbackResult): CalcResultGroup[] {
  return [
    {
      title: '反馈与负载（标称模型）',
      items: [
        numericItem('输出电压', f.voltage, 'V'),
        {
          label: '相对目标偏差',
          value: formatFeedbackDeviation(f.deviation),
          unit: ''
        },
        numericItem('外部负载电流', f.externalCurrent, 'A'),
        numericItem('分压电流', f.dividerCurrent, 'A'),
        {
          ...numericItem('功率级总输出电流', f.totalCurrent, 'A', 6),
          description: '外部负载 + 分压电流'
        },
        numericItem('上端电阻功耗', f.topPower, 'W'),
        numericItem('下端电阻功耗', f.bottomPower, 'W'),
        numericItem('分压网络功耗', f.dividerPower, 'W')
      ]
    }
  ]
}
function rippleGroup(title: string, r: RippleCheck): CalcResultGroup {
  const items: CalcResult[] = [numericItem('估算工况 Vin', r.vin, 'V')]
  if (!r.applicable)
    items.push({
      label: '模型适用性',
      value: '简化模型不适用／未核查',
      unit: '',
      description:
        'CCM 是必要条件；本位置电容电流过零条件不满足时，不能用简化容性式给出完整峰峰纹波。'
    })
  else {
    if (r.capacitive !== null) items.push(numericItem('容性纹波贡献', r.capacitive, 'V'))
    items.push(
      r.esr === null
        ? { label: 'ESR 贡献', value: '未知；总纹波未核查', unit: '' }
        : numericItem('ESR 纹波贡献', r.esr, 'V')
    )
    if (r.total !== null) items.push(numericItem('保守纹波估算', r.total, 'V'))
    if (r.target !== null)
      items.push(numericItem('纹波目标', r.target, 'V'), {
        label: '目标比较',
        value:
          r.meetsTarget === null
            ? '未核查'
            : r.meetsTarget
              ? '当前估算不超过目标'
              : '当前估算超过目标',
        unit: ''
      })
    else items.push({ label: '目标比较', value: '未设置输入纹波目标', unit: '' })
  }
  return { title, items }
}
export function selectionGroups(
  r: SelectionResult,
  basis = { cin: r.parts.capacityBasis, cout: r.parts.capacityBasis }
): CalcResultGroup[] {
  return [
    {
      title: '选用功率级与 CCM',
      items: [
        numericItem('实际使用 L', r.parts.l, 'H'),
        numericItem('实际使用 Cin', r.parts.cin, 'F'),
        numericItem('实际使用 Cout', r.parts.cout, 'F'),
        {
          label: 'Cin 容量依据',
          value: basis.cin === 'effective' ? '工作条件有效容量' : '按标称值假定',
          unit: ''
        },
        {
          label: 'Cout 容量依据',
          value: basis.cout === 'effective' ? '工作条件有效容量' : '按标称值假定',
          unit: ''
        },
        numericItem('最大峰峰电感电流', r.deltaIL, 'A'),
        numericItem('最大纹波工况 Vin', r.deltaVinAt, 'V'),
        ...(r.ccm
          ? [
              numericItem('峰值电感电流', r.iPeak, 'A'),
              numericItem('谷值电流（CCM 核查工况）', r.iValley, 'A'),
              numericItem('RMS 电感电流', r.iRms, 'A'),
              numericItem('峰值/RMS 工况 Vin', r.peakVin, 'V')
            ]
          : []),
        {
          label: '最大 CCM 纹波比率',
          value: formatCcmRatio(r.ccmRatio, r.ccm),
          unit: ''
        },
        numericItem('CCM 最不利工况 Vin', r.ccmVin, 'V'),
        {
          label: 'CCM 适用性',
          value: r.ccm
            ? '全输入范围 CCM（当前模型）'
            : '无法保持全范围 CCM；纹波模型未核查，不计算 DCM',
          unit: ''
        }
      ]
    },
    rippleGroup('输入纹波校核', r.inputRipple),
    rippleGroup('输出纹波校核', r.outputRipple)
  ]
}
