// 每个文件只构建一次基线和补充提案。独立期望来自 expected-corpus.v1.json，CLI 在真实子进程回放。
import { describe } from 'vitest'
import { sourceEligibilityCases } from './scientic-package-defaults/source-eligibility'
import { fieldSemanticsCases } from './scientic-package-defaults/field-semantics'
import { blockingCases } from './scientic-package-defaults/blocking'
import { overrideCases } from './scientic-package-defaults/override'
import { replacementAccountingCases } from './scientic-package-defaults/replacement-accounting'
import { projectionCases } from './scientic-package-defaults/projection'
import { sourceReplayCases } from './scientic-package-defaults/source-replay'

describe('source-eligibility', sourceEligibilityCases)
describe('field-semantics', fieldSemanticsCases)
describe('blocking', blockingCases)
describe('override', overrideCases)
describe('replacement-accounting', replacementAccountingCases)
describe('projection', projectionCases)
describe('source-replay', sourceReplayCases)
