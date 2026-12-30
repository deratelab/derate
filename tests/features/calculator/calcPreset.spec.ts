import { describe, expect, it } from 'vitest'
import {
  loadCalcPresetFromStorage,
  resolveCalcPresetNamespace,
  saveCalcPresetToStorage,
  type CalcPresetPayload,
  type PresetField
} from '@/features/calculator/calcPreset'

const namespace = 'Tool_buck-calculator'
const storageKey = 'calc-preset:Tool_buck-calculator'
const fields: PresetField[] = [
  { key: 'mode', type: 'select', options: [{ value: 'calc-fc' }, { value: 'calc-l' }] },
  { key: 'l', unitOptions: [{ scale: 1e-6 }, { scale: 1 }] },
  { key: 'fc', unitOptions: [{ scale: 1e3 }, { scale: 1 }] }
]
const base = { values: { mode: 'calc-fc', l: 10, fc: 100 }, unitScales: { l: 1e-6, fc: 1e3 } }
function memoryStorage() {
  const map = new Map<string, string>()
  return {
    map,
    storage: {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => void map.set(key, value)
    }
  }
}

describe('真实预设存储契约', () => {
  it('写入既定命名空间、v1 时间戳、字段与倍率，从独立草稿完整恢复', () => {
    const { map, storage } = memoryStorage()
    const result = saveCalcPresetToStorage(namespace, base, fields, storage)
    expect(result).toEqual({ ok: true, savedAt: expect.any(Number) })
    expect([...map.keys()]).toEqual([storageKey])
    const raw = map.get(storageKey)!
    const savedAt = JSON.parse(raw).savedAt
    expect(JSON.parse(raw)).toEqual({ version: 1, savedAt, ...base })
    expect(savedAt).toBeGreaterThan(0)
    const current = { values: { mode: 'calc-l', l: 2, fc: 5 }, unitScales: { l: 1, fc: 1 } }
    expect(loadCalcPresetFromStorage(namespace, current, fields, storage)).toEqual({
      ok: true,
      payload: base,
      savedAt
    })
    expect(map.get(storageKey)).toBe(raw)
    expect(loadCalcPresetFromStorage('circuit-calc-buck', current, fields, storage)).toEqual({
      ok: false,
      reason: 'empty'
    })
  })

  it('拒绝非对象载荷而不改写已有存储', () => {
    const { map, storage } = memoryStorage()
    map.set(storageKey, 'prior')
    for (const payload of [
      { ...base, values: null },
      { ...base, unitScales: null },
      { ...base, values: [] }
    ]) {
      expect(saveCalcPresetToStorage(namespace, payload as never, undefined, storage)).toEqual({
        ok: false,
        reason: 'serialize'
      })
      expect(map.get(storageKey)).toBe('prior')
    }
  })

  it('拒绝损坏 JSON、缺字段、数组容器、未知版本；原始存储不被改写', () => {
    const { map, storage } = memoryStorage()
    expect(loadCalcPresetFromStorage(namespace, base, fields, storage)).toEqual({
      ok: false,
      reason: 'empty'
    })
    for (const raw of [
      '',
      'not-json',
      '{"version":1}',
      JSON.stringify({ version: 1, values: [], unitScales: {} }),
      JSON.stringify({ version: 1, values: {}, unitScales: [] }),
      JSON.stringify({ version: 2, ...base })
    ]) {
      map.set(storageKey, raw)
      expect(loadCalcPresetFromStorage(namespace, base, fields, storage)).toEqual({
        ok: false,
        reason: 'invalid'
      })
      expect(map.get(storageKey)).toBe(raw)
    }
  })

  it('旧版无版本/时间或部分字段保留，附加元数据和原始字面值不被迁移', () => {
    const { map, storage } = memoryStorage()
    for (const saved of [
      { values: {}, unitScales: {} },
      { values: { fc: '1e2' }, unitScales: { fc: 1e3 }, metadata: { preserve: true } }
    ]) {
      const raw = JSON.stringify(saved)
      map.set(storageKey, raw)
      const expected = {
        values: { ...base.values, ...saved.values },
        unitScales: { ...base.unitScales, ...saved.unitScales }
      }
      expect(loadCalcPresetFromStorage(namespace, base, fields, storage)).toEqual({
        ok: true,
        payload: expected,
        savedAt: null
      })
      expect(map.get(storageKey)).toBe(raw)
    }
    for (const savedAt of [undefined, 'invalid', 1e16]) {
      const raw = JSON.stringify({ ...base, version: 1, savedAt })
      map.set(storageKey, raw)
      expect(loadCalcPresetFromStorage(namespace, base, fields, storage)).toEqual({
        ok: true,
        payload: base,
        savedAt: null
      })
      expect(map.get(storageKey)).toBe(raw)
    }
    const raw = JSON.stringify({ version: 1, ...base, metadata: { preserve: true } })
    map.set(storageKey, raw)
    expect(loadCalcPresetFromStorage(namespace, base, fields, storage)).toEqual({
      ok: true,
      payload: base,
      savedAt: null
    })
    expect(map.get(storageKey)).toBe(raw)
  })
})

describe('完整工具上下文校验通过实际保存与恢复执行', () => {
  it('合法零、完整数字字符串及当前模式隐藏字段无损往返', () => {
    const { map, storage } = memoryStorage()
    for (const payload of [
      base,
      { ...base, values: { ...base.values, l: '0.00e-400', fc: '1e2' } }
    ]) {
      const result = saveCalcPresetToStorage(namespace, payload, fields, storage)
      expect(result.ok).toBe(true)
      const raw = map.get(storageKey)!
      expect(loadCalcPresetFromStorage(namespace, base, fields, storage)).toEqual({
        ok: true,
        payload,
        savedAt: JSON.parse(raw).savedAt
      })
      expect(map.get(storageKey)).toBe(raw)
    }
  })
  it.each([
    { values: { ...base.values, mode: 'oops' } },
    { values: { ...base.values, fc: '1e' } },
    { values: { ...base.values, l: '1e-400' } },
    { values: { ...base.values, l: Infinity } },
    { unitScales: { ...base.unitScales, l: 7 } },
    { unitScales: { ...base.unitScales, unknown: 1 } },
    { values: { ...base.values, l: { nested: 1 } } },
    { values: { ...base.values, l: '1e-323' } },
    { values: { ...base.values, fc: 1e308 } }
  ])('不适用候选拒绝保存，损坏倍率或数值拒绝恢复 %j', (patch) => {
    const { map, storage } = memoryStorage()
    const result = saveCalcPresetToStorage(namespace, base, fields, storage)
    expect(result.ok).toBe(true)
    const previous = map.get(storageKey)!
    const payload = { ...base, ...patch } as CalcPresetPayload
    expect(saveCalcPresetToStorage(namespace, payload, fields, storage)).toEqual({
      ok: false,
      reason: 'invalid'
    })
    expect(map.get(storageKey)).toBe(previous)
    const raw = JSON.stringify({ version: 1, ...payload })
    map.set(storageKey, raw)
    expect(loadCalcPresetFromStorage(namespace, base, fields, storage)).toEqual({
      ok: false,
      reason: 'invalid'
    })
    expect(map.get(storageKey)).toBe(raw)
  })
})

describe('统一命名空间与存储故障边界', () => {
  it('按路由名、路径、回退路径与默认名推导命名空间', () => {
    expect(resolveCalcPresetNamespace({ name: 'BuckCalc', path: '/tools/circuit-calc/buck' })).toBe(
      'BuckCalc'
    )
    expect(resolveCalcPresetNamespace({ path: '/tools/circuit-calc/buck' })).toBe(
      'tools-circuit-calc-buck'
    )
    expect(resolveCalcPresetNamespace({ path: '/' }, '/tools/circuit-calc/boost')).toBe(
      'tools-circuit-calc-boost'
    )
    expect(resolveCalcPresetNamespace(undefined)).toBe('calculator')
  })

  it('区分存储读写异常与合法局部合并恢复，不覆盖旧值', () => {
    const { map, storage } = memoryStorage()
    const raw = JSON.stringify({ version: 1, savedAt: 1, values: { fc: 7 }, unitScales: { fc: 1 } })
    map.set(storageKey, raw)
    const current = {
      values: { ...base.values, l: '0.10' },
      unitScales: { ...base.unitScales, l: 1 }
    }
    expect(loadCalcPresetFromStorage(namespace, current, fields, storage)).toEqual({
      ok: true,
      savedAt: 1,
      payload: {
        values: { ...current.values, fc: 7 },
        unitScales: { ...current.unitScales, fc: 1 }
      }
    })
    expect(map.get(storageKey)).toBe(raw)
    const readError = new Error('denied')
    const writeError = new Error('quota')
    const failingStorage = {
      getItem: () => {
        throw readError
      },
      setItem: () => {
        throw writeError
      }
    }
    expect(loadCalcPresetFromStorage(namespace, base, fields, failingStorage)).toEqual({
      ok: false,
      reason: 'storage',
      error: readError
    })
    expect(saveCalcPresetToStorage(namespace, base, fields, failingStorage)).toEqual({
      ok: false,
      reason: 'storage',
      error: writeError
    })
    expect(map.get(storageKey)).toBe(raw)
  })
})
