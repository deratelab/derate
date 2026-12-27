import { createRuleRegistry } from './registry'
import { createGrAgRule } from '@/domain/part-number/rule-core/gr-ag'
import { cctcRule } from '@/domain/part-number/rule-core/mlcc-cctc'
/** One static declaration supplies runtime execution and rule metadata. */
function createMaterialRules() {
  return createRuleRegistry([createGrAgRule('GR'), createGrAgRule('AG'), cctcRule])
}

// Parsing and scoring consumers can omit the generation registry.
export const materialRules = /* @__PURE__ */ createMaterialRules()
