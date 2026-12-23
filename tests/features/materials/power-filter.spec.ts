import parameters from '../../../src-tauri/catalog/parameters.json'
import { describe, expect, it } from 'vitest'
import { evaluatePowerFilter, parsePowerFilter, type PowerFilterRequest } from '@/features/materials/part-number/power-filter'

describe('power category structured pre-filter', () => {
  const dcdc = {
    inputVoltageMinV: 2.5, inputVoltageMaxV: 12,
    outputMode: 'adjustable', outputVoltageMinV: 0.8, outputVoltageMaxV: 5,
    outputCurrentMaxA: 2, topology: 'buck'
  }
  const request: PowerFilterRequest = {
    category: 'dcdc', inputMin: 2.5, inputMax: 12, outputVoltage: 5,
    outputMode: 'adjustable', outputCurrent: 2, topology: 'buck'
  }
  it('uses only declared numeric and enum schema keys', () => {
    const common = ['inputVoltageMinV', 'inputVoltageMaxV', 'outputMode', 'outputVoltageV',
      'outputVoltageMinV', 'outputVoltageMaxV', 'outputCurrentMaxA']
    for (const category of ['ldo', 'dcdc'] as const) {
      const definitions = new Map(parameters[category].map(field => [field.key, field]))
      const requiredKeys = category === 'dcdc' ? [...common, 'topology']
        : [...common, 'dropoutTypV', 'dropoutTestCurrentA', 'dropoutTestOutputVoltageV', 'dropoutTestTemperatureC']
      for (const key of requiredKeys) expect(definitions.has('specs.' + key)).toBe(true)
      for (const key of ['inputVoltageMinV', 'inputVoltageMaxV', 'outputCurrentMaxA'])
        expect(definitions.get('specs.' + key)?.strictly_positive).toBe(true)
      expect(definitions.get('specs.outputMode')?.options).toEqual(['fixed', 'adjustable'])
    }
  })
  it('accepts inclusive ranges and normalizes explicit SI or milli units', () => {
    expect(parsePowerFilter('dcdc', {
      inputMin: '2500mV', inputMax: '12 V', outputVoltage: '5', outputMode: 'adjustable',
      outputCurrent: '2000 mA', topology: 'buck'
    })).toEqual({ ok: true, request })
    expect(evaluatePowerFilter(request, dcdc)).toEqual({ status: 'match', evidence: 'insufficient', issues: [] })
  })
  it('keeps coverage independent and requires every used exact schema field', () => {
    const keys = Object.keys(dcdc).map(key => 'specs.' + key)
    expect(evaluatePowerFilter(request, dcdc, keys).evidence).toBe('covered')
    expect(evaluatePowerFilter(request, dcdc, keys.slice(1)).evidence).toBe('insufficient')
  })
  it.each([{ inputMin: 2.49 }, { inputMax: 12.01 }, { outputVoltage: 5.01 },
    { outputCurrent: 2.01 }, { topology: 'boost' as const }, { outputMode: 'fixed' as const }])(
    'rejects an independent known boundary mismatch %j', change => {
      expect(evaluatePowerFilter({ ...request, ...change }, dcdc).status).toBe('mismatch')
    }
  )
  it('does not infer mode or max values from a typical point', () => {
    expect(evaluatePowerFilter({ category: 'ldo', outputVoltage: 3.3 },
      { outputVoltageV: 3.3 }).status).toBe('unknown')
    expect(evaluatePowerFilter({ category: 'ldo', outputCurrent: 1 },
      { outputCurrentTypA: 1 }).status).toBe('unknown')
    expect(evaluatePowerFilter({ category: 'ldo', outputVoltage: 3.3 },
      { outputMode: 'fixed', outputVoltageV: 3.3 }).status).toBe('match')
    expect(evaluatePowerFilter({ category: 'ldo', outputVoltage: 3.2 },
      { outputMode: 'fixed', outputVoltageV: 3.3 }).status).toBe('mismatch')
  })
  it('rejects wrong-unit, malformed and contradictory input', () => {
    expect(parsePowerFilter('ldo', { inputMin: '1A' })).toEqual({ ok: false, field: 'inputMin' })
    expect(parsePowerFilter('ldo', { inputMin: '3V', inputMax: '2V' })).toEqual({ ok: false, field: 'inputMax' })
    expect(parsePowerFilter('ldo', { outputCurrent: '2A junk' })).toEqual({ ok: false, field: 'outputCurrent' })
    expect(parsePowerFilter('ldo', { outputVoltage: '0' })).toEqual({ ok: false, field: 'outputVoltage' })
    expect(parsePowerFilter('ldo', { topology: 'buck' })).toEqual({ ok: false, field: 'topology' })
    expect(parsePowerFilter('dcdc', { maxDropout: '200mV' })).toEqual({ ok: false, field: 'maxDropout' })
  })
  it('never extrapolates typical dropout from another current, output voltage, or temperature', () => {
    const fields = { outputVoltage: '3.3V', outputCurrent: '100mA', maxDropout: '200mV', dropoutTemperature: '25C' }
    const parsed = parsePowerFilter('ldo', fields)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) throw new Error('expected valid point')
    const ldo = { outputMode: 'fixed', outputVoltageV: 3.3, outputCurrentMaxA: 0.2,
      dropoutTypV: 0.2, dropoutTestCurrentA: 0.1, dropoutTestOutputVoltageV: 3.3, dropoutTestTemperatureC: 25 }
    expect(evaluatePowerFilter(parsed.request, ldo).status).toBe('match')
    expect(evaluatePowerFilter(parsed.request, { ...ldo, dropoutTypV: 0.201 }).status).toBe('mismatch')
    for (const override of [{ dropoutTestCurrentA: 0.2 }, { dropoutTestOutputVoltageV: 3.2 },
      { dropoutTestTemperatureC: 24 }, { dropoutTestTemperatureC: undefined }])
      expect(evaluatePowerFilter(parsed.request, { ...ldo, ...override }).status).toBe('unknown')
    expect(parsePowerFilter('ldo', { ...fields, dropoutTemperature: '' })).toEqual({ ok: false, field: 'dropoutTemperature' })
  })
  it('rejects definite bound violations on partial range specs and avoids false match on empty filters', () => {
    expect(evaluatePowerFilter({ category: 'dcdc', inputMax: 12 }, { inputVoltageMaxV: 5.5 }).status).toBe('mismatch')
    expect(evaluatePowerFilter({ category: 'dcdc', inputMin: 6 }, { inputVoltageMaxV: 5.5 }).status).toBe('mismatch')
    expect(evaluatePowerFilter({ category: 'dcdc', inputMax: 5 }, { inputVoltageMaxV: 5.5 }).status).toBe('unknown')
    expect(evaluatePowerFilter({ category: 'dcdc', inputMin: 3.3 }, { inputVoltageMinV: 4.5 }).status).toBe('mismatch')
    expect(evaluatePowerFilter({ category: 'dcdc', outputVoltage: 3.3 }, { outputMode: 'adjustable', outputVoltageMinV: 5 }).status).toBe('mismatch')
    expect(evaluatePowerFilter({ category: 'dcdc', outputVoltage: 3.3 }, { outputMode: 'adjustable', outputVoltageMinV: 0.8 }).status).toBe('unknown')
    expect(evaluatePowerFilter({ category: 'dcdc' }, {}).status).toBe('unknown')
    const fractional = parsePowerFilter('ldo', { outputVoltage: '2.1mV', outputCurrent: '4.1mA' })
    expect(fractional).toEqual({ ok: true, request: { category: 'ldo', outputVoltage: 0.0021, outputCurrent: 0.0041 } })
  })
})
