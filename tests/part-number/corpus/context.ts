/**
 * Corpus Context（G01）：语料治理所依赖的只读输入集合。
 *
 * 复用既有料号审计/模板/代表组实现（不改其行为），并做一次性缓存，
 * 避免多个 provider 重复计算（审计覆盖 3992 行 raw evidence）。
 */
import type { AuditResult, DescTemplate, PnGroup, RepresentativeSelection } from '../audit/types'
import { buildAudit } from '../audit/data-audit'
import { resolveTemplateSources } from '../audit/desc-templates'
import { selectRepresentativePns } from '../audit/representative-pns'
import { buildPnGroups } from '../audit/pn-groups'

/** 语料上下文 */
export interface CorpusContext {
  audit: AuditResult
  templates: DescTemplate[]
  selection: RepresentativeSelection
  groups: PnGroup[]
}

let cached: CorpusContext | null = null

/** 构建上下文（纯函数组合，确定性） */
export function createCorpusContext(audit = buildAudit()): CorpusContext {
  const templates = resolveTemplateSources(audit.records)
  const selection = selectRepresentativePns(audit.verifiedRecords)
  const groups = buildPnGroups(selection, audit.verifiedRecords)
  return { audit, templates, selection, groups }
}

/** 获取（缓存的）语料上下文 */
export function getCorpusContext(): CorpusContext {
  if (cached === null) cached = createCorpusContext()
  return cached
}
