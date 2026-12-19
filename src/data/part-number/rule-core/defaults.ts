import { createRuleRegistry } from './registry'
import { createGrAgRule } from './gr-ag'
import { cctcRule } from './mlcc-cctc'
/** One static declaration supplies runtime execution and rule metadata. */
export const materialRules = createRuleRegistry([
  createGrAgRule('GR'),
  createGrAgRule('AG'),
  cctcRule
])
