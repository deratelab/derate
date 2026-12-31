import type { CalculatorLinkageFormFields } from '@/features/materials/calculator-linkage-contract'

/** 规格草稿字段：controller、表单和契约测试共用；不承载领域解析规则。 */
export type SpecFormState = CalculatorLinkageFormFields

/** Existing selectable inductor size codes. They are labels, not inferred metric dimensions. */
export const INDUCTOR_PACKAGE_OPTIONS = [
  '0603',
  '0805',
  '1008',
  '1210',
  '2016',
  '2520',
  '3225',
  '4018',
  '4020',
  '5040',
  '6045'
] as const
