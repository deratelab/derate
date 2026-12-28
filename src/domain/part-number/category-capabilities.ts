import type { PartCategory, RuleCategory } from './types'

export interface CategoryCapabilities {
  readonly exact: boolean
  readonly keyword: boolean
  readonly filter: boolean
  readonly compare: boolean
  readonly parse: boolean
  readonly generate: boolean
  readonly recommend: boolean
  readonly linkage: boolean
}

const unknown = Object.freeze({
  exact: false,
  keyword: false,
  filter: false,
  compare: false,
  parse: false,
  generate: false,
  recommend: false,
  linkage: false
})
const readOnly = Object.freeze({ ...unknown, exact: true, keyword: true, compare: true })
const power = Object.freeze({ ...readOnly, filter: true })
const passive = Object.freeze({
  ...readOnly,
  filter: true,
  parse: true,
  generate: true,
  recommend: true,
  linkage: true
})
const capabilities: Readonly<Record<PartCategory, CategoryCapabilities>> = Object.freeze({
  resistor: passive,
  mlcc: passive,
  inductor: passive,
  mcu: readOnly,
  dcdc: power,
  ldo: power,
  charger: readOnly
})

export function categoryCapabilities(category: string): CategoryCapabilities {
  return Object.prototype.hasOwnProperty.call(capabilities, category)
    ? capabilities[category as PartCategory]
    : unknown
}

export function supportsPassiveLinkage(category: string): category is RuleCategory {
  return categoryCapabilities(category).linkage
}
