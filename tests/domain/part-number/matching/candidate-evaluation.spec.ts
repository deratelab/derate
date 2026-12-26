import {describe,it,expect} from 'vitest'
import {BusinessFactIndex,evaluateBusinessKeywords,evaluateBusinessPool,evaluateBusinessPoolAsync,type BusinessFact} from '@/features/materials/part-number/candidate-evaluation'
import { computeCandidateFacts, comparisonMatchState } from '@/domain/part-number/candidate-facts'
import { resistorSemantics } from '@/domain/part-number/categories/resistor/semantics'
import {createAllEnabledPolicySnapshot} from '@/domain/part-number/manufacturer-policy'
import type {CandidateRequest} from '@/domain/part-number/request'
import { catalogFactFixture, catalogPairFixture } from '../../../features/catalog/record-fixture'
import { parsedBusinessFact } from '@/features/materials/part-number/candidate-sources'
import { parseBusinessPartNumber } from '@/domain/part-number/rule-core/business-parser'

const request:CandidateRequest={category:'resistor',coreValue:1000,package:'0603',textTokens:[],capability:{tolerance:'±1%'}}
const fact=(id:string,source:BusinessFact['source']='bundled-unverified'):BusinessFact=>({identity:id,source,parameterSupport:'supported',evidence:{original:'fixture'},entry:{partNumber:id,manufacturer:'GaintOhm (鼎声)',category:'resistor',series:'GR',description:'1000Ω 0603 ±1%',keywords:[],specs:{resistance:'1000 Ω',size:'0603',tolerance:'±1%',power:'1/10W'}}})
const evaluate=(facts:readonly BusinessFact[],enumerationComplete=true,query=request)=>evaluateBusinessPool({request:query,mode:'spec',facts,policy:createAllEnabledPolicySnapshot(),preferredManufacturers:[],enumerationComplete})

describe('complete candidate facts and explicit trust',()=>{
 it.each(['mcu', 'dcdc', 'ldo', 'charger'] as const)(
  'keeps %s read-only even when the same identity is submitted for specification matching', category => {
    const facts = [catalogFactFixture(category).fact]
    const query = { category, exactPartNumber: facts[0].entry.partNumber, textTokens: [], capability: {} }
    const spec = evaluate(facts, true, query)
    expect(spec).toMatchObject({ missingCore: true, complete: false, availableCount: 0, opaqueCount: 0 })
    expect(spec.page(0, 1)).toEqual([])
    const identity = evaluateBusinessPool({
      request: query, mode: 'identity', facts, policy: createAllEnabledPolicySnapshot(),
      preferredManufacturers: [], enumerationComplete: true
    })
    expect(identity.page(0, 1)).toEqual([])
    expect(identity.opaquePage(0, 1)).toMatchObject([{ parameterSupport: 'opaque', entry: { category } }])
  }
 )

 it('reserves a stored PN before hard filtering, even if the parsed rule would satisfy the request', async () => {
  const base = catalogPairFixture('resistor')
  const baseSpecs = (base.detail.record.specs ?? {}) as Record<string, unknown>
  const facts = [catalogFactFixture('resistor', 0, { overrides: { specs: { ...baseSpecs, resistanceOhm: 101 } } }).fact]
  const parsed = parseBusinessPartNumber({ kind: 'parse', partNumber: 'GR0603F1000T5G00' })
  if (parsed.status !== 'matched') throw new Error('Expected the 100 ohm GR rule')
  const rule = parsedBusinessFact(parsed.matches[0])
  const query = { ...request, coreValue: 100 }
  expect(evaluate([rule], true, query).totalCount).toBe(1)
  const indexed = await evaluateBusinessPoolAsync({
    facts, request: query, mode: 'spec', policy: createAllEnabledPolicySnapshot(),
    preferredManufacturers: [], enumerationComplete: true
  }, { signal: { aborted: false }, deadline: Date.now() + 30000 },
  { index: new BusinessFactIndex(facts), extras: [rule] })
  for (const pool of [indexed, evaluate([rule, ...facts], true, query), evaluate([...facts, rule], true, query)]) {
    expect(pool.complete).toBe(true)
    expect(pool.totalCount).toBe(0)
    expect(pool.page(0, 1)).toEqual([])
  }
 })

 it('reuses snapshot reservations without reading unrelated facts during exact lookups', async () => {
  let reads = 0
  const unrelated: BusinessFact = {
    ...fact('OTHER'),
    get source() { reads++; return 'catalog-local' as const }
  }
  const facts = Object.freeze([unrelated, catalogFactFixture('resistor').fact])
  const index = new BusinessFactIndex(facts)
  const initialReads = reads
  const bytes = index.bytes
  const input = {
    facts, request: { ...request, coreValue: 100, exactPartNumber: 'GR0603F1000T5G00' },
    mode: 'identity' as const, policy: createAllEnabledPolicySnapshot(), preferredManufacturers: []
  }
  for (const complete of [true, false, true]) {
    const pool = await evaluateBusinessPoolAsync({ ...input, enumerationComplete: complete },
      { signal: { aborted: false }, deadline: Date.now() + 30000 }, { index, extras: [] })
    expect(pool.page(0, 1)).toMatchObject([{
      fact: { entry: { partNumber: 'GR0603F1000T5G00' } }, eligibleForVerifiedSelection: complete
    }])
  }
  expect(reads).toBe(initialReads)
  expect(index.bytes).toBe(bytes)
  expect(index.bytes).toBeGreaterThan(new BusinessFactIndex(
    facts.map(row => ({ ...row, source: 'bundled-unverified' as const }))
  ).bytes)
 })

 it('isolates keyword reservations across snapshots and preserves independent offline evidence', async () => {
  const parsed = parseBusinessPartNumber({ kind: 'parse', partNumber: 'GR0603F1000T5G00' })
  if (parsed.status !== 'matched') throw new Error('Expected a unique GR rule')
  const rule = parsedBusinessFact(parsed.matches[0])
  const reference: BusinessFact = { ...rule, source: 'bundled-unverified', identity: 'offline' }
  const full = new BusinessFactIndex([catalogFactFixture('resistor').fact])
  const empty = new BusinessFactIndex([])
  for (const index of [full, empty, full]) {
    const pool = await evaluateBusinessKeywords({
      facts: index.facts, policy: createAllEnabledPolicySnapshot(), preferredManufacturers: [],
      enumerationComplete: true, textTokens: ['GR0603F1000T5G00']
    }, { signal: { aborted: false }, deadline: Date.now() + 30000 }, { index, extras: [rule, reference] })
    expect(pool.page(0, 5).map(row => row.fact.source).sort()).toEqual([
      'bundled-unverified', index === full ? 'catalog-local' : 'rule-parsed'
    ])
  }
 })

 it('uses the evaluation facts for reservations when the supplied index covers a subset', async () => {
  const parsed = parseBusinessPartNumber({ kind: 'parse', partNumber: 'GR0603F1000T5G00' })
  if (parsed.status !== 'matched') throw new Error('Expected a unique GR rule')
  const rule = parsedBusinessFact(parsed.matches[0])
  const facts = [catalogFactFixture('resistor').fact]
  const pool = await evaluateBusinessPoolAsync({
    facts, request: { ...request, coreValue: 100 }, mode: 'spec',
    policy: createAllEnabledPolicySnapshot(), preferredManufacturers: [], enumerationComplete: true
  }, { signal: { aborted: false }, deadline: Date.now() + 30000 },
  { index: new BusinessFactIndex([]), extras: [rule] })
  expect(pool.totalCount).toBe(0)
 })

 it('keeps the Catalog 1.0 identity, score and GR before AG independent of input order and paging', async () => {
  const verified = catalogFactFixture('resistor').fact
  const parsed = (partNumber: string) => {
    const result = parseBusinessPartNumber({ kind: 'parse', category: 'resistor', partNumber })
    if (result.status !== 'matched') throw new Error('Expected a unique rule for ' + partNumber)
    return parsedBusinessFact(result.matches[0])
  }
  const facts = [parsed('AG0603F1000T5G00'), parsed('GR0603F1000T5G00'), verified]
  const query = { ...request, coreValue: 100 }
  for (const rows of [facts, [...facts].reverse()]) {
    const indexed = await evaluateBusinessPoolAsync({
      facts: rows, request: query, mode: 'spec', policy: createAllEnabledPolicySnapshot(),
      preferredManufacturers: [], enumerationComplete: true
    }, { signal: { aborted: false }, deadline: Date.now() + 30000 },
    { index: new BusinessFactIndex(rows), extras: [] })
    for (const pool of [evaluate(rows, true, query), indexed]) {
      expect(pool.totalCount).toBe(2)
      expect(pool.page(0, 1)).toMatchObject([{
        fact: { identity: verified.identity,
          source: 'catalog-local', entry: { partNumber: 'GR0603F1000T5G00' } },
        comparison: { specMatch: { score: 80 / 90 } },
        eligibleForVerifiedSelection: true
      }])
      expect(pool.page(1, 1)).toMatchObject([{
        fact: { entry: { partNumber: 'AG0603F1000T5G00' }, source: 'rule-parsed' },
        comparison: { specMatch: { score: 80 / 90 } },
        eligibleForVerifiedSelection: false
      }])
    }
    expect(evaluate(rows, false, query).page(0, 1)[0].eligibleForVerifiedSelection).toBe(false)
  }
 })

 it('observes cancellation between actual comparison chunks and marks expired enumeration partial',async()=>{
  const facts=Array.from({length:10_000},(_,i)=>fact(String(i),'catalog-local'))
  const input={request,mode:'spec' as const,facts,policy:createAllEnabledPolicySnapshot(),preferredManufacturers:[],enumerationComplete:true}
  const signal={aborted:false}
  const pending=evaluateBusinessPoolAsync(input,{signal,deadline:Date.now()+30_000})
  setTimeout(()=>{signal.aborted=true},5)
  await expect(pending).rejects.toThrow('cancelled')
  const expired=await evaluateBusinessPoolAsync(input,{signal:{aborted:false},deadline:Date.now()-1})
  expect(expired.complete).toBe(false);expect(expired.totalCount).toBeNull();expect(expired.page(0,10).every(decision=>!decision.eligibleForVerifiedSelection)).toBe(true)
 })
 it('preserves exact signed case, opaque rows, full counts and duplicate checks with an indexed context', async () => {
  const facts = [
    fact('Other'),
    fact('Pn','catalog-local'),
    fact('pN'),
    { ...fact('PN', 'catalog-local'), parameterSupport: 'opaque' as const }
  ]
  const extras = [{ ...fact('pn'), identity: 'extra' }]
  const query = { ...request, exactPartNumber: 'PN' }
  const input = { request: query, mode: 'identity' as const, facts, policy: createAllEnabledPolicySnapshot(),
    preferredManufacturers: [], enumerationComplete: true }
  const controls = { signal: { aborted: false }, deadline: Date.now() + 30_000 }
  const expected = evaluateBusinessPool({ ...input, facts: [...facts, ...extras] })
  const actual = await evaluateBusinessPoolAsync(input, controls, { index: new BusinessFactIndex(facts), extras })
  expect(actual.page(0, 10)).toEqual(expected.page(0, 10))
  expect(actual.opaquePage(0, 10)).toEqual(expected.opaquePage(0, 10))
  expect(actual.rejected).toEqual(expected.rejected)
  expect(actual.evaluatedCount).toBe(expected.evaluatedCount)
  await expect(evaluateBusinessPoolAsync(input, controls, {
    index: new BusinessFactIndex(facts), extras: [facts[0]]
  })).rejects.toThrow('fact-identity-conflict')
 })
 it('evaluates the whole pool before paging without recomputing C/H/K',()=>{
  const pool=evaluate(Array.from({length:1003},(_,i)=>fact('PN'+String(i).padStart(4,'0'))))
  expect(pool.evaluatedCount).toBe(1003);expect(pool.totalCount).toBe(1003);expect(pool.complete).toBe(true)
  expect(pool.page(1000,10)).toHaveLength(3)
  const first=pool.page(0,10)[0]
  expect(first.comparison.specMatch).toMatchObject({score:80/90,submittedScore:1,coverage:80/90,basis:'resistor-fixed-90-v1'})
  expect(pool.page(0,10)[0]).toBe(first)
  expect(first.fact.evidence).toEqual({original:'fixture'})
 })
 it('never promotes bundled, historical, generated, forged or obsolete facts into verified selection',()=>{
  const base=catalogPairFixture('resistor')
  const baseSpecs=(base.detail.record.specs??{}) as Record<string,unknown>
  const native=catalogFactFixture('resistor',0,{overrides:{mpn:'d',specs:{...baseSpecs,resistanceOhm:1000}}}).fact
  const pool=evaluate([fact('a'),fact('b','history-only'),fact('c','rule-generated'),native])
  for(const decision of pool.page(0,10)) expect(decision.automaticApplication).toBe(false)
  expect(pool.page(0,10).filter(d=>d.eligibleForVerifiedSelection).map(d=>d.fact.identity)).toEqual([native.identity])
  expect(evaluate([fact('forged','catalog-local')]).page(0,1)[0].eligibleForVerifiedSelection).toBe(false)
  expect(evaluate([native],false).page(0,1)[0].eligibleForVerifiedSelection).toBe(false)
  expect(evaluate([native],false).totalCount).toBeNull()
  const obsolete=catalogFactFixture('resistor',0,{overrides:{mpn:'obsolete',lifecycleStatus:'obsolete',specs:{...baseSpecs,resistanceOhm:1000}}}).fact
  expect(evaluate([obsolete]).page(0,1)[0].eligibleForVerifiedSelection).toBe(false)
 })
 it('keeps unmet capability as reference and rejects true core mismatches',()=>{
  const weak=fact('weak');weak.entry.specs.tolerance='±5%'
  const wrong=fact('wrong');wrong.entry.specs.resistance='2000 Ω'
  const pool=evaluate([weak,wrong])
  expect(pool.totalCount).toBe(1);expect(pool.rejected.hard).toBe(1)
  expect(pool.page(0,1)[0]).toMatchObject({compatible:false,comparison:{capabilityReasons:[{field:'tolerance'}]}})
 })
 it('retains opaque identities without evaluating or recommending their parameters',()=>{
  const opaque={...fact('opaque','catalog-local'),parameterSupport:'opaque' as const}
  const pool=evaluate([opaque])
  expect(pool.totalCount).toBe(0);expect(pool.opaqueCount).toBe(1)
  expect(pool.opaquePage(0,1)[0]).toBe(opaque)
 })
 it('keeps explicit current dimensions separate and requires both Isat and Irms for effective current',()=>{
  const base=fact('inductor')
  const inductor:BusinessFact={...base,entry:{...base.entry,manufacturer:'Scientic',category:'inductor',series:'SKFB',specs:{inductance:'10uH',size:'0603',ratedCurrent:'3A'}}}
  const query:CandidateRequest={category:'inductor',coreValue:1e-5,package:'0603',textTokens:[],capability:{current:{effective:1}}}
  const pool=evaluate([inductor],true,query)
  expect(pool.totalCount).toBe(1)
  expect(pool.page(0,1)[0].compatible).toBe(false)
  expect(pool.page(0,1)[0].comparison.capabilityReasons).toEqual(expect.arrayContaining([expect.objectContaining({actual:'unknown'})]))
  const paired:BusinessFact={...inductor,entry:{...inductor.entry,specs:{inductance:'10uH',size:'0603',saturationCurrent:'4A',rmsCurrent:'2A'}}}
  expect(evaluate([paired],true,query).page(0,1)[0].compatible).toBe(true)
  expect(evaluate([paired],true,{...query,capability:{current:{effective:3}}}).page(0,1)[0].compatible).toBe(false)
  expect(evaluate([paired],true,{...query,capability:{current:{rated:1}}}).page(0,1)[0].comparison.capabilityReasons).toEqual(expect.arrayContaining([expect.objectContaining({field:'ratedCurrent',actual:'unknown'})]))
 })
})

describe('scoped GiantOhm GR/AG sorting and series filtering', () => {
  const customFact = (
    partNumber: string,
    overrides: Partial<BusinessFact['entry']> & { identity?: string } = {}
  ): BusinessFact => ({
    identity: overrides.identity ?? partNumber,
    source: 'bundled-unverified',
    parameterSupport: 'supported',
    evidence: { original: 'r3-fixture' },
    entry: {
      partNumber,
      manufacturer: overrides.manufacturer ?? 'GaintOhm (鼎声)',
      category: overrides.category ?? 'resistor',
      series: overrides.series ?? '',
      description: overrides.description ?? '1000Ω 0603 ±1% sharedkw',
      keywords: [],
      specs: overrides.specs ?? { resistance: '1000 Ω', size: '0603', tolerance: '±1%', power: '1/10W' },
      ...(overrides.localCatalog ? { localCatalog: overrides.localCatalog } : {}),
      ...(overrides.catalogPreferenceId ? { catalogPreferenceId: overrides.catalogPreferenceId } : {})
    }
  })

  it('reorders only GiantOhm GR/AG slots within the same tier while keeping third-party and AG-prefix slots fixed across permutations, paging, and keywords', async () => {
    const giantohmAg = customFact('AG0603F1KT5G00', { manufacturer: 'GaintOhm (鼎声)', series: 'AG 车规级厚膜电阻' })
    const vishayAg = customFact('AG0603V1K', { manufacturer: 'Vishay', series: 'CRCW' })
    const yageoMid = customFact('BR0603F1K', { manufacturer: 'Yageo (国巨)', series: 'RC' })
    const giantohmGr = customFact('GR0603F1KT5G00', { manufacturer: 'GaintOhm (鼎声)', series: 'GR 厚膜电阻' })
    const samsungTail = customFact('ZR0603F1K', { manufacturer: 'Samsung (三星)', series: 'RC' })

    const byMaker = ['GR0603F1KT5G00', 'AG0603F1KT5G00', 'ZR0603F1K', 'AG0603V1K', 'BR0603F1K']
    const expected = ['GR0603F1KT5G00', 'AG0603V1K', 'BR0603F1K', 'AG0603F1KT5G00', 'ZR0603F1K']
    const permutations = [
      [giantohmAg, vishayAg, yageoMid, giantohmGr, samsungTail],
      [samsungTail, giantohmGr, yageoMid, vishayAg, giantohmAg],
      [yageoMid, giantohmAg, samsungTail, giantohmGr, vishayAg]
    ]
    for (const rows of permutations) {
      const syncPool = evaluate(rows)
      const asyncPool = await evaluateBusinessPoolAsync(
        { request, mode: 'spec', facts: rows, policy: createAllEnabledPolicySnapshot(), preferredManufacturers: [], enumerationComplete: true },
        { signal: { aborted: false }, deadline: Date.now() + 30_000 }
      )
      const kwPool = await evaluateBusinessKeywords(
        { facts: rows, policy: createAllEnabledPolicySnapshot(), preferredManufacturers: [], enumerationComplete: true, textTokens: ['sharedkw'] },
        { signal: { aborted: false }, deadline: Date.now() + 30_000 }
      )
      for (const pool of [syncPool, asyncPool, kwPool]) {
        const paged = [...pool.page(0, 2), ...pool.page(2, 2), ...pool.page(4, 2)].map((d) => d.fact.entry.partNumber)
        expect(paged).toEqual(pool === kwPool ? expected : byMaker)
      }
    }
  })

  it('does not demote AG-prefixed MLCC/inductor parts or non-AG series containing AG substring', () => {
    const mlccRequest: CandidateRequest = { category: 'mlcc', coreValue: 1e-7, package: '0603', textTokens: [], capability: {} }
    const mlccA = customFact('AG0603X7R104K', {
      category: 'mlcc', manufacturer: 'Murata (村田)', series: 'AG',
      specs: { capacitance: '100nF', size: '0603', dielectric: 'X7R', voltage: '50V', tolerance: '±10%' }
    })
    const mlccB = customFact('GRM188R71H104K', {
      category: 'mlcc', manufacturer: 'Murata (村田)', series: 'GRM',
      specs: { capacitance: '100nF', size: '0603', dielectric: 'X7R', voltage: '50V', tolerance: '±10%' }
    })
    expect(evaluate([mlccB, mlccA], true, mlccRequest).page(0, 10).map((d) => d.fact.entry.partNumber))
      .toEqual(['AG0603X7R104K', 'GRM188R71H104K'])

    const magSeries = customFact('AG0603MAG1K', { manufacturer: 'GaintOhm (鼎声)', series: 'MAG' })
    const grPart = customFact('GR0603F1KT5G00', { manufacturer: 'GaintOhm (鼎声)', series: 'GR' })
    expect(evaluate([grPart, magSeries]).page(0, 10).map((d) => d.fact.entry.partNumber))
      .toEqual(['AG0603MAG1K', 'GR0603F1KT5G00'])
  })

  it('requires explicit series evidence in resistor seriesMatches and uses canonical Catalog series over seriesName', () => {
    const baseSpecs = { resistanceOhm: 1000, tolerancePercent: 1, ratedPowerW: 0.1 }
    const catGrRenamed = catalogFactFixture('resistor', 0, {
      overrides: { mpn: 'CAT-GR-RENAMED', series: 'gr', seriesName: 'AG-display-label', specs: baseSpecs }
    }).fact
    const catAgRenamed = catalogFactFixture('resistor', 0, {
      overrides: { mpn: 'CAT-AG-RENAMED', series: 'ag', seriesName: 'GR-display-label', specs: baseSpecs }
    }).fact
    const catNullSeries = catalogFactFixture('resistor', 0, {
      overrides: { mpn: 'CAT-NULL-SERIES', series: '', seriesName: 'GR', specs: baseSpecs }
    }).fact
    expect(catNullSeries.entry.localCatalog?.series).toBeNull()
    const nonCatUnknown = customFact('UNK0603F1K', { manufacturer: 'Yageo (国巨)', series: '' })
    const nonCatOtherAg = customFact('AG0603OTHER', { manufacturer: 'Vishay', series: 'AG' })
    const nonCatMag = customFact('GR0603MAG', { manufacturer: 'GaintOhm (鼎声)', series: 'MAG' })
    const nonCatGr = customFact('GR0603F1KT5G00', { manufacturer: 'GaintOhm (鼎声)', series: 'GR' })
    const nonCatAg = customFact('AG0603F1KT5G00', { manufacturer: 'GaintOhm (鼎声)', series: 'AG 车规级厚膜电阻' })

    const pool = [catGrRenamed, catAgRenamed, catNullSeries, nonCatUnknown, nonCatOtherAg, nonCatMag, nonCatGr, nonCatAg]
    expect(evaluate(pool, true, { ...request, series: 'GR' }).page(0, 20).map((d) => d.fact.entry.partNumber))
      .toEqual(['CAT-GR-RENAMED', 'GR0603F1KT5G00'])
    expect(evaluate(pool, true, { ...request, series: 'AG' }).page(0, 20).map((d) => d.fact.entry.partNumber))
      .toEqual(['CAT-AG-RENAMED', 'AG0603F1KT5G00'])
  })

  it('omits duplicate entry and grPn from CandidateFacts and skips matchedItems on hard rejection', () => {
    const passing = fact('GR0603F1KT5G00')
    const decision = evaluate([passing]).page(0, 1)[0]
    expect(decision.comparison).not.toHaveProperty('entry')
    expect(decision.comparison).not.toHaveProperty('grPn')
    expect(decision.comparison.hardMatched).toBe(true)
    expect(decision.comparison.matchedItems.length).toBeGreaterThan(0)
    expect(decision.automaticApplication).toBe(false)
    expect(comparisonMatchState(decision.comparison)).toBe('compatible')

    const rejectedEntry = {
      ...passing.entry,
      specs: { ...passing.entry.specs, resistance: '2000 Ω' }
    }
    const rejected = computeCandidateFacts(resistorSemantics, request, rejectedEntry)
    expect(rejected.hardMatched).toBe(false)
    expect(rejected.specMatch).toBeNull()
    expect(rejected.matchedItems).toEqual([])
    expect(comparisonMatchState(rejected)).toBe('reference')
    expect(comparisonMatchState(undefined)).toBe('not-evaluated')
  })
})
