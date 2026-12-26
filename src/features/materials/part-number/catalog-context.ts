/**
 * CatalogContext：一次运行内唯一、显式、只读的 Catalog 视图。
 *
 * 边界：
 * - 只读条目视图与精确身份查询；不读缓存、不远程取数、不判定厂家启用或推荐；
 * - 保持条目对象、重复项与顺序（不 deep-freeze／不改写 `partDatabase`）；
 * - 线性查询，不建设索引框架；
 * - 身份口径（first / all / unique）仍由调用方决定：本上下文只返回**全部命中**。
 *
 * 由生产装配边界构造并贯穿身份／检索／生成／BOM 校验；低层不再自行回退全局库。
 */
import type { PartCategory, PartDatabaseEntry } from '@/domain/part-number/types'
import type { ManufacturerPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import { trimCatalogMpn, type LocalCatalogDetail } from '@/features/catalog-records/local-catalog'

/** 精确身份（类别 + 料号 + 厂家；历史 PN 大小写不敏感，可信条目按 pnKey 精确匹配；身份值原样返回） */
export interface CatalogIdentity {
  category: PartCategory
  partNumber: string
  manufacturer: string
}

/** 只读、有序的 Catalog 视图 */
export interface CatalogContext {
  /** 有序条目（与装配输入同一对象引用与顺序；含重复项） */
  readonly entries: readonly PartDatabaseEntry[]
  /** 精确料号命中（历史 PN 大小写不敏感，可信 pnKey 精确；按库内顺序返回全部命中） */
  byPartNumber(partNumber: string): PartDatabaseEntry[]
  /** 精确身份命中（类别/厂家精确；历史 PN 大小写不敏感，可信 pnKey 精确；返回全部命中） */
  byIdentity(identity: CatalogIdentity): PartDatabaseEntry[]
}

/** 检索上下文：Catalog + 本次运行捕获的厂家策略快照（缺省 = 不过滤厂家） */
export interface SearchContext {
  readonly catalog: CatalogContext
  readonly policy?: ManufacturerPolicySnapshot
  /**
   * 本次运行捕获的可信快照 provenance（可选）。
   * 只在可信模式下出现；缺省表示随包/历史上下文，不补造来源。
   */
  readonly authority?: LocalCatalogDetail
}

/** 由明确条目 + 本次运行的厂家策略快照构造检索上下文（唯一入口） */
export function createSearchContext(
  entries: readonly PartDatabaseEntry[],
  policy?: ManufacturerPolicySnapshot,
  authority?: LocalCatalogDetail
): SearchContext {
  return { catalog: createCatalogContext(entries), policy, ...(authority ? { authority } : {}) }
}

/** 由明确条目构造只读视图（不复制条目、不排序、不去重） */
export function createCatalogContext(entries: readonly PartDatabaseEntry[]): CatalogContext {
  const matches = (predicate: (entry: PartDatabaseEntry) => boolean): PartDatabaseEntry[] =>
    entries.filter(predicate)
  // 权威条目的精确身份区分大小写比较；
  // 随包/历史条目保持原有大小写不敏感口径。
  const samePn = (entry: PartDatabaseEntry, key: string): boolean => {
    if (entry.localCatalog) return trimCatalogMpn(entry.partNumber) === key
    return entry.partNumber.toLowerCase() === key.toLowerCase()
  }
  return {
    entries,
    byPartNumber(partNumber: string): PartDatabaseEntry[] {
      const key = trimCatalogMpn(partNumber)
      if (!key) return []
      return matches((entry) => samePn(entry, key))
    },
    byIdentity(identity: CatalogIdentity): PartDatabaseEntry[] {
      const key = trimCatalogMpn(identity.partNumber)
      if (!key) return []
      return matches(
        (entry) =>
          entry.category === identity.category &&
          samePn(entry, key) &&
          entry.manufacturer === identity.manufacturer
      )
    }
  }
}
