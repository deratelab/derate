import { createRuleRegistry } from './registry'
import { createGrAgRule } from '@/domain/part-number/rule-core/gr-ag'
import { cctcRule } from '@/domain/part-number/rule-core/mlcc-cctc'
/** One static declaration supplies runtime execution and rule metadata. */
export const materialRules = createRuleRegistry([
  createGrAgRule('GR'),
  createGrAgRule('AG'),
  cctcRule
])
