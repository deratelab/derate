/** Rule adapters and bundled reference fact projections. */
import { parsePower, parseVoltage, tolerancePercentOf } from '@/shared/units'
import { decimalKey } from '@/features/catalog-records/verification'
import type { BusinessParseMatch } from '@/domain/part-number/rule-core'
import {
  decimalFromNumber,
  manufacturersForCategory,
  resolveManufacturerId,
  shiftDecimal,
  type BusinessFact,
  type ManufacturerId,
  type PartCategory,
  type PartDatabaseEntry,
  type RuleCandidate,
  type RuleIdentity
} from '@/domain/part-number'
import { readResistorParams } from './categories/resistor/projection'
import { readMlccParams } from './categories/mlcc/projection'
import { readInductorParams } from './categories/inductor/projection'

export function parsedBusinessFact(match: BusinessParseMatch): BusinessFact {
  const params = match.parameters
  const numeric: NonNullable<PartDatabaseEntry['numeric']> = {}
  const specs: Record<string, string> = {}
  const common = (fields: { package?: string; tolerance?: string }) => {
    if (fields.package) specs.size = fields.package
    if (fields.tolerance) {
      specs.tolerance = fields.tolerance
      const tolerance = tolerancePercentOf(fields.tolerance)
      if (tolerance !== null && Number.isFinite(tolerance)) numeric.tolerancePercent = tolerance
    }
  }
  if (match.category === 'resistor') {
    const fields = readResistorParams(params)
    if (fields.value && Number.isFinite(fields.value.spec.resistance))
      numeric.resistanceOhm = fields.value.spec.resistance
    if (fields.power) numeric.ratedPowerW = fields.power.value
    if (fields.value) specs.resistance = fields.value.display
    common(fields)
    if (fields.power) specs.power = fields.power.display
  } else if (match.category === 'mlcc') {
    const fields = readMlccParams(params)
    if (fields.value && Number.isFinite(fields.value.value))
      numeric.capacitanceF = fields.value.value
    if (fields.voltage && Number.isFinite(fields.voltage.value))
      numeric.ratedVoltageV = fields.voltage.value
    if (fields.value) specs.capacitance = fields.value.display
    common(fields)
    if (fields.voltage) specs.voltage = fields.voltage.display
    if (fields.dielectric) specs.dielectric = fields.dielectric
  } else {
    const fields = readInductorParams(params)
    if (fields.value && Number.isFinite(fields.value.value))
      numeric.inductanceH = fields.value.value
    if (fields.value) specs.inductance = fields.value.display
    common(fields)
    if (fields.dcr !== undefined) {
      numeric.dcrOhm = fields.dcr
      specs.dcr = decimalFromNumber(fields.dcr) + 'Ω'
    }
    for (const dimension of ['rated', 'saturation', 'rms'] as const) {
      const amps = fields.current?.[dimension]
      if (amps === undefined) continue
      numeric[`${dimension}CurrentA`] = amps
      specs[`${dimension}Current`] = amps + 'A'
    }
  }
  return {
    identity: `rule:${match.ruleId}@${match.ruleVersion}:${match.patternIndex}:${match.partNumber}`,
    source: 'rule-parsed',
    parameterSupport: 'supported',
    entry: {
      partNumber: match.partNumber,
      manufacturer: match.manufacturer,
      category: match.category,
      series: match.series,
      description: params.map((param) => param.name + '=' + param.value).join(';'),
      keywords: [],
      numeric,
      specs
    },
    evidence: { kind: 'rule-parsed', match }
  }
}
export function generatedBusinessFact(candidate: RuleCandidate, rule: RuleIdentity): BusinessFact {
  const fields = candidate.fields
  const category = candidate.categoryId as PartCategory
  if (category !== 'resistor' && category !== 'mlcc')
    throw new Error('generation-category-unsupported')
  const numeric: NonNullable<PartDatabaseEntry['numeric']> = {}
  const specs: Record<string, string> = { size: fields.package }
  if (fields.tolerance) specs.tolerance = fields.tolerance
  if (category === 'resistor') {
    const ohms = Number(fields.resistanceOhm)
    const key = decimalKey(fields.resistanceOhm)
    if (key === null || !Number.isFinite(ohms) || ohms < 0 || (ohms === 0 && key !== '0'))
      throw new Error('generated-resistance-invalid')
    numeric.resistanceOhm = ohms
    const power = parsePower(fields.derivedPower ?? '')
    if (power > 0) numeric.ratedPowerW = power
    specs.resistance = fields.resistanceOhm + ' Ω'
    if (fields.derivedPower) specs.power = fields.derivedPower
  } else {
    const key = decimalKey(fields.capacitanceF)
    const farads = Number(fields.capacitanceF)
    if (key === null || !Number.isFinite(farads) || farads <= 0)
      throw new Error('generated-capacitance-invalid')
    numeric.capacitanceF = farads
    const voltage = parseVoltage(fields.voltage ?? '')
    if (voltage > 0 && Number.isFinite(voltage)) numeric.ratedVoltageV = voltage
    const [digits, exponent] = key.split('e')
    specs.capacitance = shiftDecimal(digits, Number(exponent ?? 0)) + 'F'
    if (fields.voltage) specs.voltage = fields.voltage
    if (fields.dielectric) specs.dielectric = fields.dielectric
  }
  const tolerance = tolerancePercentOf(fields.tolerance ?? '')
  if (tolerance !== null) numeric.tolerancePercent = tolerance
  const manufacturer =
    manufacturersForCategory(category).find((identity) => identity.id === candidate.manufacturerId)
      ?.aliases[0] ?? candidate.manufacturerId
  return {
    identity: `generated:${rule.ruleId}@${rule.ruleVersion}:${candidate.partNumber}`,
    source: 'rule-generated',
    parameterSupport: 'supported',
    entry: {
      partNumber: candidate.partNumber,
      manufacturer,
      category,
      series: candidate.seriesCode,
      description: '',
      keywords: [],
      numeric,
      specs,
      catalogPreferenceId: candidate.manufacturerId as ManufacturerId
    },
    evidence: { kind: 'rule-derived', rule, candidate }
  }
}
export function parsedBusinessCandidate(match: BusinessParseMatch): RuleCandidate {
  const fields: Record<string, string> = {}
  if (match.category === 'resistor') {
    const read = readResistorParams(match.parameters)
    if (read.value) fields.resistanceOhm = String(read.value.spec.resistance)
    if (read.package) fields.package = read.package
    if (read.tolerance) fields.tolerance = read.tolerance
    if (read.power) fields.derivedPower = read.power.display
  } else if (match.category === 'mlcc') {
    const read = readMlccParams(match.parameters)
    if (read.value) fields.capacitanceF = String(read.value.value)
    if (read.package) fields.package = read.package
    if (read.tolerance) fields.tolerance = read.tolerance
    if (read.voltage) fields.voltage = String(read.voltage.value) + 'V'
    if (read.dielectric) fields.dielectric = read.dielectric
  }
  return {
    partNumber: match.partNumber,
    manufacturerId: resolveManufacturerId(match.manufacturer, match.category) ?? '',
    categoryId: match.category,
    seriesCode: match.series,
    fields,
    assumptions: ['原规则参数解析，不证明 SKU 或供货'],
    evidence: null
  }
}
export function bundledBusinessFacts(
  entries: readonly PartDatabaseEntry[],
  source: { readonly module: string; readonly sha256: string }
): readonly BusinessFact[] {
  // A bundle is comparison/reference material; legacy provenance cannot elevate it.
  return entries.map((entry, index) => ({
    identity: `bundle:${source.sha256}:${index}`,
    source: 'bundled-unverified',
    parameterSupport: 'supported',
    entry: {
      partNumber: entry.partNumber,
      manufacturer: entry.manufacturer,
      category: entry.category,
      series: entry.series,
      description: entry.description,
      keywords: [...entry.keywords],
      specs: { ...entry.specs }
    },
    evidence: { ...source, index }
  }))
}
