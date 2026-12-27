import { t, tr, type PlainLocaleMessageKey } from '@/composables/useLocale'
import { passiveCalculatorLanguage } from './passive-calculator-language'

const labels: Readonly<Record<string, PlainLocaleMessageKey>> = {
  请先修正当前输入再切换单位: 'calculator.correct-the-current-input-before-changing-units',
  '单位换算失败：倍率非法': 'calculator.unit-conversion-failed-invalid-scale',
  '单位换算结果不可表示，已保持原值':
    'calculator.converted-value-cannot-be-represented-original-value-kept',
  '存在空值、未完成或非法数值，请检查标红字段':
    'calculator.check-the-highlighted-fields-for-missing-incomplete-or-invalid-values',
  '保存预设失败：存在空值、未完成或非法数值':
    'calculator.cannot-save-a-preset-with-missing-incomplete-or-invalid-values',
  参数预设已保存: 'calculator.preset-saved',
  参数数据不完整: 'calculator.incomplete-parameter-data',
  '保存预设失败：': 'calculator.could-not-save-preset',
  暂无已保存的预设: 'calculator.no-saved-preset',
  '读取预设失败：': 'calculator.could-not-read-preset',
  '恢复预设失败：数据损坏或不适用于当前工具，已保留当前输入':
    'calculator.the-preset-is-invalid-for-this-tool-current-inputs-were',
  '已恢复参数预设，会话设置已重置': 'calculator.preset-restored-and-session-settings-reset',
  '已恢复原参数；会话选用值与模式已重置为参考状态':
    'calculator.parameters-restored-session-choices-and-mode-reset',
  已恢复参数预设: 'calculator.preset-restored',
  'Boost 升压转换器计算': 'calculator.boost-converter-calculator',
  'Buck 降压转换器计算': 'calculator.buck-converter-calculator',
  'Boost 快速纹波验算': 'calculator.boost-ripple-check',
  'Buck 快速纹波验算': 'calculator.buck-ripple-check',
  开关频率: 'calculator.switching-frequency',
  目标输出: 'calculator.target-output',
  外部负载: 'calculator.external-load',
  '反馈基准 Vref': 'calculator.feedback-reference-vref',
  电感纹波比: 'calculator.inductor-ripple-ratio',
  输出纹波目标: 'calculator.output-ripple-target',
  输入纹波目标: 'calculator.input-ripple-target',
  '最低输入电压 Vin': 'calculator.minimum-input-voltage-vin',
  '最高输入电压 Vin': 'calculator.maximum-input-voltage-vin',
  '输入电压 Vin': 'calculator.input-voltage-vin',
  '输入电压 Vin 范围': 'calculator.input-voltage-range-vin',
  '饱和电流 Isat': 'calculator.saturation-current-isat',
  '温升电流 Irms': 'calculator.thermal-rms-current-irms',
  '直流电阻 DCR': 'calculator.dc-resistance-dcr',
  '输入电容 ESR': 'calculator.input-capacitor-esr',
  '输出电容 ESR': 'calculator.output-capacitor-esr',
  '已手动修改参数，解除原厂料号绑定':
    'calculator.manual-edit-disconnected-the-original-part-binding',
  '请填写完整数值：': 'calculator.enter-a-complete-number-for',
  须为有限的非负数值: 'calculator.must-be-finite-and-nonnegative',
  须为有限的正数值: 'calculator.must-be-finite-and-positive',
  '反馈自动选配已更新阻值，解除原绑定料号':
    'calculator.automatic-feedback-pairing-updated-the-resistance-and-cleared-its-original',
  已保存工况和纹波目标: 'calculator.operating-conditions-and-ripple-targets-saved',
  '保存预设失败：工况或纹波目标包含未完成或非法数值':
    'calculator.operating-conditions-or-ripple-targets-contain-incomplete-or-invalid-values',
  '已恢复工况和纹波目标，元件已恢复会话默认值':
    'calculator.operating-conditions-and-ripple-targets-restored-parts-reset-to-session',
  '电感纹波比必须小于 2': 'calculator.inductor-ripple-ratio-must-be-less-than-2',
  最低输入电压须小于或等于最高输入电压:
    'calculator.minimum-input-voltage-must-not-exceed-the-maximum',
  'Boost 要求最高 Vin 低于标称回算输出':
    'calculator.boost-requires-maximum-vin-below-nominal-calculated-output',
  'Buck 要求标称回算输出低于 Vin': 'calculator.buck-requires-nominal-calculated-output-below-vin',
  '峰值低于 Isat': 'calculator.peak-current-below-isat',
  '峰值达到或超过 Isat': 'calculator.peak-current-meets-or-exceeds-isat',
  'RMS 电流在 Irms 内': 'calculator.rms-current-within-irms',
  'RMS 电流超过 Irms': 'calculator.rms-current-exceeds-irms',
  两只阻值可独立调整: 'calculator.the-two-resistor-values-are-independently-adjustable',
  直接反馈: 'calculator.direct-feedback',
  '无法配平，保留当前阻值': 'calculator.no-valid-pair-existing-resistances-kept',
  '最接近的 E96 阻值仍超出 ±1%': 'calculator.closest-e96-resistance-is-outside-1',
  'E96 选配 · 标称偏差在 ±1% 内': 'calculator.e96-pair-nominal-error-within-1',
  未核查: 'calculator.not-checked',
  简化纹波模型不适用: 'calculator.simplified-ripple-model-does-not-apply',
  '仅容性项 · ESR 未知': 'calculator.capacitive-contribution-only-esr-unknown',
  保守估算: 'calculator.conservative-estimate',
  估算不超过目标: 'calculator.estimate-within-target',
  估算超过目标: 'calculator.estimate-exceeds-target',
  占空比: 'calculator.duty-cycle',
  输入纹波: 'calculator.input-ripple',
  输出纹波: 'calculator.output-ripple',
  '连续导通 CCM': 'calculator.continuous-conduction-ccm',
  成立: 'calculator.valid',
  不适用: 'calculator.not-applicable',
  全输入范围: 'calculator.entire-input-range',
  当前工况: 'calculator.current-operating-conditions',
  '最不利 Vin ': 'calculator.worst-case-vin-2',
  '当前工况无法保持 CCM': 'calculator.ccm-cannot-be-maintained-at-these-conditions',
  '输入区间内存在非 CCM 工况': 'calculator.part-of-the-input-range-is-outside-ccm',
  参考值在当前单位下不可表示: 'calculator.reference-cannot-be-represented-in-this-unit',
  '已采用理论参考值，解除原厂料号绑定':
    'calculator.applied-theoretical-reference-and-cleared-original-part-binding',
  请先修正当前输入再跳转选型匹配:
    'calculator.correct-the-current-input-before-opening-part-selection',
  '当前电容输入按工作条件有效容值设定；规格匹配按标称容值查找，MLCC 存在直流偏置降容，请适当增大标称容值或提高耐压。':
    'calculator.this-input-uses-effective-capacitance-at-operating-conditions-selection-searches',
  '规格匹配按标称容值精确查找；MLCC 直流偏置下有效容值会下降，请结合耐压与介质留足余量。':
    'calculator.selection-matches-nominal-capacitance-mlcc-effective-capacitance-falls-under-dc',
  单位: 'calculator.unit',
  工作状态: 'calculator.operating-state',
  '最大占空比 (Vin=min)': 'calculator.maximum-duty-cycle-vin-min',
  '最小占空比 (Vin=max)': 'calculator.minimum-duty-cycle-vin-max',
  电感峰值电流: 'calculator.inductor-peak-current',
  '电感 RMS 电流': 'calculator.inductor-rms-current',
  估算功耗: 'calculator.estimated-power-loss',
  电感计算参考: 'calculator.inductor-design-reference',
  参考电感值: 'calculator.reference-inductance',
  峰值电流余量参考: 'calculator.peak-current-with-design-margin',
  电容计算参考: 'calculator.capacitor-design-reference',
  输出电容: 'calculator.output-capacitor',
  '输入电容 (经验参考)': 'calculator.input-capacitor-rule-of-thumb',
  '沿用 2×Cout 经验值，不是公式下限': 'calculator.uses-the-2-cout-rule-of-thumb-not-a-calculated',
  反馈网络: 'calculator.feedback-network',
  '上端电阻 Rfbt': 'calculator.upper-resistor-rfbt',
  '下端电阻 Rfbb': 'calculator.lower-resistor-rfbb',
  电感纹波电流: 'calculator.inductor-ripple-current',
  '当前条件的计算参考；仍需核对芯片允许范围':
    'calculator.design-reference-for-these-conditions-check-the-ic-limits',
  '留 30% 余量': 'calculator.allows-30-margin',
  '需满足 ESR 要求': 'calculator.must-satisfy-esr-requirements',
  输入电容: 'calculator.input-capacitor',
  '靠近 IC 引脚放置': 'calculator.place-close-to-the-ic-pins',
  '接 Vout': 'calculator.connect-to-vout',
  接地: 'calculator.connect-to-ground',
  未填写: 'calculator.not-entered',
  'Buck 降压电路及元件选值': 'calculator.buck-circuit-and-component-values',
  'Boost 升压电路及元件选值': 'calculator.boost-circuit-and-component-values',
  编辑: 'calculator.edit',
  电路计算工具目录: 'calculator.circuit-calculator-directory',
  电路计算工具导航: 'calculator.circuit-calculator-navigation',
  '上次计算（参数已修改，请重新计算）': 'calculator.previous-result-inputs-changed-calculate-again',
  计算依据: 'calculator.calculation-basis',
  '已有预设（保存时间未知）': 'calculator.a-preset-exists-save-time-unknown',
  '已保存于 ': 'calculator.saved-at',
  已保存的预设损坏或不适用于当前工具: 'calculator.the-saved-preset-is-damaged-or-incompatible',
  无法读取已保存的预设: 'calculator.could-not-read-the-saved-preset',
  '复制失败，请手动复制': 'calculator.copy-failed-copy-the-value-manually',
  合成容量: 'calculator.combined-capacitance',
  工作电感: 'calculator.operating-inductance',
  '电感 L': 'calculator.inductor-l',
  '输入电容 Cin': 'calculator.input-capacitor-cin',
  '输出电容 Cout': 'calculator.output-capacitor-cout',
  '反馈上端电阻 Rt': 'calculator.upper-feedback-resistor-rt',
  '反馈下端电阻 Rb': 'calculator.lower-feedback-resistor-rb',
  'Rt 阻值': 'calculator.rt-resistance',
  'Rb 阻值': 'calculator.rb-resistance'
}

export function calculatorText(label: string): string {
  const world = Object.prototype.hasOwnProperty.call(labels, label) ? labels[label] : undefined
  const passive = Object.prototype.hasOwnProperty.call(passiveCalculatorLanguage, label)
    ? passiveCalculatorLanguage[label]
    : undefined
  const key = world ?? passive
  return key ? t(key) : label
}

const errors: Readonly<Record<string, PlainLocaleMessageKey>> = {
  '输入电压必须满足 0 < VinMin ≤ VinMax < Vout':
    'calculator.input-voltages-must-satisfy-0-vinmin-vinmax-vout',
  反馈参考电压不得大于输出电压:
    'calculator.feedback-reference-voltage-cannot-exceed-output-voltage',
  '纹波比率必须小于 2': 'calculator.ripple-ratio-must-be-less-than-2',
  '整个输入电压范围无法保持 CCM，请调整参数':
    'calculator.ccm-cannot-be-maintained-across-the-input-range-adjust-the',
  '计算结果不可表示：占空比': 'calculator.duty-cycle-cannot-be-represented',
  '输出电压必须小于输入电压（0< Vout < Vin）':
    'calculator.output-voltage-must-be-lower-than-input-voltage-0-vout',
  '反馈参考电压不得大于输出电压（0< Vref ≤ Vout）':
    'calculator.feedback-reference-voltage-cannot-exceed-output-voltage-0-vref-vout',
  '纹波比率必须小于 2（峰峰值/平均值比，临界为 2）':
    'calculator.peak-to-peak-ripple-divided-by-average-current-must-be',
  '未知 Class-D 滤波接法': 'calculator.unknown-class-d-filter-connection',
  标准值量化结果不可表示: 'calculator.standard-value-rounding-result-cannot-be-represented',
  '计算结果不可表示：反馈电压增量': 'calculator.feedback-voltage-increment-cannot-be-represented',
  '计算结果不可表示：目标偏差': 'calculator.target-deviation-cannot-be-represented',
  反馈参考电压不得大于目标输出电压:
    'calculator.feedback-reference-voltage-cannot-exceed-target-output-voltage',
  '未知 LC 计算模式': 'calculator.unknown-lc-calculation-mode',
  '未知 LDO 输出模式': 'calculator.unknown-ldo-output-mode',
  环境温度与最大结温必须为有限数值:
    'calculator.ambient-temperature-and-maximum-junction-temperature-must-be-finite',
  '最大允许结温 Tj(max) 必须高于环境温度 Ta':
    'calculator.maximum-junction-temperature-tj-max-must-exceed-ambient-temperature-ta',
  '目标输出电压必须低于输入电压（0 < Vout < Vin）':
    'calculator.target-output-voltage-must-be-below-input-voltage-0-vout',
  '反馈基准电压 Vfb 不得大于目标输出电压':
    'calculator.feedback-reference-voltage-vfb-cannot-exceed-target-output-voltage',
  '可调回算输出电压必须低于输入电压 Vin':
    'calculator.calculated-adjustable-output-voltage-must-be-below-vin',
  结温估算结果不可表示: 'calculator.estimated-junction-temperature-cannot-be-represented',
  电阻功耗必须为非负有限值: 'calculator.resistor-power-must-be-finite-and-nonnegative',
  '功率降额系数须为有限数且 ≥ 1': 'calculator.power-derating-factor-must-be-finite-and-at-least-1',
  降额后所需功率不可表示: 'calculator.required-derated-power-cannot-be-represented',
  '电压必须满足 0 ≤ Vdc ≤ Vpeak': 'calculator.voltages-must-satisfy-0-vdc-vpeak',
  并接前的振铃频率必须高于并接后:
    'calculator.unloaded-ringing-frequency-must-exceed-loaded-ringing-frequency',
  '目标输出电压必须小于输入电压（0 < Vout < Vin）':
    'calculator.target-output-voltage-must-be-below-input-voltage-0-vout-2',
  分压电阻配对结果不可表示: 'calculator.divider-resistor-pair-cannot-be-represented',
  目标输出电压不得高于输入电压: 'calculator.target-output-voltage-cannot-exceed-input-voltage',
  '负载压降 Vf 必须小于供电电压 Vsupply': 'calculator.load-voltage-drop-vf-must-be-below-vsupply',
  未知纹波拓扑: 'calculator.unknown-ripple-topology',
  'ESR 必须为非负有限值': 'calculator.esr-must-be-finite-and-nonnegative',
  并联数量必须为正安全整数: 'calculator.parallel-part-count-must-be-a-positive-safe-integer',
  输入输出电压不符合当前拓扑: 'calculator.input-and-output-voltages-do-not-match-this-topology',
  '当前工作点不满足 CCM，请调整参数':
    'calculator.this-operating-point-is-outside-ccm-adjust-the-inputs',
  电容数值依据无效: 'calculator.invalid-capacitance-basis',
  'Buck 电压、反馈或参考纹波比率超出有效域':
    'calculator.buck-voltage-feedback-or-reference-ripple-ratio-is-outside-its',
  'Boost 电压、反馈或参考纹波比率超出有效域':
    'calculator.boost-voltage-feedback-or-reference-ripple-ratio-is-outside-its'
}

export function calculatorError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  const known = Object.prototype.hasOwnProperty.call(errors, message) ? errors[message] : undefined
  const prefix = '未知标准值序列：'
  if (message.startsWith(prefix))
    return tr(message, 'Unknown standard value series: ' + message.slice(prefix.length))
  return known ? t(known) : message
}
