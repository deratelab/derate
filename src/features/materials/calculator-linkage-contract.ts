/**
 * 计算器 ↔ 物料选型交接使用的稳定规格草稿字段契约。
 *
 * 属于应用/领域层类型，不依赖页面组件或页面表单实现；字段值保持原始草稿字符串，
 * 不承载解析、校验或业务规则。
 */
export interface CalculatorLinkageFormFields {
  resistance: string
  power: string
  inductance: string
  dcr: string
  current: string
  capacitance: string
  voltage: string
  dielectric: string
  pkg: string
  tolerance: string
  series: string
}
