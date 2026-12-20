/**
 * 电路计算引擎 — 统一导出
 */

export * from './common'
export * from './e-series'
export * from './buck'
export * from './boost'
export * from './lc-filter'
export * from './rc-snubber'
export * from './ripple'
export * from './class-d-filter'
export * from './selection-display'
export * from './ldo'
export * from './resistor-network'
export { type FeedbackResult, calculateFeedback, referenceFeedback, type FeedbackAnchor, type FeedbackPairStatus, type FeedbackPair, withinFeedbackTarget, pairFeedback, type SelectedParts, type RippleCheck, type SelectionResult, evaluateBuckSelection, evaluateBoostSelection } from '@/domain/electrical'
