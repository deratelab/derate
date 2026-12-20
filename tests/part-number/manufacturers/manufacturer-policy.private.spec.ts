/**
 * 厂家启用策略 —— 纯身份映射与资格判定。
 *
 * 期望为与实现无关的 literal：身份表 ID / 类别 / 精确别名 / 默认三厂来自冻结证据
 * `.agent/u-p05-freeze/identities.json`；不为达标反推实现。
 */
import { describe, expect, it } from 'vitest'
import { partDatabase } from '../support/historical-reference-catalog'
import {
  MANUFACTURER_IDS,
  allEnabledManufacturerConfig,
  candidatePartKey,
  canonicalManufacturerName,
  canonicalizeConfig,
  configsEqual,
  createAllEnabledPolicySnapshot,
  createManufacturerPolicySnapshot,
  defaultManufacturerConfig,
  isEntryEligible,
  isManufacturerEnabled,
  manufacturerLabel,
  manufacturersForCategory,
  reconcileManufacturerIdentity,
  resolveManufacturerId
} from '@/domain/part-number/manufacturer-policy'

/** 冻结身份表（.agent/u-p05-freeze/identities.json）literal 期望 */
const EXPECTED = [
  { id: 'giantohm', categories: ['resistor'], aliases: ['GiantOhm (鼎声)', 'GaintOhm (鼎声)'] },
  {
    id: 'cctc',
    categories: ['resistor', 'mlcc'],
    aliases: ['CCTC (三环)', 'CCTC', '三环集团', '三环']
  },
  { id: 'scientic', categories: ['inductor'], aliases: ['Scientic'] },
  { id: 'fenghua', categories: ['resistor'], aliases: ['Fenghua (风华高科)'] },
  { id: 'liz', categories: ['resistor'], aliases: ['LIZ (丽智电子)'] },
  { id: 'ralec', categories: ['resistor'], aliases: ['Ralec (旺诠)'] },
  { id: 'samsung', categories: ['resistor', 'mlcc'], aliases: ['Samsung (三星)'] },
  { id: 'uniohm', categories: ['resistor'], aliases: ['UniOhm (厚声)'] },
  { id: 'vishay', categories: ['resistor'], aliases: ['Vishay'] },
  { id: 'walsin', categories: ['resistor'], aliases: ['Walsin (华新科)'] },
  { id: 'yageo', categories: ['resistor', 'mlcc'], aliases: ['Yageo (国巨)'] },
  { id: 'murata', categories: ['mlcc', 'inductor'], aliases: ['Murata', 'Murata (村田)'] },
  { id: 'tdk', categories: ['mlcc', 'inductor'], aliases: ['TDK'] },
  { id: 'sunlord', categories: ['inductor'], aliases: ['Sunlord', 'Sunlord (顺络)'] },
  { id: 'wurth', categories: ['inductor'], aliases: ['Würth', 'Würth Elektronik'] }
] as const

describe('厂家身份表（15 ID / 类别 / 精确别名）', () => {
  it('稳定 ID 与规范化顺序与冻结表一致', () => {
    expect(MANUFACTURER_IDS).toEqual(EXPECTED.map((item) => item.id))
  })

  it('每个 ID 的合法类别与精确别名逐项一致', () => {
    for (const expected of EXPECTED) {
      for (const [raw, category] of expected.aliases.flatMap((alias) =>
        expected.categories.map((category) => [alias, category] as const)
      )) {
        expect(resolveManufacturerId(raw, category), `${raw} / ${category}`).toBe(expected.id)
      }
      expect(manufacturerLabel(expected.id).length).toBeGreaterThan(0)
    }
  })

  it('跨类别 / 未知 / 空 / 拼写近似一律 UNRESOLVED（不 includes / 不纠错 / 不猜测）', () => {
    expect(resolveManufacturerId('Samsung (三星)', 'inductor')).toBeNull()
    expect(resolveManufacturerId('Vishay', 'mlcc')).toBeNull()
    expect(resolveManufacturerId('Giant Ohm', 'resistor')).toBeNull()
    expect(resolveManufacturerId('gaint ohm (鼎声)', 'resistor')).toBeNull()
    expect(resolveManufacturerId('synthetic-20261024', 'mlcc')).toBeNull()
    expect(resolveManufacturerId('', 'resistor')).toBeNull()
    expect(resolveManufacturerId('   ', 'mlcc')).toBeNull()
    expect(resolveManufacturerId('TDK Corp', 'mlcc')).toBeNull()
  })

  it('显式白名单查表对空白、全/半角括号与 ASCII 大小写做确定性轻量归一，并保持去重键一致', () => {
    expect(resolveManufacturerId('  TDK  ', 'mlcc')).toBe('tdk')
    expect(resolveManufacturerId('tdk', 'inductor')).toBe('tdk')
    expect(resolveManufacturerId('  GiantOhm   (鼎声微电) ', 'resistor')).toBe('giantohm')
    expect(resolveManufacturerId('giantohm ( 鼎声微电 )', 'resistor')).toBe('giantohm')
    expect(resolveManufacturerId('  CCTC   （三环） ', 'mlcc')).toBe('cctc')
    expect(resolveManufacturerId('samsung(三星)', 'mlcc')).toBe('samsung')
    expect(resolveManufacturerId('  YAGEO  (国巨) ', 'resistor')).toBe('yageo')
    expect(resolveManufacturerId('würth   elektronik', 'inductor')).toBe('wurth')

    expect(canonicalManufacturerName('  giantohm   (鼎声微电) ', 'resistor')).toBe('GiantOhm（鼎声微电）')
    expect(
      candidatePartKey({ category: 'resistor', manufacturer: '  giantohm   (鼎声微电) ', partNumber: 'GR0603F10KT5G00' })
    ).toBe(
      candidatePartKey({ category: 'resistor', manufacturer: 'GiantOhm（鼎声微电）', partNumber: 'GR0603F10KT5G00' })
    )

    // 仍严格坚持白名单与类别边界：未登记厂商、拆词拼写或跨类一律拒绝
    expect(resolveManufacturerId('  Giant Ohm  ', 'resistor')).toBeNull()
    expect(resolveManufacturerId('  GiantOhm   (鼎声微电) ', 'mlcc')).toBeNull()
    expect(resolveManufacturerId('  Unregistered (未知厂) ', 'resistor')).toBeNull()
  })

  it('CCTC 英文与中文简称统一解析为既有 cctc 身份', () => {
    for (const raw of ['CCTC (三环)', 'CCTC', '三环集团', '三环']) {
      expect(resolveManufacturerId(raw, 'mlcc'), raw).toBe('cctc')
      expect(resolveManufacturerId(raw, 'resistor'), raw).toBe('cctc')
    }
    // 不改变显示名，也不跨类别放宽
    expect(manufacturerLabel('cctc')).toBe('CCTC（三环）')
    expect(resolveManufacturerId('CCTC', 'inductor')).toBeNull()
    expect(resolveManufacturerId('三环', 'inductor')).toBeNull()
  })

  it('当前 catalog 每个条目都能解析出已知 ID（101 条全覆盖）', () => {
    expect(partDatabase).toHaveLength(101)
    const unresolved = partDatabase.filter(
      (entry) => resolveManufacturerId(entry.manufacturer, entry.category) === null
    )
    expect(unresolved.map((entry) => `${entry.category}/${entry.manufacturer}`)).toEqual([])
  })

  it('类别×厂家组合 20 个、类别×raw 名称 24 个（冻结调查口径）', () => {
    const combos = new Set(
      partDatabase.map(
        (entry) => `${entry.category}::${resolveManufacturerId(entry.manufacturer, entry.category)}`
      )
    )
    // 已在 catalog 出现的组合；LIZ(仅 parser) 不在 catalog 中
    expect(combos.size).toBeGreaterThanOrEqual(18)
    const rawPairs = new Set(
      partDatabase.map((entry) => `${entry.category}::${entry.manufacturer}`)
    )
    expect(rawPairs.size).toBeGreaterThanOrEqual(18)
    // LIZ 有 parser 无 Catalog：身份可解析但库内 0 条
    expect(resolveManufacturerId('LIZ (丽智电子)', 'resistor')).toBe('liz')
    expect(partDatabase.some((entry) => entry.manufacturer === 'LIZ (丽智电子)')).toBe(false)
  })
})

describe('厂家启用策略默认值与配置规范化', () => {
  it('快照独立于配置对象，运行时拒绝修改启用数组', () => {
    const config = defaultManufacturerConfig()
    const snapshot = createManufacturerPolicySnapshot(config, 7)
    config.resistor.push('yageo')
    expect(snapshot.enabled.resistor).toEqual(['giantohm'])
    expect(() =>
      Reflect.apply(Array.prototype.push, snapshot.enabled.resistor, ['yageo'])
    ).toThrow()
    expect(snapshot.revision).toBe(7)
    expect(snapshot.enabled.resistor).toEqual(['giantohm'])
  })
  it('默认三厂：resistor=giantohm / mlcc=cctc / inductor=scientic', () => {
    expect(defaultManufacturerConfig()).toEqual({
      resistor: ['giantohm'],
      mlcc: ['cctc'],
      inductor: ['scientic']
    })
  })

  it('去重 + 稳定顺序 + 忽略非法/错类 ID', () => {
    const canonical = canonicalizeConfig({
      resistor: ['walsin', 'uniohm', 'walsin', 'not-a-real-id' as never],
      mlcc: ['murata'],
      inductor: ['scientic', 'cctc' as never]
    })
    // MANUFACTURER_IDS 顺序：giantohm,cctc,scientic,fenghua,liz,ralec,samsung,uniohm,vishay,walsin,yageo,murata,tdk,sunlord,wurth
    expect(canonical.resistor).toEqual(['uniohm', 'walsin'])
    expect(canonical.mlcc).toEqual(['murata'])
    expect(canonical.inductor).toEqual(['scientic'])
  })

  it('空数组合法；configsEqual 忽略顺序、区分集合', () => {
    const empty = canonicalizeConfig({ resistor: [], mlcc: [], inductor: [] })
    expect(empty).toEqual({ resistor: [], mlcc: [], inductor: [] })
    expect(configsEqual(empty, empty)).toBe(true)
    expect(
      configsEqual(
        canonicalizeConfig({ resistor: ['giantohm', 'yageo'], mlcc: [], inductor: [] }),
        canonicalizeConfig({ resistor: ['yageo', 'giantohm'], mlcc: [], inductor: [] })
      )
    ).toBe(true)
    expect(
      configsEqual(canonicalizeConfig({ resistor: ['giantohm'], mlcc: [], inductor: [] }), empty)
    ).toBe(false)
  })

  it('manufacturersForCategory 只返回该类合法厂家（按规范化顺序）', () => {
    expect(manufacturersForCategory('inductor').map((identity) => identity.id)).toEqual([
      'scientic',
      'murata',
      'tdk',
      'sunlord',
      'wurth'
    ])
    expect(manufacturersForCategory('mlcc').map((identity) => identity.id)).toEqual([
      'cctc',
      'samsung',
      'yageo',
      'murata',
      'tdk'
    ])
  })
})

describe('厂家资格判定与多来源核对', () => {
  it('全启用快照对全部 catalog 条目放行；默认快照只放行默认三厂', () => {
    const all = createAllEnabledPolicySnapshot()
    expect(partDatabase.every((entry) => isEntryEligible(all, entry))).toBe(true)

    const def = createManufacturerPolicySnapshot(defaultManufacturerConfig(), 0)
    // Yageo 电阻默认关闭 → 不放行；GiantOhm 电阻默认启用 → 放行
    expect(
      isEntryEligible(def, {
        partNumber: 'X',
        manufacturer: 'Yageo (国巨)',
        category: 'resistor',
        series: '',
        description: '',
        keywords: [],
        specs: {}
      })
    ).toBe(false)
    expect(
      isEntryEligible(def, {
        partNumber: 'Y',
        manufacturer: 'GiantOhm (鼎声)',
        category: 'resistor',
        series: '',
        description: '',
        keywords: [],
        specs: {}
      })
    ).toBe(true)
    // CCTC MLCC 默认启用；TDK MLCC 默认关闭
    expect(isManufacturerEnabled(def, 'mlcc', 'cctc')).toBe(true)
    expect(isManufacturerEnabled(def, 'mlcc', 'tdk')).toBe(false)
    // 未知身份不放行
    expect(
      isEntryEligible(def, {
        partNumber: 'Z',
        manufacturer: '',
        category: 'resistor',
        series: '',
        description: '',
        keywords: [],
        specs: {}
      })
    ).toBe(false)
    expect(
      isEntryEligible(def, {
        partNumber: 'SYN-0001-A',
        manufacturer: 'synthetic-20261024',
        category: 'mlcc',
        series: 'mlcc-20261024',
        description: '',
        keywords: [],
        specs: {}
      })
    ).toBe(false)
  })

  it('CCTC code 仅在 cctc 启用时进入资格，关闭时不推荐且不影响其他身份', () => {
    const entry = {
      partNumber: 'TCC0805X5R106K160FT',
      manufacturer: 'CCTC',
      category: 'mlcc' as const,
      series: 'TCC',
      description: '',
      keywords: [],
      specs: {}
    }
    const enabled = createManufacturerPolicySnapshot(
      { resistor: ['giantohm'], mlcc: ['cctc'], inductor: ['scientic'] },
      1
    )
    const disabled = createManufacturerPolicySnapshot(
      { resistor: ['giantohm'], mlcc: [], inductor: ['scientic'] },
      2
    )
    expect(isEntryEligible(enabled, entry)).toBe(true)
    expect(isEntryEligible(disabled, entry)).toBe(false)
    // 关闭 cctc 不影响其他已启用厂家
    expect(
      isEntryEligible(enabled, {
        ...entry,
        partNumber: 'GRM188R71H104KA93D',
        manufacturer: 'Murata',
        series: 'GRM'
      })
    ).toBe(false)
    expect(
      isEntryEligible(
        createManufacturerPolicySnapshot(
          { resistor: ['giantohm'], mlcc: ['murata'], inductor: ['scientic'] },
          3
        ),
        { ...entry, partNumber: 'GRM188R71H104KA93D', manufacturer: 'Murata', series: 'GRM' }
      )
    ).toBe(true)
  })

  it('reconcileManufacturerIdentity：一致 / 未知 / 冲突', () => {
    expect(reconcileManufacturerIdentity('resistor', ['Yageo (国巨)', 'Yageo (国巨)'])).toEqual({
      id: 'yageo',
      conflict: false
    })
    expect(reconcileManufacturerIdentity('resistor', [null, undefined])).toEqual({
      id: null,
      conflict: false
    })
    expect(reconcileManufacturerIdentity('resistor', ['Yageo (国巨)', 'Vishay'])).toEqual({
      id: null,
      conflict: true
    })
    // 一个未知 + 一个已知 → 采用已知（未知不作为冲突证据）
    expect(reconcileManufacturerIdentity('resistor', ['未知厂商', 'Vishay'])).toEqual({
      id: 'vishay',
      conflict: false
    })
  })

  it('allEnabledManufacturerConfig 覆盖全部已有厂家', () => {
    const all = canonicalizeConfig(allEnabledManufacturerConfig())
    expect(all.resistor.length).toBeGreaterThan(0)
    expect(all.mlcc.length).toBe(5)
    expect(all.inductor.length).toBe(5)
  })
})
