import type { CalcPresetPayload } from './calcPreset'
export interface UnitOption {
  /** 显示标签 */
  label: string
  /** 该单位到 SI 基准单位的倍率 (例: kHz → Hz = 1000, μH → H = 1e-6) */
  scale: number
}

export interface InputField {
  /** 字段 key */
  key: string
  /** 显示标签 */
  label: string
  /** 默认单位标签 (有 unitOptions 时用作默认) */
  unit: string
  /** 可选单位列表 (提供后显示单位选择器) */
  unitOptions?: UnitOption[]
  /** 提示信息 */
  hint?: string
  /** 输入类型 */
  type?: 'number' | 'select'
  /** 下拉选项 (type=select 时) */
  options?: { label: string; value: string | number }[]
  /** 步进 */
  step?: number
}

export type CalculatorInputProps = {
  fields: InputField[]
  /** 页头已承载统一预设菜单时隐藏面板底部重复预设按钮。 */
  hidePresets?: boolean
  /** 显式预设命名空间；未传时回退至路由推导命名空间。 */
  presetNamespace?: string
  /** 预设校验通过后的前置钩子：返回 false 取消恢复，返回 'handled' 表示宿主已接管。 */
  beforeRestorePreset?: (
    payload: CalcPresetPayload
  ) => boolean | 'handled' | Promise<boolean | 'handled'>
  /** 完整工具字段，仅用于预设校验；默认使用 fields。 */
  presetFields?: InputField[]
  /** 指定时仅这些字段持久化；其它字段由页面维护会话状态。 */
  persistedFields?: InputField[]
  modelValue: Record<string, number | string>
  defaults?: CalcPresetPayload
  /** 当前各字段选中的单位 scale (由父组件维护) */
  unitScales?: Record<string, number>
}
export type CalculatorInputEmit = {
  (e: 'update:modelValue', v: Record<string, number | string>): void
  (e: 'update:unitScales', v: Record<string, number>): void
  (e: 'preset-restored'): void
  (e: 'reset-defaults'): void
  (e: 'draft-validity', valid: boolean): void
  (e: 'field-edit', key: string): void
}
