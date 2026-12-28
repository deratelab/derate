// @vitest-environment jsdom
/**
 * 全局设置 owner —— 存储 / 恢复 / revision。
 *
 * 使用真实 jsdom localStorage；用 literal 期望（不调用生产序列化器生成 expected）。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  DESKTOP_SETTINGS_STORAGE_KEY as KEY,
  parseStoredSettings,
  serializeSettings,
  useDesktopSettingsStoreWithOut
} from '@/features/settings/desktopSettings'
import { DEFAULT_MANUFACTURER_CONFIG } from '@/domain/part-number/manufacturer-policy'
import { AUTO_RECOMMENDATION_PREFERENCES_STORAGE_KEY as AUTO_KEY, defaultAutoRecommendationConfig } from '@/features/materials/part-number/auto-recommendation-preferences'

const store = useDesktopSettingsStoreWithOut()

/** 用受控 localStorage 替换 window.localStorage 并在测试后还原 */
function withStorage(storage: Storage): () => void {
  const original = window.localStorage
  Object.defineProperty(window, 'localStorage', { configurable: true, value: storage })
  return () => Object.defineProperty(window, 'localStorage', { configurable: true, value: original })
}

beforeEach(() => {
  window.localStorage.clear()
  store.resetForTests()
})

afterEach(() => {
  store.detachStorageSync()
  store.resetForTests()
  window.localStorage.clear()
})

describe('全局设置存储解析（parseStoredSettings）', () => {
  it('missing / 合法 v1 / 空数组合法', () => {
    expect(parseStoredSettings(null)).toEqual({ status: 'missing' })
    const valid = '{"schemaVersion":1,"manufacturers":{"resistor":["giantohm"],"mlcc":["cctc"],"inductor":["scientic"]}}'
    expect(parseStoredSettings(valid)).toEqual({
      status: 'valid',
      config: { resistor: ['giantohm'], mlcc: ['cctc'], inductor: ['scientic'] }
    })
    const empty = '{"schemaVersion":1,"manufacturers":{"resistor":[],"mlcc":[],"inductor":[]}}'
    expect(parseStoredSettings(empty)).toEqual({ status: 'valid', config: { resistor: [], mlcc: [], inductor: [] } })
  })

  it('坏值：JSON / 非对象 / 未支持 schema / 缺类别 / 非数组 / 未知或错类 ID', () => {
    expect(parseStoredSettings('{').status).toBe('invalid')
    expect(parseStoredSettings('[]').status).toBe('invalid')
    expect(parseStoredSettings('{"schemaVersion":2,"manufacturers":{}}').status).toBe('invalid')
    expect(parseStoredSettings('{"schemaVersion":1}').status).toBe('invalid')
    expect(parseStoredSettings('{"schemaVersion":1,"manufacturers":{"resistor":[],"mlcc":[]}}').status).toBe('invalid')
    expect(parseStoredSettings('{"schemaVersion":1,"manufacturers":{"resistor":"x","mlcc":[],"inductor":[]}}').status).toBe('invalid')
    expect(parseStoredSettings('{"schemaVersion":1,"manufacturers":{"resistor":["nope"],"mlcc":[],"inductor":[]}}').status).toBe('invalid')
    // 错类：Scientic 只允许 inductor
    expect(parseStoredSettings('{"schemaVersion":1,"manufacturers":{"resistor":["scientic"],"mlcc":[],"inductor":[]}}').status).toBe('invalid')
  })

  it('重复 ID 静默去重且按稳定顺序', () => {
    const parsed = parseStoredSettings(
      '{"schemaVersion":1,"manufacturers":{"resistor":["yageo","giantohm","yageo"],"mlcc":[],"inductor":[]}}'
    )
    expect(parsed).toEqual({ status: 'valid', config: { resistor: ['giantohm', 'yageo'], mlcc: [], inductor: [] } })
  })
})

describe('全局设置初始化与恢复', () => {
  it('key 不存在 → 默认三厂并尝试持久化（真实成功）', () => {
    store.initialize()
    expect(store.config).toEqual(DEFAULT_MANUFACTURER_CONFIG)
    expect(store.storageStatus).toBe('persisted')
    expect(window.localStorage.getItem(KEY)).toBe(serializeSettings(DEFAULT_MANUFACTURER_CONFIG))
  })

  it('合法 v1 → 按存值恢复', () => {
    window.localStorage.setItem(KEY, '{"schemaVersion":1,"manufacturers":{"resistor":["yageo"],"mlcc":["samsung"],"inductor":[]}}')
    store.initialize()
    expect(store.config).toEqual({ resistor: ['yageo'], mlcc: ['samsung'], inductor: [] })
    expect(store.storageStatus).toBe('persisted')
  })

  it('坏值 → 默认三厂 + 保留坏原文 + 恢复诊断（不覆盖）', () => {
    const bad = '{"schemaVersion":9,"manufacturers":{}}'
    window.localStorage.setItem(KEY, bad)
    store.initialize()
    expect(store.config).toEqual(DEFAULT_MANUFACTURER_CONFIG)
    expect(store.storageStatus).toBe('recovered-invalid')
    expect(store.diagnostic).toContain('无法识别')
    expect(window.localStorage.getItem(KEY)).toBe(bad)
  })

  it('storage getter 不可用 → 默认有效配置 + 标识不可读（不悄悄开全部厂家）', () => {
    const restore = withStorage(
      {
        getItem() {
          throw new Error('denied')
        },
        setItem() {},
        removeItem() {},
        clear() {},
        key() {
          return null
        },
        length: 0
      } as unknown as Storage
    )
    try {
      store.initialize()
      expect(store.config).toEqual(DEFAULT_MANUFACTURER_CONFIG)
      expect(store.storageStatus).toBe('read-unavailable')
      expect(store.isSessionOnly).toBe(true)
    } finally {
      restore()
    }
  })
})

describe('全局设置应用与 revision', () => {
  it('语义变化只递增一次；相同配置/取消不递增', () => {
    store.initialize()
    expect(store.revision).toBe(0)
    expect(store.applyConfig({ resistor: ['giantohm', 'yageo'], mlcc: ['cctc'], inductor: ['scientic'] })).toEqual({
      changed: true,
      persisted: true
    })
    expect(store.revision).toBe(1)
    // 相同配置（乱序）→ 不递增
    expect(store.applyConfig({ resistor: ['yageo', 'giantohm'], mlcc: ['cctc'], inductor: ['scientic'] }).changed).toBe(false)
    expect(store.revision).toBe(1)
    // 关闭全部 → 合法，+1
    expect(store.applyConfig({ resistor: [], mlcc: [], inductor: [] }).changed).toBe(true)
    expect(store.revision).toBe(2)
  })

  it('写失败 → 内存生效 + 一次 revision + session-only + 旧持久值不变 + 可重试', () => {
    store.initialize()
    const persistedBefore = window.localStorage.getItem(KEY)
    const restore = withStorage(
      {
        getItem: (k: string) => window.localStorage.getItem(k),
        setItem() {
          throw new Error('quota')
        },
        removeItem() {},
        clear() {},
        key() {
          return null
        },
        length: 0
      } as unknown as Storage
    )
    try {
      const result = store.applyConfig({ resistor: ['yageo'], mlcc: ['cctc'], inductor: ['scientic'] })
      expect(result.changed).toBe(true)
      expect(result.persisted).toBe(false)
      expect(store.config.resistor).toEqual(['yageo'])
      expect(store.revision).toBe(1)
      expect(store.storageStatus).toBe('session-only')
      expect(store.isSessionOnly).toBe(true)
    } finally {
      restore()
    }
    // 旧持久值未被伪称更新
    expect(window.localStorage.getItem(KEY)).toBe(persistedBefore)
    // 显式重试成功后状态更新、revision 不变
    const revision = store.revision
    expect(store.retryPersist()).toBe(true)
    expect(store.storageStatus).toBe('persisted')
    expect(store.revision).toBe(revision)
    expect(window.localStorage.getItem(KEY)).toBe(serializeSettings(store.config))
  })

  it('不触及其他命名空间 key（theme / 折叠 / cache）', () => {
    window.localStorage.setItem('theme', 'dark')
    window.localStorage.setItem('selection-result-collapsed', 'true')
    store.initialize()
    store.applyConfig({ resistor: [], mlcc: ['cctc'], inductor: ['scientic'] })
    expect(window.localStorage.getItem('theme')).toBe('dark')
    expect(window.localStorage.getItem('selection-result-collapsed')).toBe('true')
  })
})

describe('全局设置同 origin 其他窗口 storage 事件', () => {
  it('合法新值原子应用；删除视作默认恢复；坏值保留最近有效 + 诊断、不回写', () => {
    store.initialize()
    const before = window.localStorage.getItem(KEY)

    window.dispatchEvent(
      new StorageEvent('storage', {
        key: KEY,
        newValue: '{"schemaVersion":1,"manufacturers":{"resistor":["samsung"],"mlcc":[],"inductor":[]}}'
      })
    )
    expect(store.config).toEqual({ resistor: ['samsung'], mlcc: [], inductor: [] })

    window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: '{"schemaVersion":9}' }))
    expect(store.config).toEqual({ resistor: ['samsung'], mlcc: [], inductor: [] })
    expect(store.storageStatus).toBe('recovered-invalid')
    // 不回写循环：存储中真值未变
    expect(window.localStorage.getItem(KEY)).toBe(before)

    window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: null }))
    expect(store.config).toEqual(DEFAULT_MANUFACTURER_CONFIG)
  })

  it('仅本 key 生效（其他 key 事件不改变配置）', () => {
    store.initialize()
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'theme',
        newValue: '{"schemaVersion":1,"manufacturers":{"resistor":[],"mlcc":[],"inductor":[]}}'
      })
    )
    expect(store.config).toEqual(DEFAULT_MANUFACTURER_CONFIG)
  })
})

describe('B 自动推荐偏好存储与窗口同步', () => {
  it('只读取当前 v3 键；旧 v1/v2 值不影响默认推荐配置', () => {
    const oldV1 = '{"schemaVersion":1,"config":{"resistor":{"mode":"selected","keys":["old"]},"mlcc":{"mode":"selected","keys":[]},"inductor":{"mode":"all","keys":[]}}}'
    const oldV2 = JSON.stringify({ schemaVersion: 2, config: {
      resistor: {}, mlcc: { old: { mode: 'selected', seriesKeys: ['series'], dielectricKeys: ['X5R'] } }, inductor: {}
    } })
    window.localStorage.setItem('tool-auto-recommendation-preferences:v1', oldV1)
    window.localStorage.setItem('tool-auto-recommendation-preferences:v2', oldV2)
    store.initialize()
    expect(store.recommendationConfig).toEqual(defaultAutoRecommendationConfig())
    expect(window.localStorage.getItem('tool-auto-recommendation-preferences:v1')).toBe(oldV1)
    expect(window.localStorage.getItem('tool-auto-recommendation-preferences:v2')).toBe(oldV2)
    expect(JSON.parse(window.localStorage.getItem(AUTO_KEY) as string)).toEqual({
      schemaVersion: 3, config: { resistor: {}, mlcc: {}, inductor: {} }
    })
  })

  it('坏值保留原文并回到默认；没有自动覆盖坏值', () => {
    const bad = '{"schemaVersion":9,"config":{}}'
    window.localStorage.setItem(AUTO_KEY, bad)
    store.initialize()
    expect(store.recommendationConfig).toEqual(defaultAutoRecommendationConfig())
    expect(store.recommendationStorageStatus).toBe('recovered-invalid')
    expect(window.localStorage.getItem(AUTO_KEY)).toBe(bad)
  })

  it('等价保存不覆盖 recovered-invalid 原始偏好或递增 revision', () => {
    const bad = '{bad recommendation'
    localStorage.setItem(AUTO_KEY, bad)
    store.initialize()
    expect(store.applyRecommendationConfig(defaultAutoRecommendationConfig())).toEqual({ changed: false, persisted: false })
    expect(localStorage.getItem(AUTO_KEY)).toBe(bad)
    const config = defaultAutoRecommendationConfig()
    config.mlcc['["mlcc","rules","cctc"]'] = { mode: 'all', seriesKeys: [], seriesDielectricKeys: { residue: [] } }
    expect(store.applyRecommendationConfig(config)).toEqual({ changed: false, persisted: false })
    expect(store.recommendationRevision).toBe(0)
    expect(store.recommendationStorageStatus).toBe('recovered-invalid')
    expect(store.recommendationRecoverySource).toBe('defaults')
    expect(localStorage.getItem(AUTO_KEY)).toBe(bad)
  })

  it('保存、外部同步共用等价规整，字段和厂商乱序不递增也不回写', () => {
    store.initialize()
    const config = defaultAutoRecommendationConfig()
    const one = '["mlcc","rules","cctc"]'
    const two = '["mlcc","catalog","cctc"]'
    config.mlcc[one] = { mode: 'selected', seriesKeys: ['b', 'a'], seriesDielectricKeys: { a: ['X7R', 'C0G'], b: [] } }
    config.mlcc[two] = { mode: 'selected', seriesKeys: ['c'], seriesDielectricKeys: { c: ['X5R'] } }
    expect(store.applyRecommendationConfig(config)).toEqual({ changed: true, persisted: true })
    expect(store.recommendationRevision).toBe(1)
    const raw = localStorage.getItem(AUTO_KEY)
    const reordered = defaultAutoRecommendationConfig()
    reordered.mlcc[two] = config.mlcc[two]
    reordered.mlcc[one] = { mode: 'selected', seriesKeys: ['a','b','a'], seriesDielectricKeys: { a: ['C0G','X7R'] } }
    reordered.mlcc['["mlcc","bundled","cctc"]'] = { mode: 'all', seriesKeys: [], seriesDielectricKeys: {} }
    expect(store.applyRecommendationConfig(reordered)).toEqual({ changed: false, persisted: true })
    expect(store.recommendationRevision).toBe(1)
    expect(localStorage.getItem(AUTO_KEY)).toBe(raw)
    window.dispatchEvent(new StorageEvent('storage', { key: AUTO_KEY, newValue: JSON.stringify({schemaVersion:3, config:reordered}) }))
    expect(store.recommendationRevision).toBe(1)
    expect(localStorage.getItem(AUTO_KEY)).toBe(raw)
  })

  it('偏好快照冻结系列映射及映射中的介质数组', () => {
    const config = defaultAutoRecommendationConfig()
    config.mlcc.catalog = { mode: 'selected', seriesKeys: ['series'], seriesDielectricKeys: { series: ['X7R'] } }
    store.applyRecommendationConfig(config)
    const snapshot = store.recommendationSnapshot
    const manufacturer = snapshot.config.mlcc.catalog
    expect(Object.isFrozen(snapshot)).toBe(true)
    expect(Object.isFrozen(manufacturer)).toBe(true)
    expect(Object.isFrozen(manufacturer.seriesKeys)).toBe(true)
    expect(Object.isFrozen(manufacturer.seriesDielectricKeys)).toBe(true)
    expect(Object.isFrozen(manufacturer.seriesDielectricKeys.series)).toBe(true)
  })

  it('写入失败仍在本次会话生效，修复存储后可显式重试', () => {
    store.initialize()
    const originalStorage = window.localStorage
    const restore = withStorage({
      getItem: (key: string) => originalStorage.getItem(key),
      setItem() { throw new Error('quota') }, removeItem() {}, clear() {}, key() { return null }, length: 0
    } as unknown as Storage)
    try {
      const config = defaultAutoRecommendationConfig()
      config.resistor['bundled-resistor'] = { mode: 'selected', seriesKeys: [], seriesDielectricKeys: {} }
      const result = store.applyRecommendationConfig(config)
      expect(result.changed).toBe(true)
      expect(result.persisted).toBe(false)
      expect(store.recommendationConfig.resistor['bundled-resistor'].mode).toBe('selected')
      expect(store.recommendationStorageStatus).toBe('session-only')
    } finally { restore() }
    expect(store.persistRecommendationConfig()).toBe(true)
    expect(store.recommendationStorageStatus).toBe('persisted')
  })

  it('跨窗口合法更新递增偏好 revision；坏值保留当前值；删除恢复默认', () => {
    store.initialize()
    const selected = defaultAutoRecommendationConfig()
    selected.mlcc['catalog-identity'] = { mode: 'selected', seriesKeys: [], seriesDielectricKeys: {} }
    window.dispatchEvent(new StorageEvent('storage', { key: AUTO_KEY, newValue: JSON.stringify({ schemaVersion: 3, config: selected }) }))
    expect(store.recommendationConfig.mlcc['catalog-identity'].mode).toBe('selected')
    expect(store.recommendationRevision).toBe(1)
    window.dispatchEvent(new StorageEvent('storage', { key: AUTO_KEY, newValue: '{' }))
    expect(store.recommendationConfig.mlcc['catalog-identity'].mode).toBe('selected')
    expect(store.recommendationStorageStatus).toBe('recovered-invalid')
    window.dispatchEvent(new StorageEvent('storage', { key: AUTO_KEY, newValue: null }))
    expect(store.recommendationConfig).toEqual(defaultAutoRecommendationConfig())
    expect(store.recommendationRevision).toBe(2)
  })
})

describe('independent material display settings',()=>{
 it('restores only display preferences without business results or a workspace reader',()=>{
  store.initialize()
  expect(store.applySelectionColumns(['partNumber','source','manufacturer'])).toBe(true)
  const stored=JSON.parse(window.localStorage.getItem('tool-material-display-settings:v1')!)
  expect(stored).toEqual({schemaVersion:1,preferred:[],columns:['partNumber','source','manufacturer']})
  expect(stored.rows).toBeUndefined()
  store.resetForTests();store.initialize()
  expect(store.selectionColumns).toEqual(['partNumber','source','manufacturer'])
 })
 it('keeps a failed display write in memory and reports session-only',()=>{
  store.initialize()
  const original=window.localStorage
  const restore=withStorage({getItem:(key:string)=>original.getItem(key),setItem(){throw new Error('quota')},removeItem(){},clear(){},key(){return null},length:0} as Storage)
  try {
   expect(store.applySelectionColumns(['partNumber','source'])).toBe(false)
   expect(store.selectionColumns).toEqual(['partNumber','source'])
   expect(store.displayStorageStatus).toBe('session-only')
  } finally {restore()}
 })
})


describe('independent settings storage contracts', () => {
  const displayKey = 'tool-material-display-settings:v1'
  it('preserves all three invalid originals until an explicit persist, without revision changes', () => {
    const original = { [KEY]: '{bad manufacturer', [AUTO_KEY]: '{bad recommendation', [displayKey]: '{bad display' }
    for (const [key, value] of Object.entries(original)) localStorage.setItem(key, value)
    store.initialize()
    expect([store.storageStatus, store.recommendationStorageStatus, store.displayStorageStatus]).toEqual(['recovered-invalid', 'recovered-invalid', 'recovered-invalid'])
    expect(store.recommendationRecoverySource).toBe('defaults')
    for (const [key, value] of Object.entries(original)) expect(localStorage.getItem(key)).toBe(value)
    const revisions = [store.revision, store.recommendationRevision]
    expect(store.retryPersist()).toBe(true)
    expect(store.persistRecommendationConfig()).toBe(true)
    expect(store.persistDisplaySettings()).toBe(true)
    expect([store.revision, store.recommendationRevision]).toEqual(revisions)
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ schemaVersion: 1, manufacturers: { resistor: ['giantohm'], mlcc: ['cctc'], inductor: ['scientic'] } })
    expect(JSON.parse(localStorage.getItem(AUTO_KEY)!)).toEqual({ schemaVersion: 3, config: { resistor: {}, mlcc: {}, inductor: {} } })
    expect(JSON.parse(localStorage.getItem(displayKey)!)).toEqual({ schemaVersion: 1, preferred: [], columns: store.selectionColumns })
    expect(store.recommendationRecoverySource).toBeNull()
  })
  it('reports all three unreadable settings and retries the effective values after storage returns', () => {
    const restore = withStorage({ getItem() { throw new Error('denied') }, setItem() { throw new Error('denied') } } as unknown as Storage)
    try {
      store.initialize()
      expect([store.storageStatus, store.recommendationStorageStatus, store.displayStorageStatus]).toEqual(['read-unavailable', 'read-unavailable', 'read-unavailable'])
      expect(store.retryPersist()).toBe(false)
      expect(store.persistRecommendationConfig()).toBe(false)
      expect(store.persistDisplaySettings()).toBe(false)
      expect([store.storageStatus, store.recommendationStorageStatus, store.displayStorageStatus]).toEqual(['session-only', 'session-only', 'session-only'])
    } finally { restore() }
    store.retryPersist(); store.persistRecommendationConfig(); store.persistDisplaySettings()
    expect([store.storageStatus, store.recommendationStorageStatus, store.displayStorageStatus]).toEqual(['persisted', 'persisted', 'persisted'])
    expect([store.revision, store.recommendationRevision]).toEqual([0, 0])
  })
  it('restores display preferred fields unchanged while editing columns and keeps the persisted schema exact', () => {
    const value = '{"schemaVersion":1,"preferred":["yageo","giantohm"],"columns":["rowNumber","partNumber","raw","actions"]}'
    localStorage.setItem(displayKey, value)
    store.initialize()
    expect(store.preferredManufacturers).toEqual(['yageo', 'giantohm'])
    expect(store.displayStorageStatus).toBe('persisted')
    store.applySelectionColumns(['rowNumber', 'partNumber', 'source', 'actions'])
    expect(JSON.parse(localStorage.getItem(displayKey)!)).toEqual({ schemaVersion: 1, preferred: ['yageo', 'giantohm'], columns: ['rowNumber', 'partNumber', 'source', 'actions'] })
  })
})
