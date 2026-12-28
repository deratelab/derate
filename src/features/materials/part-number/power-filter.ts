export type PowerCategory = 'dcdc' | 'ldo'

export interface PowerFilterFields {
  inputMin?: string
  inputMax?: string
  outputVoltage?: string
  outputMode?: string
  outputCurrent?: string
  topology?: string
  maxDropout?: string
  dropoutTemperature?: string
}

export interface PowerFilterRequest {
  category: PowerCategory
  inputMin?: number
  inputMax?: number
  outputVoltage?: number
  outputMode?: 'fixed' | 'adjustable'
  outputCurrent?: number
  topology?: 'buck' | 'boost' | 'buck_boost'
  maxDropout?: number
  dropoutTemperature?: number
}

export type PowerFilterParse =
  | { ok: true; request: PowerFilterRequest }
  | { ok: false; field: keyof PowerFilterFields }

const quantities = [
  'inputMin',
  'inputMax',
  'outputVoltage',
  'outputCurrent',
  'maxDropout',
  'dropoutTemperature'
] as const

function quantity(text: string, kind: 'V' | 'A' | 'C'): number | undefined {
  const match = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*(m?[VA]|°?C)?$/.exec(text.trim())
  if (!match) return undefined
  const suffix = match[2]
  if (suffix && suffix !== kind && suffix !== (kind === 'C' ? '°C' : 'm' + kind)) return undefined
  const value = suffix === 'mV' || suffix === 'mA' ? Number(`${match[1]}e-3`) : Number(match[1])
  return Number.isFinite(value) && (kind === 'C' ? value >= -273.15 : value > 0) ? value : undefined
}

export function parsePowerFilter(
  category: PowerCategory,
  fields: PowerFilterFields
): PowerFilterParse {
  const request: PowerFilterRequest = { category }
  for (const field of quantities) {
    const text = fields[field]?.trim()
    if (!text) continue
    if (category === 'dcdc' && (field === 'maxDropout' || field === 'dropoutTemperature'))
      return { ok: false, field }
    const value = quantity(
      text,
      field === 'outputCurrent' ? 'A' : field === 'dropoutTemperature' ? 'C' : 'V'
    )
    if (value === undefined) return { ok: false, field }
    request[field] = value
  }
  if (
    request.inputMin !== undefined &&
    request.inputMax !== undefined &&
    request.inputMin > request.inputMax
  )
    return { ok: false, field: 'inputMax' }
  if (fields.outputMode) {
    if (fields.outputMode !== 'fixed' && fields.outputMode !== 'adjustable')
      return { ok: false, field: 'outputMode' }
    request.outputMode = fields.outputMode
  }
  if (fields.topology) {
    if (
      category !== 'dcdc' ||
      !(['buck', 'boost', 'buck_boost'] as const).some((value) => value === fields.topology)
    )
      return { ok: false, field: 'topology' }
    request.topology = fields.topology as PowerFilterRequest['topology']
  }
  // A typical dropout point is meaningful only at explicit test conditions.
  if (request.maxDropout !== undefined) {
    if (request.outputVoltage === undefined) return { ok: false, field: 'outputVoltage' }
    if (request.outputCurrent === undefined) return { ok: false, field: 'outputCurrent' }
    if (request.dropoutTemperature === undefined) return { ok: false, field: 'dropoutTemperature' }
  } else if (request.dropoutTemperature !== undefined) return { ok: false, field: 'maxDropout' }
  return { ok: true, request }
}

export type PowerFilterIssue = Readonly<{
  fields: readonly string[]
  status: 'mismatch' | 'unknown'
}>
export interface PowerFilterResult {
  readonly status: 'match' | 'mismatch' | 'unknown'
  readonly evidence: 'covered' | 'insufficient'
  readonly issues: readonly PowerFilterIssue[]
}

/** Technical pre-filter only. Coverage is descriptive; it cannot grant recommendation authority. */
export function evaluatePowerFilter(
  request: PowerFilterRequest,
  specs: Readonly<Record<string, unknown>>,
  coveredFields: readonly string[] = []
): PowerFilterResult {
  const issues: PowerFilterIssue[] = []
  const needed = new Set<string>()
  const read = (name: string, temperature = false): number | undefined => {
    const value = specs[name]
    return typeof value === 'number' &&
      Number.isFinite(value) &&
      (temperature ? value >= -273.15 : value > 0)
      ? value
      : undefined
  }
  function check(fields: readonly string[], pass: boolean | undefined) {
    const keys = fields.map((field) => 'specs.' + field)
    keys.forEach((key) => needed.add(key))
    if (pass !== true)
      issues.push({ fields: keys, status: pass === undefined ? 'unknown' : 'mismatch' })
  }
  if (request.inputMin !== undefined || request.inputMax !== undefined) {
    const min = read('inputVoltageMinV'),
      max = read('inputVoltageMaxV')
    let pass: boolean | undefined
    if (min !== undefined && max !== undefined && min > max) {
      pass = undefined
    } else if (
      (request.inputMin !== undefined &&
        ((min !== undefined && request.inputMin < min) ||
          (max !== undefined && request.inputMin > max))) ||
      (request.inputMax !== undefined &&
        ((min !== undefined && request.inputMax < min) ||
          (max !== undefined && request.inputMax > max)))
    ) {
      pass = false
    } else if (min !== undefined && max !== undefined) {
      pass = true
    }
    check(['inputVoltageMinV', 'inputVoltageMaxV'], pass)
  }
  const mode = specs.outputMode
  if (request.outputMode !== undefined)
    check(
      ['outputMode'],
      mode !== 'fixed' && mode !== 'adjustable' ? undefined : mode === request.outputMode
    )
  if (request.outputVoltage !== undefined) {
    if (mode === 'fixed') {
      const voltage = read('outputVoltageV')
      check(
        ['outputMode', 'outputVoltageV'],
        voltage === undefined ? undefined : voltage === request.outputVoltage
      )
    } else if (mode === 'adjustable') {
      const min = read('outputVoltageMinV'),
        max = read('outputVoltageMaxV')
      let pass: boolean | undefined
      if (min !== undefined && max !== undefined && min > max) {
        pass = undefined
      } else if (
        (min !== undefined && request.outputVoltage < min) ||
        (max !== undefined && request.outputVoltage > max)
      ) {
        pass = false
      } else if (min !== undefined && max !== undefined) {
        pass = true
      }
      check(['outputMode', 'outputVoltageMinV', 'outputVoltageMaxV'], pass)
    } else check(['outputMode'], undefined)
  }
  if (request.outputCurrent !== undefined) {
    const max = read('outputCurrentMaxA')
    check(['outputCurrentMaxA'], max === undefined ? undefined : max >= request.outputCurrent)
  }
  if (request.topology !== undefined) {
    const value = specs.topology
    check(
      ['topology'],
      value !== 'buck' && value !== 'boost' && value !== 'buck_boost'
        ? undefined
        : value === request.topology
    )
  }
  if (request.maxDropout !== undefined) {
    const dropout = read('dropoutTypV'),
      current = read('dropoutTestCurrentA'),
      output = read('dropoutTestOutputVoltageV'),
      temperature = read('dropoutTestTemperatureC', true)
    // Different/missing conditions say nothing about the requested point, even at a lower current.
    check(
      [
        'dropoutTypV',
        'dropoutTestCurrentA',
        'dropoutTestOutputVoltageV',
        'dropoutTestTemperatureC'
      ],
      dropout === undefined ||
        current === undefined ||
        output === undefined ||
        temperature === undefined ||
        current !== request.outputCurrent ||
        output !== request.outputVoltage ||
        temperature !== request.dropoutTemperature
        ? undefined
        : dropout <= request.maxDropout
    )
  }
  return {
    status: issues.some((issue) => issue.status === 'mismatch')
      ? 'mismatch'
      : issues.length || needed.size === 0
        ? 'unknown'
        : 'match',
    evidence:
      needed.size > 0 && [...needed].every((key) => coveredFields.includes(key))
        ? 'covered'
        : 'insufficient',
    issues
  }
}
