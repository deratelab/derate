/** Finite existing manufacturer assets, in documented V1 order; no registration side effects. */
import { ruleDefinitions as assets0 } from '../rules/inductor/murata.definitions'
import { ruleDefinitions as assets1 } from '../rules/inductor/tdk.definitions'
import { ruleDefinitions as assets2 } from '../rules/inductor/wurth-sunlord.definitions'
import { ruleDefinitions as assets3 } from '../rules/inductor/scientic-skfb.definitions'
import { ruleDefinitions as assets4 } from '../rules/resistor/index.definitions'
import { ruleDefinitions as assets5 } from '../rules/mlcc/murata.definitions'
import { ruleDefinitions as assets6 } from '../rules/mlcc/samsung.definitions'
import { ruleDefinitions as assets7 } from '../rules/mlcc/tdk.definitions'
import { ruleDefinitions as assets8 } from '../rules/mlcc/yageo.definitions'
import { ruleDefinitions as assets9 } from '../rules/mlcc/cctc-tcc.definitions'
export const businessRuleAssets = Object.freeze([
  ...assets0,
  ...assets1,
  ...assets2,
  ...assets3,
  ...assets4,
  ...assets5,
  ...assets6,
  ...assets7,
  ...assets8,
  ...assets9
])
