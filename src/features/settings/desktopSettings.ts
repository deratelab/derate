/**
 * 全局设置 Pinia owner。
 *
 * 唯一持有有效厂家配置、运行时 revision、存储状态与恢复动作：其余消费者只读取它捕获的
 * 不可变 `ManufacturerPolicySnapshot`。生命周期为全应用 main-window owner，不随设置页 /
 * 物料页挂载重置，也不持有 Catalog / results / Selection 副本。
 *
 * 存储 key 冻结为 `tool-desktop-settings:v1`，localStorage JSON：
 * `{ schemaVersion: 1, manufacturers: { resistor: [...], mlcc: [...], inductor: [...] } }`。
 * - 数组是该类别已启用 ID；空数组合法；去重并按稳定 ID 顺序序列化，不保存 raw 公司名或候选；
 * - 运行时 revision 不持久化，每次有效配置语义变化只递增一次，相同配置 / 取消不递增。
 *
 * 恢复行为（冻结 §5 表）：missing → 默认三厂并尝试持久化；合法 v1 → 按存值恢复；
 * 坏值 / 未支持 schema / 未知或错类 ID / 缺类别 / 非数组 → 不猜测、不覆盖坏原文，用默认三厂
 * 并显示恢复诊断；storage getter 不可用 → 默认有效配置 + 标识不可读；写失败 → 内存生效 +
 * session-only + 可显式重试，旧持久值不伪称已更新。
 */
import { defineStore } from 'pinia'
import {
  defaultColumnSelection,
  SELECTION_COLUMN_DEFS,
  type SelectionColumnKey
} from '@/features/materials/part-number/selection-columns'
import {
  MANUFACTURER_IDS,
  canonicalizeConfig,
  configsEqual,
  createManufacturerPolicySnapshot,
  defaultManufacturerConfig,
  type ManufacturerConfig,
  type ManufacturerId,
  type ManufacturerPolicySnapshot
} from '@/domain/part-number'
import { store } from '@/app/pinia'
import {
  AUTO_RECOMMENDATION_PREFERENCES_STORAGE_KEY,
  canonicalizeAutoRecommendationConfig,
  equivalentAutoRecommendationConfig,
  defaultAutoRecommendationConfig,
  type AutoRecommendationConfig,
  type AutoRecommendationSnapshot
} from '@/features/materials/part-number/auto-recommendation-preferences'

import {
  DESKTOP_SETTINGS_STORAGE_KEY,
  parseStoredSettings,
  serializeSettings,
  type SettingsStorageStatus
} from '@/features/materials/part-number/settings-format'
export {
  DESKTOP_SETTINGS_STORAGE_KEY,
  parseStoredSettings,
  serializeSettings
} from '@/features/materials/part-number/settings-format'
export type { SettingsStorageStatus } from '@/features/materials/part-number/settings-format'

export interface DesktopSettingsState {
  config: ManufacturerConfig
  preferredManufacturers: ManufacturerId[]
  selectionColumns: SelectionColumnKey[]
  displayStorageStatus: SettingsStorageStatus
  /** 最近可信有效配置（读失败 / 坏值时的回退来源） */
  lastTrustedConfig: ManufacturerConfig
  revision: number
  storageStatus: SettingsStorageStatus
  diagnostic: string | null
  initialized: boolean
  recommendationConfig: AutoRecommendationConfig
  recommendationRevision: number
  recommendationStorageStatus: SettingsStorageStatus
  recommendationRecoverySource: 'defaults' | 'retained' | null
}

/**
 * storage 监听句柄（模块级：单例 store 匹配全应用唯一 main-window owner）。
 * 随 attach/detach 成对维护，保证最多一个监听、不重复绑定。
 */
let storageHandler: ((event: StorageEvent) => void) | null = null

/** 安全读取（getter 不可用 / getItem 抛错 → null 且报告不可读） */
function safeGetItem(
  key: string
): { ok: true; value: string | null } | { ok: false; error: string } {
  try {
    if (typeof localStorage === 'undefined') return { ok: false, error: 'localStorage 不可用' }
    return { ok: true, value: localStorage.getItem(key) }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** 安全写入（返回成功与否，不重试、不吞掉诊断） */
function safeSetItem(key: string, value: string): { ok: true } | { ok: false; error: string } {
  try {
    if (typeof localStorage === 'undefined') return { ok: false, error: 'localStorage 不可用' }
    localStorage.setItem(key, value)
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export const useDesktopSettingsStore = defineStore('desktop-settings', {
  state: (): DesktopSettingsState => ({
    config: defaultManufacturerConfig(),
    preferredManufacturers: [],
    selectionColumns: defaultColumnSelection(),
    displayStorageStatus: 'uninitialized',
    lastTrustedConfig: defaultManufacturerConfig(),
    revision: 0,
    storageStatus: 'uninitialized',
    diagnostic: null,
    initialized: false,
    recommendationConfig: defaultAutoRecommendationConfig(),
    recommendationRevision: 0,
    recommendationStorageStatus: 'uninitialized',
    recommendationRecoverySource: null
  }),
  getters: {
    /** 不可变策略快照（产品入口据此捕获一次） */
    snapshot(state): ManufacturerPolicySnapshot {
      return createManufacturerPolicySnapshot(state.config, state.revision)
    },
    recommendationSnapshot(state): AutoRecommendationSnapshot {
      const config = Object.fromEntries(
        Object.entries(state.recommendationConfig).map(([category, manufacturers]) => [
          category,
          Object.freeze(
            Object.fromEntries(
              Object.entries(manufacturers).map(([key, value]) => [
                key,
                Object.freeze({
                  mode: value.mode,
                  seriesKeys: Object.freeze([...value.seriesKeys]),
                  seriesDielectricKeys: Object.freeze(
                    Object.fromEntries(
                      Object.entries(value.seriesDielectricKeys).map(([seriesKey, keys]) => [
                        seriesKey,
                        Object.freeze([...keys])
                      ])
                    )
                  )
                })
              ])
            )
          )
        ])
      ) as AutoRecommendationSnapshot['config']
      return Object.freeze({
        revision: state.recommendationRevision,
        config: Object.freeze(config)
      })
    },
    /** 是否仅本次会话有效（写失败或读不可用） */
    isSessionOnly(state): boolean {
      return state.storageStatus === 'session-only' || state.storageStatus === 'read-unavailable'
    }
  },
  actions: {
    initializeDisplaySettings(): void {
      const read = safeGetItem('tool-material-display-settings:v1')
      if (!read.ok) {
        this.displayStorageStatus = 'read-unavailable'
        return
      }
      if (read.value === null) {
        this.persistDisplaySettings()
        return
      }
      try {
        const value = JSON.parse(read.value)
        if (
          value.schemaVersion !== 1 ||
          !Array.isArray(value.preferred) ||
          !Array.isArray(value.columns) ||
          !value.columns.length ||
          value.preferred.some((id: ManufacturerId) => !MANUFACTURER_IDS.includes(id)) ||
          value.columns.some(
            (key: string) => !SELECTION_COLUMN_DEFS.some((column) => column.key === key)
          )
        )
          throw new Error('display-settings-invalid')
        this.preferredManufacturers = [...new Set(value.preferred)] as ManufacturerId[]
        this.selectionColumns = [...new Set(value.columns)] as SelectionColumnKey[]
        this.displayStorageStatus = 'persisted'
      } catch {
        this.displayStorageStatus = 'recovered-invalid'
      }
    },
    persistDisplaySettings(): boolean {
      const result = safeSetItem(
        'tool-material-display-settings:v1',
        JSON.stringify({
          schemaVersion: 1,
          preferred: this.preferredManufacturers,
          columns: this.selectionColumns
        })
      )
      this.displayStorageStatus = result.ok ? 'persisted' : 'session-only'
      return result.ok
    },
    applySelectionColumns(columns: readonly SelectionColumnKey[]): boolean {
      if (
        !columns.length ||
        columns.some((key) => !SELECTION_COLUMN_DEFS.some((column) => column.key === key))
      )
        throw new Error('display-columns-invalid')
      this.selectionColumns = [...new Set(columns)]
      return this.persistDisplaySettings()
    },

    /** 采用新配置到内存 + 一次 revision；相同配置不递增、不重写 */
    privateApply(config: ManufacturerConfig): boolean {
      const canonical = canonicalizeConfig(config)
      if (configsEqual(this.config, canonical)) return false
      this.config = canonical
      this.lastTrustedConfig = canonical
      this.revision += 1
      return true
    },

    /** 尝试把当前有效配置完整写入存储；不改变 revision */
    privatePersist(): boolean {
      const result = safeSetItem(DESKTOP_SETTINGS_STORAGE_KEY, serializeSettings(this.config))
      if (result.ok) {
        this.storageStatus = 'persisted'
        this.diagnostic = null
        return true
      }
      this.storageStatus = 'session-only'
      this.diagnostic = `保存失败：${result.error}（仅本次会话有效，可重试）`
      return false
    },

    /** 在 Pinia 安装后、首次候选执行前同步初始化一次（幂等） */
    initialize(): void {
      if (this.initialized) return
      this.initialized = true
      this.initializeDisplaySettings()
      this.privateInitializeRecommendationPreferences()
      const read = safeGetItem(DESKTOP_SETTINGS_STORAGE_KEY)
      if (!read.ok) {
        // getter / getItem 不可用：默认有效配置，标识不可读；不用 catch 悄悄开全部厂家
        this.config = defaultManufacturerConfig()
        this.lastTrustedConfig = defaultManufacturerConfig()
        this.storageStatus = 'read-unavailable'
        this.diagnostic = `无法读取设置：${read.error}`
        this.attachStorageSync()
        return
      }
      const parsed = parseStoredSettings(read.value)
      if (parsed.status === 'valid') {
        this.config = parsed.config
        this.lastTrustedConfig = parsed.config
        this.storageStatus = 'persisted'
        this.diagnostic = null
      } else if (parsed.status === 'missing') {
        // 首次启动：默认三厂并尝试持久化默认值；失败明确 session-only 但不阻断 parser/应用
        this.config = defaultManufacturerConfig()
        this.lastTrustedConfig = defaultManufacturerConfig()
        this.privatePersist()
      } else {
        // 坏值：用默认可信配置，保留坏原文，不自动覆盖
        this.config = defaultManufacturerConfig()
        this.lastTrustedConfig = defaultManufacturerConfig()
        this.storageStatus = 'recovered-invalid'
        this.diagnostic = `存储配置无法识别：${parsed.reason}（已使用默认厂家，未覆盖原值）`
      }
      this.attachStorageSync()
    },

    privateInitializeRecommendationPreferences(): void {
      this.recommendationRecoverySource = 'defaults'
      const preferenceRead = safeGetItem(AUTO_RECOMMENDATION_PREFERENCES_STORAGE_KEY)
      if (!preferenceRead.ok) this.recommendationStorageStatus = 'read-unavailable'
      else if (preferenceRead.value === null) {
        this.recommendationConfig = defaultAutoRecommendationConfig()
        this.persistRecommendationConfig()
      } else {
        try {
          const stored = JSON.parse(preferenceRead.value) as Record<string, unknown>
          const config =
            stored.schemaVersion === 3 ? canonicalizeAutoRecommendationConfig(stored.config) : null
          if (config) {
            this.recommendationConfig = config
            this.recommendationStorageStatus = 'persisted'
            this.recommendationRecoverySource = null
          } else this.recommendationStorageStatus = 'recovered-invalid'
        } catch {
          this.recommendationStorageStatus = 'recovered-invalid'
        }
      }
    },

    applyRecommendationConfig(input: unknown): { changed: boolean; persisted: boolean } {
      const canonical = canonicalizeAutoRecommendationConfig(input)
      if (!canonical) return { changed: false, persisted: false }
      const changed = !equivalentAutoRecommendationConfig(canonical, this.recommendationConfig)
      if (!changed) {
        return { changed: false, persisted: this.recommendationStorageStatus === 'persisted' }
      }
      this.recommendationConfig = canonical
      this.recommendationRevision += 1
      return { changed: true, persisted: this.persistRecommendationConfig() }
    },

    persistRecommendationConfig(): boolean {
      const result = safeSetItem(
        AUTO_RECOMMENDATION_PREFERENCES_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: 3,
          config: {
            resistor: this.recommendationConfig.resistor,
            mlcc: this.recommendationConfig.mlcc,
            inductor: this.recommendationConfig.inductor
          }
        })
      )
      this.recommendationStorageStatus = result.ok ? 'persisted' : 'session-only'
      this.recommendationRecoverySource = null
      return result.ok
    },

    /** 用户显式「保存并应用」：原子替换整份配置，成功即时持久化，失败 session-only + 可重试 */
    applyConfig(input: ManufacturerConfig): { changed: boolean; persisted: boolean } {
      const changed = this.privateApply(input)
      if (!changed) {
        // 相同配置 / 取消：不递增 revision、不重写；若此前仅会话有效，重试保存同一配置
        const persisted = this.privatePersist()
        return { changed: false, persisted }
      }
      const persisted = this.privatePersist()
      return { changed: true, persisted }
    },

    /** 恢复默认（须保存并应用才生效） */
    resetToDefault(): { changed: boolean; persisted: boolean } {
      return this.applyConfig(defaultManufacturerConfig())
    },

    /** 显式重试写入当前有效内存配置（只更新存储状态，不重复 revision / 匹配） */
    retryPersist(): boolean {
      return this.privatePersist()
    },

    /** 显式重新加载存储值：成功采用存值并失效旧结果（不自动把老存值覆盖新 session draft 之外） */
    reloadFromStorage(): { changed: boolean } {
      const read = safeGetItem(DESKTOP_SETTINGS_STORAGE_KEY)
      if (!read.ok) {
        this.storageStatus = 'read-unavailable'
        this.diagnostic = `无法读取设置：${read.error}`
        return { changed: false }
      }
      const parsed = parseStoredSettings(read.value)
      if (parsed.status === 'valid') {
        const changed = this.privateApply(parsed.config)
        this.storageStatus = 'persisted'
        this.diagnostic = null
        return { changed }
      }
      // missing / 坏值：保留当前最近可信有效配置，不覆盖、不回写
      this.storageStatus = parsed.status === 'missing' ? this.storageStatus : 'recovered-invalid'
      this.diagnostic =
        parsed.status === 'invalid'
          ? `存储配置无法识别：${parsed.reason}（保留当前有效配置）`
          : this.diagnostic
      return { changed: false }
    },

    /** 同 origin 其他窗口 storage 事件：一个 store 级监听、仅本 key，合法值原子应用 */
    privateOnStorageEvent(event: StorageEvent): void {
      if (event.key === AUTO_RECOMMENDATION_PREFERENCES_STORAGE_KEY) {
        this.recommendationRecoverySource = 'retained'
        if (event.newValue === null) {
          const defaults = defaultAutoRecommendationConfig()
          const changed = !equivalentAutoRecommendationConfig(defaults, this.recommendationConfig)
          if (changed) {
            this.recommendationConfig = defaults
            this.recommendationRevision += 1
          }
          this.recommendationStorageStatus = 'persisted'
          this.recommendationRecoverySource = null
          return
        }
        try {
          const stored = JSON.parse(event.newValue) as Record<string, unknown>
          const config =
            stored.schemaVersion === 3 ? canonicalizeAutoRecommendationConfig(stored.config) : null
          if (!config) {
            this.recommendationStorageStatus = 'recovered-invalid'
            return
          }
          const changed = !equivalentAutoRecommendationConfig(config, this.recommendationConfig)
          if (changed) {
            this.recommendationConfig = config
            this.recommendationRevision += 1
          }
          this.recommendationStorageStatus = 'persisted'
          this.recommendationRecoverySource = null
        } catch {
          this.recommendationStorageStatus = 'recovered-invalid'
        }
        return
      }
      if (event.key !== DESKTOP_SETTINGS_STORAGE_KEY) return
      if (event.newValue === null) {
        // 删除视作默认恢复并通知；不向其他窗口回写
        this.privateApply(defaultManufacturerConfig())
        this.storageStatus = 'persisted'
        return
      }
      const parsed = parseStoredSettings(event.newValue)
      if (parsed.status === 'valid') {
        this.privateApply(parsed.config)
        this.storageStatus = 'persisted'
        this.diagnostic = null
        return
      }
      // 坏值：保留最近有效配置及诊断，不回写循环
      this.storageStatus = 'recovered-invalid'
      this.diagnostic =
        parsed.status === 'invalid'
          ? `外部写入的配置无法识别：${parsed.reason}（保留当前有效配置）`
          : this.diagnostic
    },

    /** 挂载一次 storage 监听（随 app 级 owner 释放，不每个面板绑定） */
    attachStorageSync(): void {
      if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
      if (storageHandler) return
      storageHandler = (event: StorageEvent) => this.privateOnStorageEvent(event)
      window.addEventListener('storage', storageHandler)
    },

    detachStorageSync(): void {
      if (typeof window !== 'undefined' && storageHandler) {
        window.removeEventListener('storage', storageHandler)
      }
      storageHandler = null
    },

    /** 测试专用：彻底回到未初始化状态（生产不调用） */
    resetForTests(): void {
      this.detachStorageSync()
      this.config = defaultManufacturerConfig()
      this.lastTrustedConfig = defaultManufacturerConfig()
      this.revision = 0
      this.storageStatus = 'uninitialized'
      this.diagnostic = null
      this.initialized = false
      this.preferredManufacturers = []
      this.selectionColumns = defaultColumnSelection()
      this.displayStorageStatus = 'uninitialized'
      this.recommendationConfig = defaultAutoRecommendationConfig()
      this.recommendationRevision = 0
      this.recommendationStorageStatus = 'uninitialized'
      this.recommendationRecoverySource = null
    }
  }
})

/** 在组件外使用 store（沿用现有 Pinia 单例访问方式，避免依赖应用级 active Pinia） */
export const useDesktopSettingsStoreWithOut = () => useDesktopSettingsStore(store)
