/** Corpus provider 注册表（G02 迁移入口） */
import type { CorpusProvider } from '../registry'
import {
  auditFocusedEvidenceProvider,
  auditRepresentativeProvider,
  unresolvedEvidenceProvider
} from './audit-providers'
import {
  confirmedExpectationProvider,
  manualRegressionProvider,
  unsupportedToleranceProvider
} from './expectation-providers'
import { templateGeneratedProvider } from './generated-provider'

/** 默认 provider 集合（顺序固定；registry 按 providerId 排序输出） */
export const DEFAULT_CORPUS_PROVIDERS: ReadonlyArray<CorpusProvider> = [
  auditRepresentativeProvider,
  auditFocusedEvidenceProvider,
  confirmedExpectationProvider,
  manualRegressionProvider,
  unsupportedToleranceProvider,
  templateGeneratedProvider,
  unresolvedEvidenceProvider
]

export {
  auditFocusedEvidenceProvider,
  auditRepresentativeProvider,
  confirmedExpectationProvider,
  manualRegressionProvider,
  templateGeneratedProvider,
  unsupportedToleranceProvider,
  unresolvedEvidenceProvider
}
