import { describe, expect, it } from 'vitest'
import {
  CALC_PRESET_PREFIX,
  buildCalcPresetKey,
  loadCalcPresetFromStorage,
  parseCalcPreset,
  resolveCalcPresetNamespace,
  saveCalcPresetToStorage,
  serializeCalcPreset,
  validatePresetCandidate
} from '@/features/calculator/calcPreset'

describe('buildCalcPresetKey 预设 key 构造', () => {
  it('按 calc-preset:{namespace} 拼装', () => {
    expect(buildCalcPresetKey('Tool_buck-calculator')).toBe('calc-preset:Tool_buck-calculator')
    expect(buildCalcPresetKey('circuit-calc-buck')).toBe('calc-preset:circuit-calc-buck')
  })

  it('前缀常量与拼装结果一致', () => {
    expect(buildCalcPresetKey('x')).toBe(`${CALC_PRESET_PREFIX}:x`)
  })
})

describe('serializeCalcPreset / parseCalcPreset 往返', () => {
  const values = { vin: 12, vout: 3.3, mode: 'calc-fc' }
  const unitScales = { fsw: 1e3, l: 1e-6 }

  it('序列化后可完整解析还原', () => {
    const raw = serializeCalcPreset(values, unitScales)
    expect(raw).not.toBeNull()
    const parsed = parseCalcPreset(raw)
    expect(parsed).toEqual({ values, unitScales })
  })

  it('空 namespace / 非法入参序列化返回 null', () => {
    expect(serializeCalcPreset(null as never, unitScales)).toBeNull()
    expect(serializeCalcPreset(values, null as never)).toBeNull()
  })

  it('非法 JSON / 缺字段解析返回 null', () => {
    expect(parseCalcPreset(null)).toBeNull()
    expect(parseCalcPreset('not-json')).toBeNull()
    expect(parseCalcPreset('{"version":1}')).toBeNull()
    expect(parseCalcPreset('{"values":{},"unitScales":{}}')).toEqual({ values: {}, unitScales: {} })
  })

  it('带版本号与保存时间戳，向前兼容', () => {
    const raw = serializeCalcPreset(values, unitScales)
    const obj = JSON.parse(raw as string)
    expect(obj.version).toBe(1)
    expect(typeof obj.savedAt).toBe('number')
    // 额外字段不影响解析
    expect(parseCalcPreset(raw)).toEqual({ values, unitScales })
  })
})


describe('完整工具上下文校验', () => {
  const fields = [
    { key: 'mode', type: 'select' as const, options: [{ value: 'calc-fc' }, { value: 'calc-l' }] },
    { key: 'l', unitOptions: [{ scale: 1e-6 }, { scale: 1 }] },
    { key: 'fc', unitOptions: [{ scale: 1e3 }, { scale: 1 }] }
  ]
  const base = { values: { mode: 'calc-fc', l: 10, fc: 100 }, unitScales: { l: 1e-6, fc: 1e3 } }
  it('合法零、完整数字字符串及当前模式隐藏字段仍完整读取', () => {
    expect(validatePresetCandidate(base, fields)).toBe(true)
    expect(validatePresetCandidate({ ...base, values: { ...base.values, l: '0.00e-400', fc: '1e2' } }, fields)).toBe(true)
  })
  it.each([
    { values: { ...base.values, mode: 'oops' } }, { values: { ...base.values, fc: '1e' } },
    { values: { ...base.values, l: '1e-400' } }, { values: { ...base.values, l: Infinity } },
    { unitScales: { ...base.unitScales, l: 7 } }, { unitScales: { ...base.unitScales, unknown: 1 } },
    { values: { ...base.values, l: { nested: 1 } } }
  ])('拒绝不适用候选 %j', patch => {
    expect(validatePresetCandidate({ ...base, ...patch } as never, fields)).toBe(false)
  })
  it('容器数组与未知版本被拒绝，附加元数据不需迁移', () => {
    expect(parseCalcPreset(JSON.stringify({ version: 1, values: [], unitScales: {} }))).toBeNull()
    expect(parseCalcPreset(JSON.stringify({ version: 1, values: {}, unitScales: [] }))).toBeNull()
    expect(parseCalcPreset(JSON.stringify({ version: 2, ...base }))).toBeNull()
    expect(parseCalcPreset(JSON.stringify({ version: 1, ...base, metadata: { preserve: true } }))).toEqual(base)
    expect(serializeCalcPreset([] as never, {})).toBeNull()
  })
})

describe('统一预设命名空间与存储读写流程', () => {
  const fields = [
    { key: 'vin', unitOptions: [{ scale: 1 }] },
    { key: 'fsw', unitOptions: [{ scale: 1e3 }, { scale: 1e6 }] }
  ]
  const current = { values: { vin: 12, fsw: 500 }, unitScales: { vin: 1, fsw: 1e3 } }

  it('按路由名、路径、回退路径与默认名推导命名空间', () => {
    expect(resolveCalcPresetNamespace({ name: 'BuckCalc', path: '/tools/circuit-calc/buck' })).toBe('BuckCalc')
    expect(resolveCalcPresetNamespace({ path: '/tools/circuit-calc/buck' })).toBe('tools-circuit-calc-buck')
    expect(resolveCalcPresetNamespace({ path: '/' }, '/tools/circuit-calc/boost')).toBe('tools-circuit-calc-boost')
    expect(resolveCalcPresetNamespace(undefined)).toBe('calculator')
  })

  it('区分缺失、损坏、存储异常与合法合并恢复', () => {
    const map = new Map<string, string>()
    const storage = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => void map.set(key, value)
    }

    expect(loadCalcPresetFromStorage('buck', current, fields, storage)).toEqual({ ok: false, reason: 'empty' })
    expect(
      saveCalcPresetToStorage('buck', { values: { vin: '1e', fsw: 500 }, unitScales: { vin: 1, fsw: 1e3 } }, fields, storage)
    ).toEqual({ ok: false, reason: 'invalid' })

    const saved = saveCalcPresetToStorage('buck', current, fields, storage)
    expect(saved).toEqual({ ok: true, savedAt: expect.any(Number) })
    const serialized = map.get(buildCalcPresetKey('buck'))!
    expect(
      loadCalcPresetFromStorage('buck', { values: { vin: 5, fsw: 100 }, unitScales: { vin: 1, fsw: 1e6 } }, fields, storage)
    ).toEqual({ ok: true, payload: current, savedAt: JSON.parse(serialized).savedAt })
    expect(map.get(buildCalcPresetKey('buck'))).toBe(serialized)

    for (const savedAt of [undefined, 'invalid', 1e16]) {
      const previous = JSON.stringify({ ...current, version: 1, savedAt })
      map.set(buildCalcPresetKey('buck'), previous)
      expect(loadCalcPresetFromStorage('buck', current, fields, storage))
        .toEqual({ ok: true, payload: current, savedAt: null })
      expect(map.get(buildCalcPresetKey('buck'))).toBe(previous)
    }

    map.set(buildCalcPresetKey('buck'), '{corrupt')
    expect(loadCalcPresetFromStorage('buck', current, fields, storage)).toEqual({ ok: false, reason: 'invalid' })

    const failingStorage = {
      getItem: () => { throw new Error('denied') },
      setItem: () => { throw new Error('quota') }
    }
    expect(loadCalcPresetFromStorage('buck', current, fields, failingStorage)).toMatchObject({ ok: false, reason: 'storage' })
    expect(saveCalcPresetToStorage('buck', current, fields, failingStorage)).toMatchObject({ ok: false, reason: 'storage' })
  })
})
