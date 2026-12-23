import parameters from '../../../src-tauri/catalog/parameters.json'
import { describe, expect, it } from 'vitest'
import { categoryCapabilities, supportsPassiveLinkage } from '@/domain/part-number'

describe('category capabilities', () => {
  it.each(['resistor', 'mlcc', 'inductor'])('keeps the full passive workflow for %s', category => {
    expect(Object.values(categoryCapabilities(category))).toEqual(Array(8).fill(true))
    expect(supportsPassiveLinkage(category)).toBe(true)
  })

  it.each(['mcu', 'charger'])('retains only read access for %s', category => {
    expect(categoryCapabilities(category)).toEqual({
      exact: true, keyword: true, filter: false, compare: true,
      parse: false, generate: false, recommend: false, linkage: false
    })
    expect(supportsPassiveLinkage(category)).toBe(false)
  })

  it.each(['dcdc', 'ldo'])('enables %s power filtering without authority', category => {
    expect(categoryCapabilities(category)).toEqual({
      exact: true, keyword: true, filter: true, compare: true,
      parse: false, generate: false, recommend: false, linkage: false
    })
  })

  it('matches the seven Catalog parameter schema keys without opening unknown capabilities', () => {
    expect(Object.keys(parameters).sort()).toEqual(['charger', 'dcdc', 'inductor', 'ldo', 'mcu', 'mlcc', 'resistor'])
    for (const [schema, fields] of Object.entries(parameters)) {
      expect(categoryCapabilities(schema).exact).toBe(true)
      expect(new Set(fields.map(field => field.key)).size).toBe(fields.length)
    }
  })

  it.each(['other', '', 'constructor', '__proto__'])('fails closed for %s', category => {
    expect(Object.values(categoryCapabilities(category))).toEqual(Array(8).fill(false))
  })
})
