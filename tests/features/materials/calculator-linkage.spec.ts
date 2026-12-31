import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter, isNavigationFailure, NavigationFailureType } from 'vue-router'
import { locale, setLocale, t } from '@/composables/useLocale'
import { resolveConverterSubmode } from '@/features/calculator/converter-mode'
import {
  clearCalculatorLinkage,
  commitCandidateBackToCalculator,
  consumeCalculatorSnapshot,
  consumePendingForwardHandoff,
  consumeSelectionReturn,
  extractReversePassiveData,
  getActiveCalculatorLinkage,
  peekCalculatorSnapshot,
  returnToCalculatorWithoutApply,
  startCalculatorToSelectionLinkage,
  syncLinkageWithRoute
} from '@/features/materials/calculator-linkage'
import type { BusinessDecision } from '@/features/materials/part-number/candidate-evaluation'
import { catalogFactFixture } from '../catalog/record-fixture'

function makeCatalogInductorDecision(overrides?: { dcrOhm?: number; customParams?: { key: string; label: string; value: string; unit: string }[] }): BusinessDecision {
  const { fact } = catalogFactFixture('inductor', 0, {
    hydrated: true,
    overrides: {
      mfr: 'sunlord',
      manufacturerName: 'Sunlord',
      mpn: 'SWPA5040S150MT',
      packageCode: '5040',
      series: 'swpa',
      seriesName: 'SWPA',
      specsSummary: '15uH Isat=4.5A',
      specs: { inductanceH: 15e-6, saturationCurrentA: 4.5, ...overrides },
      archiveSha256: 'a'.repeat(64)
    }
  })
  return {
    fact,
    compatible: true,
    eligibleForVerifiedSelection: true,
    recommended: true,
    comparison: {
      hardMatched: true,
      capabilityReasons: [],
      specMatch: { score: 1, totalWeight: 100, matchedWeight: 100, breakdown: [] }
    }
  } as unknown as BusinessDecision
}

function makeUnverifiedRuleDecision(category: 'resistor' | 'mlcc' | 'inductor', specs: Record<string, string>): BusinessDecision {
  return {
    fact: {
      identity: `generated:test:${category}`,
      source: 'rule-generated',
      parameterSupport: 'supported',
      entry: {
        partNumber: category === 'resistor' ? 'GR0603F10KT5G00' : category === 'mlcc' ? 'TCC0603X7R106K250CT' : 'SKFB252010PL100M',
        manufacturer: 'GiantOhm',
        category,
        series: 'GR',
        description: '',
        keywords: [],
        specs
      },
      evidence: {}
    },
    compatible: true,
    eligibleForVerifiedSelection: false,
    recommended: false,
    comparison: {
      hardMatched: true,
      capabilityReasons: []
    }
  } as unknown as BusinessDecision
}

afterEach(() => {
  clearCalculatorLinkage(true)
})

describe('计算器 ↔ 选型页 双向内存联动服务', () => {
  it('keeps one-way handoff identity, canonical facts and snapshot while presentation follows locale', async () => {
    const prior = locale.value
    try {
      setLocale('zh-CN')
      const snapshot = {
        calculatorId: 'buck-calculator' as const,
        savedAt: 1,
        conditions: { vin: '24' },
        chip: {},
        parts: { l: '10' },
        boundParts: {}
      }
      const formFields = { inductance: '10uH', current: 'Isat 2.3A Irms 2A' }
      const session = await startCalculatorToSelectionLinkage({
        calculatorId: 'buck-calculator',
        calculatorName: () => t('calculator.buck-converter-calculator'),
        calculatorRoute: '/tools/circuit-calc/buck',
        slotKey: 'l',
        slotLabel: () => t('calculator.inductor-l'),
        category: 'inductor',
        formFields,
        expectedReverseFields: ['inductance', 'isat', 'irms'],
        summaryNote: () =>
          t('calculator.linkage-inductance', { label: t('calculator.inductor-l'), value: '10uH' }),
        advisoryNote: () => t('calculator.linkage-ripple-cap-advice'),
        snapshot,
        navigator: vi.fn()
      })
      const id = session.id
      const chinese = [
        session.calculatorName,
        session.slotLabel,
        session.summaryNote,
        session.advisoryNote
      ]
      expect(consumePendingForwardHandoff()).toBe(session)
      for (const language of ['en-US', 'zh-CN'] as const) {
        setLocale(language)
        expect(getActiveCalculatorLinkage()).toBe(session)
        expect(session.id).toBe(id)
        expect(session.formFields).toEqual(formFields)
        expect(session.consumed).toBe(true)
        expect(session.summaryNote).toContain('10uH')
        const copy = [
          session.calculatorName,
          session.slotLabel,
          session.summaryNote,
          session.advisoryNote
        ]
        if (language === 'en-US') {
          copy.forEach((value, index) => expect(value).not.toBe(chinese[index]))
        } else {
          expect(copy).toEqual(chinese)
        }
      }
      expect(consumePendingForwardHandoff()).toBeNull()
      expect(consumeCalculatorSnapshot('buck-calculator')).toEqual(snapshot)
    } finally {
      setLocale(prior)
    }
  })

  it('正向交接令牌仅消费一次，切页/返回设置不重复触发，离开非选型/设置路由自动清理', async () => {
    const nav = vi.fn()
    await startCalculatorToSelectionLinkage({
      calculatorId: 'buck-calculator',
      calculatorName: 'Buck 降压转换器计算',
      calculatorRoute: '/tools/circuit-calc/buck',
      slotKey: 'l',
      slotLabel: '电感 L',
      category: 'inductor',
      formFields: { inductance: '10uH', current: 'Isat 2.3A Irms 2A' },
      expectedReverseFields: ['inductance', 'dcr', 'isat', 'irms'],
      summaryNote: '电感 L：10uH',
      snapshot: {
        calculatorId: 'buck-calculator',
        savedAt: 1,
        conditions: { vin: '24' },
        chip: { fsw: '500' },
        parts: { l: '10', dcr: '0.12' },
        boundParts: {}
      },
      navigator: nav
    })

    // 仅传 view，绝不携带粘性参数
    expect(nav).toHaveBeenCalledWith({
      path: '/tools/part-number/selector',
      query: { view: 'inductor' }
    })

    const first = consumePendingForwardHandoff()
    expect(first?.slotKey).toBe('l')
    // 第二次消费返回 null（防止跳设置返回或切 Tab 二次触发）
    expect(consumePendingForwardHandoff()).toBeNull()

    // 访问设置页不清空联动横幅
    syncLinkageWithRoute('/tools/settings')
    expect(getActiveCalculatorLinkage()).not.toBeNull()

    // 离开到无关路由（如串口）自动清空联动横幅
    syncLinkageWithRoute('/tools/communication/serial-port')
    expect(getActiveCalculatorLinkage()).toBeNull()
  })

  it('从带下划线的自定义参数读取温升电流并保留原键', () => {
    const customParams = [{ key: 'inductor_irms', label: '电流', value: '850', unit: 'mA' }]
    const decision = makeCatalogInductorDecision({ customParams })
    const { patch, binding } = extractReversePassiveData(decision, ['irms'])
    expect(patch.rmsCurrentA).toBeCloseTo(0.85)
    expect(binding.trust).toBe('catalog-verified')
    expect(customParams[0].key).toBe('inductor_irms')
  })

  it('反向提取严格执行局部合并、诚实标识缺失字段与真实三态信任，绝不填 0 猜测', () => {
    // 1. 已核验电感：提供 L 和 Isat，缺失 DCR 与 Irms
    const catalogInd = makeCatalogInductorDecision()
    const { patch: indPatch, binding: indBinding } = extractReversePassiveData(catalogInd, [
      'inductance',
      'dcr',
      'isat',
      'irms'
    ])
    expect(indPatch.inductanceH).toBe(15e-6)
    expect(indPatch.saturationCurrentA).toBe(4.5)
    expect(indPatch.dcrOhm).toBeUndefined()
    expect(indPatch.rmsCurrentA).toBeUndefined()
    expect(indBinding.trust).toBe('catalog-verified')
    expect(indBinding.appliedFields).toEqual(['感值 L', '饱和电流 Isat'])
    expect(indBinding.missingFields).toEqual(['DCR', '温升电流 Irms'])

    // 2. 未核验规则电阻（含 0Ω 合法值）
    const zeroRes = makeUnverifiedRuleDecision('resistor', { resistance: '0Ω', tolerance: '±1%', power: '1/10W' })
    const { patch: rPatch, binding: rBinding } = extractReversePassiveData(zeroRes, [
      'resistance',
      'tolerance',
      'power'
    ])
    expect(rPatch.resistanceOhm).toBe(0)
    expect(rPatch.tolerance).toBe('±1%')
    expect(rPatch.ratedPowerW).toBeCloseTo(0.1, 6)
    expect(rBinding.trust).toBe('unverified')
    expect(rBinding.sourceLabel).toContain('未核验')

    // 3. MLCC 缺失 ESR 时严禁补 0
    const mlcc = makeUnverifiedRuleDecision('mlcc', { capacitance: '10uF', voltage: '25V', dielectric: 'X5R' })
    const { patch: cPatch, binding: cBinding } = extractReversePassiveData(mlcc, [
      'capacitance',
      'esr',
      'voltage'
    ])
    expect(cPatch.capacitanceF).toBeCloseTo(10e-6, 12)
    expect(cPatch.esrOhm).toBeUndefined()
    expect(cPatch.ratedVoltageV).toBe(25)
    expect(cBinding.missingFields).toEqual(['ESR'])
  })

  it('提交反向带回后消费载荷与快照均为一次性', async () => {
    const nav = vi.fn()
    await startCalculatorToSelectionLinkage({
      calculatorId: 'buck-calculator',
      calculatorName: 'Buck',
      calculatorRoute: '/tools/circuit-calc/buck',
      slotKey: 'l',
      slotLabel: '电感 L',
      category: 'inductor',
      formFields: { inductance: '10uH' },
      expectedReverseFields: ['inductance', 'dcr', 'isat', 'irms'],
      summaryNote: '电感 L',
      snapshot: {
        calculatorId: 'buck-calculator',
        savedAt: 1,
        conditions: { vin: '24' },
        chip: {},
        parts: { dcr: '0.12' },
        boundParts: {}
      },
      navigator: nav
    })
    const payload = await commitCandidateBackToCalculator(makeCatalogInductorDecision(), nav)
    expect(payload?.slotKey).toBe('l')
    expect(nav).toHaveBeenLastCalledWith('/tools/circuit-calc/buck')
    expect(getActiveCalculatorLinkage()).toBeNull()

    expect(consumeCalculatorSnapshot('buck-calculator')?.conditions).toEqual({ vin: '24' })
    expect(consumeCalculatorSnapshot('buck-calculator')).toBeNull()
    expect(consumeSelectionReturn('buck-calculator')?.patch.inductanceH).toBe(15e-6)
    expect(consumeSelectionReturn('buck-calculator')).toBeNull()
  })

  it('模式感知双向联动：四套 Buck/Boost 设计与快速纹波快照独立存储，带回载荷严格校验拓扑与子模式', async () => {
    const nav = vi.fn()
    // 先保存 Buck 设计快照与 Boost 快速纹波快照，确认互不覆盖
    await startCalculatorToSelectionLinkage({
      calculatorId: 'buck-calculator',
      calculatorName: 'Buck 降压转换器计算',
      calculatorRoute: '/tools/circuit-calc/buck',
      sourceTopology: 'buck',
      sourceSubmode: 'design',
      slotKey: 'l',
      slotLabel: '电感 L',
      category: 'inductor',
      formFields: { inductance: '10uH' },
      expectedReverseFields: ['inductance'],
      summaryNote: 'Buck 设计电感',
      snapshot: {
        calculatorId: 'buck-calculator',
        sourceTopology: 'buck',
        sourceSubmode: 'design',
        savedAt: 1,
        conditions: { vin: '18' },
        chip: {},
        parts: {},
        boundParts: {}
      },
      navigator: nav
    })
    await startCalculatorToSelectionLinkage({
      calculatorId: 'ripple-estimator',
      calculatorName: 'Boost 快速纹波验算',
      calculatorRoute: '/tools/circuit-calc/boost?mode=ripple',
      sourceTopology: 'boost',
      sourceSubmode: 'ripple',
      slotKey: 'cout',
      slotLabel: '输出电容 Cout',
      category: 'mlcc',
      formFields: { capacitance: '47uF' },
      expectedReverseFields: ['capacitance', 'esr', 'voltage'],
      summaryNote: 'Boost 快速纹波电容',
      snapshot: {
        calculatorId: 'ripple-estimator',
        sourceTopology: 'boost',
        sourceSubmode: 'ripple',
        savedAt: 2,
        conditions: { topology: 'boost', vin: 5, numCaps: 2 },
        chip: {},
        parts: {},
        boundParts: {}
      },
      navigator: nav
    })

    const mlccDecision = makeUnverifiedRuleDecision('mlcc', {
      capacitance: '22uF',
      voltage: '25V',
      esr: '5mΩ'
    })
    const payload = await commitCandidateBackToCalculator(mlccDecision, nav)
    expect(payload?.calculatorId).toBe('ripple-estimator')
    expect(payload?.sourceTopology).toBe('boost')
    expect(payload?.sourceSubmode).toBe('ripple')
    expect(nav).toHaveBeenLastCalledWith('/tools/circuit-calc/boost?mode=ripple')

    // 错误拓扑或错误子模式绝不可误消费 Boost 快速纹波带回载荷与快照
    expect(consumeSelectionReturn('ripple-estimator', { topology: 'buck', submode: 'ripple' })).toBeNull()
    expect(consumeSelectionReturn('boost-calculator', { topology: 'boost', submode: 'design' })).toBeNull()
    expect(consumeSelectionReturn('ripple-estimator')).toBeNull()
    expect(consumeCalculatorSnapshot('ripple-estimator', { topology: 'buck', submode: 'ripple' })).toBeNull()

    // 精准匹配的 Boost 快速纹波成功消费，且 Buck 设计快照独立完好
    const boostReturn = consumeSelectionReturn('ripple-estimator', {
      topology: 'boost',
      submode: 'ripple'
    })
    expect(boostReturn?.patch.capacitanceF).toBeCloseTo(22e-6, 12)
    expect(boostReturn?.patch.esrOhm).toBeCloseTo(5e-3, 12)
    expect(
      consumeCalculatorSnapshot('ripple-estimator', { topology: 'boost', submode: 'ripple' })?.conditions
    ).toMatchObject({ topology: 'boost', numCaps: 2 })
    expect(
      consumeCalculatorSnapshot('buck-calculator', { topology: 'buck', submode: 'design' })?.conditions
    ).toEqual({ vin: '18' })
  })
})

it.each(['0.1Ω', '100mΩ', 'DCR 0.1Ω'])('carries a rule DCR of %s into the calculator', (dcr) => {
  const row = makeUnverifiedRuleDecision('inductor', { inductance: '1μH', dcr })
  const { patch } = extractReversePassiveData(row, ['dcr'])
  expect(patch.dcrOhm).toBe(0.1)
})

it.each([undefined, -1])('keeps missing or invalid catalog DCR (%s) unknown despite custom text', (dcrOhm) => {
  const decision = makeCatalogInductorDecision({
    dcrOhm,
    customParams: [{ key: 'coil_dcr', label: '直流电阻', value: '100', unit: 'mΩ' }]
  })
  const { patch, binding } = extractReversePassiveData(decision, ['dcr'])
  expect(patch.dcrOhm).toBeUndefined()
  expect(binding.missingFields).toContain('DCR')
  expect(binding.dcrWarning).toBe(dcrOhm === undefined ? undefined : 'invalid-dcr')
})

it('preserves explicit zero catalog DCR and never substitutes a malformed rule value', () => {
  const measured = makeCatalogInductorDecision({ dcrOhm: 0 })
  const malformed = makeUnverifiedRuleDecision('inductor', { inductance: '1μH', dcr: '-5mΩ' })
  const returned = extractReversePassiveData(measured, ['dcr'])
  expect(returned.patch.dcrOhm).toBe(0)
  expect(returned.binding.dcrWarning).toBe('zero-applied')
  expect(extractReversePassiveData(measured, ['dcr'], []).binding.dcrWarning).toBe('zero-reference')
  expect(extractReversePassiveData(malformed, ['dcr']).patch.dcrOhm).toBeUndefined()
})


const calculatorPath = '/tools/circuit-calc/buck'
const selectionPath = '/tools/part-number/selector'

async function navigationFixture() {
  const component = { render: () => null }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: calculatorPath, component },
      { path: selectionPath, component },
      { path: '/tools/settings', component },
      { path: '/tools/communication/serial-port', component }
    ]
  })
  router.onError(() => {})
  router.afterEach((to, _from, failure) => {
    if (!failure) syncLinkageWithRoute(to.path, resolveConverterSubmode(to.query.mode))
  })
  await router.push(calculatorPath)
  return router
}

function forwardOptions(navigator: Parameters<typeof startCalculatorToSelectionLinkage>[0]['navigator'], vin = '24') {
  return {
    calculatorId: 'buck-calculator' as const,
    calculatorName: 'Buck',
    calculatorRoute: calculatorPath,
    sourceTopology: 'buck' as const,
    sourceSubmode: 'design' as const,
    slotKey: 'l',
    slotLabel: 'L',
    category: 'inductor' as const,
    formFields: { inductance: '10uH' },
    expectedReverseFields: ['inductance'] as const,
    summaryNote: 'L',
    snapshot: {
      calculatorId: 'buck-calculator' as const,
      savedAt: 1,
      conditions: { vin },
      chip: {},
      parts: { l: '10' },
      boundParts: {}
    },
    navigator
  }
}

const buckDesign = { topology: 'buck', submode: 'design' } as const

describe('navigation attempts cannot leave a latent calculator return', () => {
  it('cleans a forward snapshot on a real resolved navigation abort and allows an explicit retry', async () => {
    const router = await navigationFixture()
    const unguard = router.beforeEach((to) => to.path === selectionPath ? false : undefined)
    const failed = startCalculatorToSelectionLinkage(forwardOptions((to) => router.push(to)))
    await expect(failed).rejects.toSatisfy((error: unknown) =>
      isNavigationFailure(error, NavigationFailureType.aborted)
    )
    expect(router.currentRoute.value.path).toBe(calculatorPath)
    expect(getActiveCalculatorLinkage()).toBeNull()
    expect(peekCalculatorSnapshot('buck-calculator', buckDesign)).toBeNull()
    unguard()
    const retry = await startCalculatorToSelectionLinkage(forwardOptions((to) => router.push(to), '36'))
    expect(router.currentRoute.value.path).toBe(selectionPath)
    expect(consumePendingForwardHandoff()).toBe(retry)
    expect(consumeCalculatorSnapshot('buck-calculator', buckDesign)?.conditions).toEqual({ vin: '36' })
  })

  it.each(['aborted', 'rejected'] as const)('keeps the source session retryable but removes the return patch on %s navigation', async (failure) => {
    const router = await navigationFixture()
    const session = await startCalculatorToSelectionLinkage(forwardOptions((to) => router.push(to)))
    expect(consumePendingForwardHandoff()).toBe(session)
    const unguard = router.beforeEach((to) => {
      if (to.path !== calculatorPath) return
      if (failure === 'rejected') throw Error('route refused')
      return false
    })
    const result = commitCandidateBackToCalculator(makeCatalogInductorDecision(), (to) => router.push(to))
    if (failure === 'aborted') {
      await expect(result).rejects.toSatisfy((error: unknown) =>
        isNavigationFailure(error, NavigationFailureType.aborted)
      )
    } else {
      await expect(result).rejects.toThrow('route refused')
    }
    expect(router.currentRoute.value.path).toBe(selectionPath)
    expect(getActiveCalculatorLinkage()).toBe(session)
    expect(consumePendingForwardHandoff()).toBeNull()
    expect(consumeSelectionReturn('buck-calculator', buckDesign)).toBeNull()
    expect(peekCalculatorSnapshot('buck-calculator', buckDesign)?.conditions).toEqual({ vin: '24' })

    unguard()
    await router.push(calculatorPath)
    expect(consumeSelectionReturn('buck-calculator', buckDesign)).toBeNull()
    const restored = consumeCalculatorSnapshot('buck-calculator', buckDesign)
    expect(restored?.conditions).toEqual({ vin: '24' })
  })

  it('cancelled return without apply keeps a consumed handoff retryable and never creates a patch', async () => {
    const router = await navigationFixture()
    const session = await startCalculatorToSelectionLinkage(forwardOptions((to) => router.push(to)))
    consumePendingForwardHandoff()
    const unguard = router.beforeEach((to) => to.path === calculatorPath ? false : undefined)
    expect(await returnToCalculatorWithoutApply((to) => router.push(to))).toBe(false)
    expect(getActiveCalculatorLinkage()).toBe(session)
    expect(consumePendingForwardHandoff()).toBeNull()
    expect(consumeSelectionReturn('buck-calculator', buckDesign)).toBeNull()
    unguard()
    expect(await returnToCalculatorWithoutApply((to) => router.push(to))).toBe(true)
    expect(router.currentRoute.value.path).toBe(calculatorPath)
    expect(consumeCalculatorSnapshot('buck-calculator', buckDesign)?.conditions).toEqual({ vin: '24' })
  })

  it('late rejected forward navigation cannot retire a newer handoff and snapshot for the same context', async () => {
    let reject!: (reason: Error) => void
    const old = startCalculatorToSelectionLinkage(forwardOptions(() => new Promise((_resolve, fail) => { reject = fail })))
    const observed = expect(old).rejects.toThrow('old attempt')
    const latest = await startCalculatorToSelectionLinkage(forwardOptions(vi.fn(), '48'))
    reject(Error('old attempt'))
    await observed
    expect(getActiveCalculatorLinkage()).toBe(latest)
    expect(consumeCalculatorSnapshot('buck-calculator', buckDesign)?.conditions).toEqual({ vin: '48' })
  })

  it('late rejected return cannot revive an old handoff or clobber a newer snapshot', async () => {
    await startCalculatorToSelectionLinkage(forwardOptions(vi.fn()))
    let reject!: (reason: Error) => void
    const old = commitCandidateBackToCalculator(makeCatalogInductorDecision(), () => new Promise((_resolve, fail) => { reject = fail }))
    const observed = expect(old).rejects.toThrow('old return')
    const latest = await startCalculatorToSelectionLinkage(forwardOptions(vi.fn(), '48'))
    reject(Error('old return'))
    await observed
    expect(getActiveCalculatorLinkage()).toBe(latest)
    expect(consumeSelectionReturn('buck-calculator', buckDesign)).toBeNull()
    expect(consumeCalculatorSnapshot('buck-calculator', buckDesign)?.conditions).toEqual({ vin: '48' })
  })

  it('a real redirect to the other converter mode invalidates the unconsumed return', async () => {
    const router = await navigationFixture()
    await startCalculatorToSelectionLinkage(forwardOptions((to) => router.push(to)))
    const unguard = router.beforeEach((to) => {
      if (to.path === calculatorPath && to.query.mode !== 'ripple')
        return { path: calculatorPath, query: { mode: 'ripple' } }
    })
    await commitCandidateBackToCalculator(makeCatalogInductorDecision(), (to) => router.push(to))
    expect(router.currentRoute.value.fullPath).toBe(calculatorPath + '?mode=ripple')
    expect(consumeSelectionReturn('buck-calculator', { topology: 'buck', submode: 'ripple' })).toBeNull()
    unguard()
    await router.push(calculatorPath)
    expect(consumeSelectionReturn('buck-calculator', buckDesign)).toBeNull()
  })

  it('duplicate mode redirect is not the requested ripple return and cannot revive on canonical navigation', async () => {
    const router = await navigationFixture()
    const options = forwardOptions((to) => router.push(to))
    const ripple = { topology: 'buck', submode: 'ripple' } as const
    await startCalculatorToSelectionLinkage({
      ...options,
      calculatorId: 'ripple-estimator',
      calculatorRoute: calculatorPath + '?mode=ripple',
      sourceSubmode: 'ripple',
      snapshot: { ...options.snapshot, calculatorId: 'ripple-estimator' }
    })
    const unguard = router.beforeEach((to) => {
      if (to.path === calculatorPath && to.query.mode === 'ripple')
        return { path: calculatorPath, query: { mode: ['ripple', 'design'] } }
    })
    await commitCandidateBackToCalculator(makeCatalogInductorDecision(), (to) => router.push(to))
    expect(router.currentRoute.value.query.mode).toEqual(['ripple', 'design'])
    expect(consumeSelectionReturn('ripple-estimator', { topology: 'buck', submode: 'design' })).toBeNull()
    unguard()
    await router.push(calculatorPath + '?mode=ripple')
    expect(consumeSelectionReturn('ripple-estimator', ripple)).toBeNull()
  })

  it('an explicitly retried return after a real abort reaches the matching context once', async () => {
    const router = await navigationFixture()
    await startCalculatorToSelectionLinkage(forwardOptions((to) => router.push(to)))
    const unguard = router.beforeEach((to) => to.path === calculatorPath ? false : undefined)
    await expect(commitCandidateBackToCalculator(makeCatalogInductorDecision(), (to) => router.push(to)))
      .rejects.toSatisfy((reason: unknown) => isNavigationFailure(reason, NavigationFailureType.aborted))
    expect(consumeSelectionReturn('buck-calculator', buckDesign)).toBeNull()
    unguard()
    const payload = await commitCandidateBackToCalculator(makeCatalogInductorDecision(), (to) => router.push(to))
    expect(router.currentRoute.value.path).toBe(calculatorPath)
    expect(consumeSelectionReturn('buck-calculator', { topology: 'buck', submode: 'ripple' })).toBeNull()
    expect(consumeSelectionReturn('buck-calculator', buckDesign)).toBe(payload)
    expect(consumeSelectionReturn('buck-calculator', buckDesign)).toBeNull()
  })

  it('an unrelated actual route cannot retain an unconsumed return until a later calculator visit', async () => {
    const router = await navigationFixture()
    await startCalculatorToSelectionLinkage(forwardOptions((to) => router.push(to)))
    await commitCandidateBackToCalculator(makeCatalogInductorDecision(), (to) => router.push(to))
    expect(router.currentRoute.value.path).toBe(calculatorPath)
    await router.push('/tools/communication/serial-port')
    await router.push(calculatorPath)
    expect(consumeSelectionReturn('buck-calculator', buckDesign)).toBeNull()
  })
})
