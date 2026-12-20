import {describe,it,expect} from 'vitest'
import {buildSync} from 'esbuild'
import {understandBusinessText,understandBusinessBom} from '@/features/materials/part-number/input-understanding'
import { createRuleRegistry } from '@/domain/part-number/rule-core/registry'
import { createGrAgRule } from '@/domain/part-number/rule-core/gr-ag'
import { cctcRule } from '@/domain/part-number/rule-core/mlcc-cctc'
import {bundledBusinessFacts} from '@/features/materials/part-number/candidate-sources'
import {normalizeQueryTokens,isPnLikeAtom,isPotentialSourcePnAtom} from '@/features/materials/part-number/search-query'
import {normalizeQueryTokenSpans} from '@/domain/part-number/query-tokens'
import {runMaterialBusiness} from '../../../part-number/support/material-business'
import type {PartDatabaseEntry} from '@/domain/part-number/types'
import {bomUnderstandCases,factSets,textUnderstandCases,type BomUnderstandCase,type TextUnderstandCase} from '../../../part-number/support/editable-fixtures'

const currentGrRule = createGrAgRule('GR')
const registry=createRuleRegistry([currentGrRule,cctcRule])

/** 显式受控参考库（未验证事实）：名称已在 loader 校验，不存在时直接失败。 */
function textFacts(item: TextUnderstandCase) {
  const name = item.options?.factSet
  if (name === undefined || name === 'none') return []
  const entries = factSets[name] as unknown as PartDatabaseEntry[]
  return bundledBusinessFacts(entries, {
    module: item.sourceFile,
    sha256: 'C'.repeat(64)
  })
}

function assertBomCase(item: BomUnderstandCase): void {
  const label = `fixture=${item.sourceFile} | caseId=${item.caseId} | input=${JSON.stringify(item.input)} | expected=${JSON.stringify(item.expected)}`
  const result = understandBusinessBom(item.input as Parameters<typeof understandBusinessBom>[0], {registry,facts:[]})
  const expected = item.expected
  expect(result.blocked, `${label} | field=blocked`).toBe(expected.blocked)
  if (expected.request === null) {
    expect(result.request, `${label} | field=request | expected=null`).toBeNull()
  } else if (expected.request !== undefined && expected.request !== null) {
    expect(result.request, `${label} | actual=null`).toMatchObject(expected.request)
  }
  if (result.request) {
    const request = result.request as unknown as Record<string, unknown>
    for (const field of expected.absentRequestFields ?? []) {
      expect(request[field], `${label} | field=request.${field} | expected=undefined | actual=${JSON.stringify(request[field])}`).toBeUndefined()
    }
  }
  for (const diagnostic of expected.diagnosticsContaining ?? []) {
    expect(result.understanding.diagnostics, `${label} | field=diagnostics`).toEqual(
      expect.arrayContaining([expect.objectContaining(diagnostic)])
    )
  }
  for (const origin of expected.fieldOriginsContaining ?? []) {
    expect(result.understanding.fieldOrigins, `${label} | field=fieldOrigins`).toEqual(
      expect.arrayContaining([expect.objectContaining(origin)])
    )
  }
  if (expected.unknownColumnsContaining !== undefined) {
    const unknownColumns = (result.classification?.metadata as {unknownColumns?: string[]} | undefined)?.unknownColumns ?? []
    expect(unknownColumns, `${label} | field=classification.metadata.unknownColumns`).toEqual(
      expect.arrayContaining(expected.unknownColumnsContaining)
    )
  }
  if (expected.sourcePns !== undefined) {
    expect(result.sourcePns, `${label} | field=sourcePns`).toEqual(expected.sourcePns)
  }
  if (expected.sourceContext !== undefined) {
    expect(result.source.context, `${label} | field=source.context`).toBe(expected.sourceContext)
  }
  if (expected.ruleEvidenceNonEmpty !== undefined) {
    expect(
      (result.ruleEvidence[0]?.matches.length ?? 0) > 0,
      `${label} | field=ruleEvidence.matches | expected nonEmpty=${expected.ruleEvidenceNonEmpty}`
    ).toBe(expected.ruleEvidenceNonEmpty)
  }
}

function assertTextCase(item: TextUnderstandCase): void {
  const label = `fixture=${item.sourceFile} | caseId=${item.caseId} | input=${JSON.stringify(item.input)} | options=${JSON.stringify(item.options ?? null)} | expected=${JSON.stringify(item.expected)}`
  const result = understandBusinessText(item.input, {
    registry,
    facts: textFacts(item),
    ...(item.options?.fixedCategory ? {fixedCategory: item.options.fixedCategory} : {})
  })
  expect(result.understanding, `${label} | field=understanding`).toMatchObject(item.expected.understanding)
  if (item.expected.requestCoreValue !== undefined) {
    expect(result.understanding.request, `${label} | field=request | required for requestCoreValue`).not.toBeNull()
    expect(
      (result.understanding.request as unknown as { coreValue: number }).coreValue,
      `${label} | field=request.coreValue | approximation=${JSON.stringify(item.expected.requestCoreValue)}`
    ).toBeCloseTo(item.expected.requestCoreValue.value, item.expected.requestCoreValue.precision)
  }
  if (item.expected.normalizedTokens !== undefined) {
    expect(normalizeQueryTokens(item.input), `${label} | field=normalizedTokens`).toEqual(item.expected.normalizedTokens)
  }
  if (item.expected.diagnosticsContaining !== undefined) {
    for (const diagnostic of item.expected.diagnosticsContaining) {
      expect(result.understanding.diagnostics, `${label} | field=diagnostics`).toEqual(
        expect.arrayContaining([expect.objectContaining(diagnostic)])
      )
    }
  }
  const request = result.understanding.request as unknown as Record<string, unknown> | null
  for (const field of item.expected.absentRequestFields ?? []) {
    expect(request, `${label} | field=request | required for absentRequestFields=${field}`).not.toBeNull()
    expect(request?.[field], `${label} | field=request.${field} | expected=undefined | actual=${JSON.stringify(request?.[field])}`).toBeUndefined()
  }
  for (const field of item.expected.absentRequestCapabilityFields ?? []) {
    expect(request, `${label} | field=request | required for absentRequestCapabilityFields=${field}`).not.toBeNull()
    const capability = (request?.capability ?? {}) as Record<string, unknown>
    expect(
      capability[field],
      `${label} | field=request.capability.${field} | expected=undefined | actual=${JSON.stringify(capability[field])}`
    ).toBeUndefined()
  }
  if (item.expected.originsAllFromDescription !== undefined) {
    expect(
      result.understanding.fieldOrigins.every(origin=>origin.source==='description'),
      `${label} | field=fieldOrigins.source | expected allDescription=${item.expected.originsAllFromDescription}`
    ).toBe(item.expected.originsAllFromDescription)
  }
  if (item.expected.sourcePnsContaining !== undefined) {
    expect(result.understanding.sourcePartNumbers, `${label} | field=sourcePartNumbers`).toEqual(
      expect.arrayContaining(item.expected.sourcePnsContaining)
    )
  }
  if (item.expected.ruleEvidenceHashLength !== undefined) {
    const matches = result.ruleEvidence.flatMap(rule=>rule.matches)
    expect(matches.length, `${label} | field=ruleEvidence`).toBeGreaterThan(0)
    for (const match of matches) {
      expect(match.contentHash.length, `${label} | field=ruleEvidence.contentHash`).toBe(item.expected.ruleEvidenceHashLength)
    }
  }
}

describe('input identity and original field provenance',()=>{
  for (const item of bomUnderstandCases) {
    it(`${item.caseId} ${item.note}`,()=>assertBomCase(item))
  }
  for (const item of textUnderstandCases) {
    it(`${item.caseId} ${item.note}`,()=>assertTextCase(item))
  }
  it('has no runtime dependency on the V1 parser, matcher, Provider or global fact database',()=>{
    const built=buildSync({entryPoints:['src/features/materials/part-number/input-understanding.ts'],bundle:true,platform:'node',format:'cjs',write:false,metafile:true,logLevel:'silent'})
    const files=Object.keys(built.metafile!.inputs)
    for(const path of ['src/data/part-number/parser.ts','src/data/part-number/candidate-evaluator.ts','src/data/part-number/database/parts.ts'])expect(files).not.toContain(path)
    expect(files.some(file=>file.includes('/catalog-v1/'))).toBe(false)
  })
})

describe('category-led underscore descriptions', () => {
  const raw = '厚膜电阻_RC0201FR-073K24L_3.24KΩ_±1%_1/20W_-55-125°C_0201_消费_RoHS+HF_M00044'

  it('splits explicit fields while retaining the full source PN and exact raw spans', () => {
    const spans = normalizeQueryTokenSpans(raw)
    expect(spans.map(({text}) => text)).toEqual([
      '厚膜电阻', 'RC0201FR-073K24L', '3.24KΩ', '±1%', '1/20W', '-55-125°C', '0201', '消费_RoHS+HF_M00044'
    ])
    for (const span of spans) expect(raw.slice(span.start, span.end)).toBe(span.text)
    expect(normalizeQueryTokens('ABC_10K_0402')).toEqual(['ABC_10K_0402'])
    expect(normalizeQueryTokens('RES_10K_0402')).toEqual(['RES_10K_0402'])
    expect(normalizeQueryTokens('CAP_100nF_0603')).toEqual(['CAP_100nF_0603'])
    for (const model of ['ABC_10K_0402', 'RES_10K_0402', 'CAP_100nF_0603']) {
      const identity = understandBusinessText(model, {registry, facts: []})
      expect(identity.understanding.request, model).toBeNull()
    }
    expect(normalizeQueryTokens('电阻_RC_0201_FR_10kΩ_1%_0201')).toContain('RC_0201_FR')
    expect(normalizeQueryTokens('电阻_ABC_10R_0402_1%')).toContain('ABC_10R_0402')
    expect(normalizeQueryTokens('电阻_ABC123_DEF_10kΩ_1%_0402')).toContain('ABC123_DEF')
    expect(normalizeQueryTokens('电阻_PN_FOO1W_10kΩ_1%_0402')).toContain('PN_FOO1W')
    const mixedSeparators = understandBusinessText('电阻_ABC123_DEF 10kΩ ±1%_1/20W 0201', {registry, facts: []})
    expect(mixedSeparators.understanding.sourcePartNumbers).toContain('ABC123_DEF')
    expect(mixedSeparators.understanding.request).toMatchObject({
      category:'resistor', coreValue:10000, package:'0201', capability:{tolerance:'±1%', power:1/20}
    })
    const spacedRkm = understandBusinessText('电阻_ABC123_DEF 10R_0402_1%', {registry, facts: []})
    expect(spacedRkm.understanding.sourcePartNumbers).toContain('ABC123_DEF')
    expect(spacedRkm.understanding.request).toMatchObject({
      category:'resistor', coreValue:10, package:'0402', capability:{tolerance:'±1%'}
    })
    const modelAndSpec = understandBusinessText('电阻_ABC_10K_0402_10kΩ_1%_0201', {registry, facts: []})
    expect(modelAndSpec.understanding.sourcePartNumbers).toContain('ABC_10K_0402')
    expect(modelAndSpec.understanding.request).toMatchObject({category:'resistor', coreValue:10000, package:'0201'})
  })

  it.each([
    {kind: 'smart' as const, input: {kind: 'smart' as const, text: raw}},
    {kind: 'FULL_BOM_ROW' as const, input: {kind: 'bom' as const, input: {context: 'FULL_BOM_ROW' as const, text: raw}}}
  ])('$kind uses explicit fields and does not decode the source PN into the request', async ({input}) => {
    const result = await runMaterialBusiness(input, [])
    expect(result.view.inputEvidence.inputIntent).toMatchObject({raw})
    expect(result.view.inputEvidence.sourcePartNumbers).toContain('RC0201FR-073K24L')
    expect(result.view.request).toMatchObject({
      category: 'resistor', coreValue: 3240, package: '0201',
      capability: {tolerance: '±1%', power: 1 / 20}
    })
    expect(result.decisions.map(({fact}) => fact.entry.partNumber)).toContain('GR0201F3K24TBG00')
  })

  it('keeps explicit description values authoritative over a conflicting source PN', () => {
    const explicitWins = understandBusinessText(
      '电阻_RC0201FR-073K24L_10kΩ_1%_1/20W_0201', {registry, facts: []}
    )
    expect(explicitWins.understanding.sourcePartNumbers).toContain('RC0201FR-073K24L')
    expect(explicitWins.understanding.request?.coreValue).toBe(10000)
    expect(explicitWins.understanding.fieldOrigins).toContainEqual(expect.objectContaining({
      field:'value', source:'description', display:'10kΩ'
    }))
  })

  it('retains multiple source identities without merging them into the explicit request', () => {
    const ambiguousSources = understandBusinessText(
      '电阻,10kΩ,RC0201FR-073K24L,ABC123_DEF,1%,0201', {registry, facts: []}
    )
    expect(ambiguousSources.understanding.sourcePartNumbers).toEqual(
      expect.arrayContaining(['RC0201FR-073K24L', 'ABC123_DEF'])
    )
    expect(ambiguousSources.understanding.request).toMatchObject({
      category:'resistor', coreValue:10000, package:'0201', capability:{tolerance:'±1%'}
    })
  })

  it('does not promote category conflicts or malformed underscore fragments into valid fields', () => {
    const conflict = understandBusinessText('电阻_10kΩ_电容_100nF_0603', {registry, facts: []})
    expect(conflict.understanding.request).toBeNull()
    expect(conflict.understanding.diagnostics).toContainEqual(expect.objectContaining({kind: 'AMBIGUOUS_CATEGORY'}))

    for (const [rawInput, field] of [
      ['电阻_10kΩ_±_1%_0201', 'tolerance'],
      ['电阻_1_0KΩ_±1%_0201', 'value'],
      ['电阻_10kΩ_1_20W_1%_0201', 'power'],
      ['电阻_10kΩ_1_20Kohm_1%_0402', 'value'],
      ['电阻_10kΩ_1_20kV_1%_0402', 'voltage'],
      ['电阻_10kΩ_-1_20W_1%_0201', 'power'],
      ['电阻_10kΩ_1__20W_1%_0201', 'power'],
      ['电阻_10kΩ_１_２０W_1%_0201', 'power'],
      ['电阻_10kΩ_1.5_20W_1%_0201', 'power'],
      ['电阻_10kΩ_-1.5__20W_1%_0201', 'power'],
      ['电阻_10kΩ_-_20W_1%_0201', 'power']
    ] as const) {
      const result = understandBusinessText(rawInput, {registry, facts: []})
      expect(result.understanding.blocked, rawInput).toBe(true)
      expect(result.understanding.diagnostics, rawInput).toContainEqual(expect.objectContaining({kind: 'INVALID_FIELD', field}))
      if (field === 'power') {
        expect(result.understanding.request).toMatchObject({
          category:'resistor', coreValue:10000, package:'0201', capability:{tolerance:'±1%'}
        })
        expect(result.understanding.request?.capability.power, rawInput).toBeUndefined()
        expect(result.understanding.sourcePartNumbers, rawInput).toEqual([])
        expect(result.intent.sourcePartNumbers, rawInput).toEqual([])
      }
      if (field === 'value') expect(result.intent.sourcePartNumbers).not.toContain('1_20Kohm')
      if (field === 'voltage') expect(result.intent.sourcePartNumbers).not.toContain('1_20kV')
    }
  })
})


describe('percent-suffixed source model roles', () => {
  const partNumber = 'LABTR1206-1/2W-220mR-1%'

  it.each(['ABC1206-0.5%', 'XYZ1206/1%', partNumber])('shares the bounded source/model-noise shape for %s', model => {
    expect(isPnLikeAtom(model)).toBe(true)
    expect(isPotentialSourcePnAtom(model)).toBe(true)
  })

  it.each(['1%%', '1%foo', '1/2W-220mR-1%', 'ABC-1%', 'ABC1206-1%%', 'ABC1206-1%foo', 'tolerance:ABC1206-1%', 'R0603-1%', 'X7R-1%', '10R-1%'])('does not promote a malformed or labeled field into a source: %s', token => {
    expect(isPnLikeAtom(token)).toBe(false)
    expect(isPotentialSourcePnAtom(token)).toBe(false)
    const result = understandBusinessBom({context:'FULL_BOM_ROW', text:'电阻 220mΩ 1206 1/2W ' + token}, {registry, facts:[], pnFallback:true})
    expect(result.intent.sourcePartNumbers).not.toContain(token)
    expect(result.blocked).toBe(true)
    expect(result.understanding.diagnostics).toContainEqual(expect.objectContaining({kind:'INVALID_FIELD', field:'tolerance'}))
  })

  it('does not infer missing fields or trusted identity from an unknown source model', () => {
    const result = understandBusinessText('电阻 220mΩ ' + partNumber, {registry, facts:[]})
    expect(result.request).toMatchObject({category:'resistor', coreValue:0.22})
    expect(result.request?.package).toBeUndefined()
    expect(result.request?.capability.power).toBeUndefined()
    expect(result.request?.capability.tolerance).toBeUndefined()
    expect(result.understanding.sourceIdentity).toBeNull()
    expect(result.understanding.fieldOrigins.some(origin => origin.source === 'pn-fallback')).toBe(false)
    expect(result.understanding.diagnostics).toContainEqual(expect.objectContaining({kind:'UNVERIFIED_SOURCE_PN', value:partNumber}))
  })

  it.each([
    {text:'电阻 -220mΩ 1206 ±1% 1/2W ', kind:'INVALID_FIELD'},
    {text:'电阻 220mΩ 330mΩ 1206 ±1% 1/2W ', kind:'FIELD_CONFLICT'}
  ])('keeps explicit core errors visible beside a source model: $kind', ({text, kind}) => {
    const result = understandBusinessText(text + partNumber, {registry, facts:[]})
    expect(result.blocked).toBe(true)
    expect(result.understanding.diagnostics).toContainEqual(expect.objectContaining({kind, field:'value'}))
    expect(result.ruleEvidence).toEqual([])
  })

  it('keeps a specification column authoritative even when its value has source-model shape', () => {
    const result = understandBusinessBom({context:'STRUCTURED_BOM_FIELDS', fields:[
      {name:'描述', value:'电阻 220mΩ 1206 1/2W'},
      {name:'精度', value:partNumber}
    ]}, {registry, facts:[], pnFallback:true})
    expect(result.blocked).toBe(true)
    expect(result.request?.capability.tolerance).toBeUndefined()
    expect(result.intent.sourcePartNumbers).toEqual([])
    expect(result.understanding.diagnostics).toContainEqual(expect.objectContaining({kind:'INVALID_FIELD', field:'tolerance'}))
    expect(result.ruleEvidence).toEqual([])
  })
})
