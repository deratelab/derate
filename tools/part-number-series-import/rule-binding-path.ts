// Archived recipes retain their original binding strings; translate only the known relocated rules.
const legacyRuleBindings: Readonly<Record<string, string>> = Object.freeze({
  'src/data/part-number/rules/inductor/murata.definitions.ts': 'src/domain/part-number/rules/inductor/murata.definitions.ts',
  'src/data/part-number/rules/inductor/scientic-skfb.definitions.ts': 'src/domain/part-number/rules/inductor/scientic-skfb.definitions.ts',
  'src/data/part-number/rules/inductor/tdk.definitions.ts': 'src/domain/part-number/rules/inductor/tdk.definitions.ts',
  'src/data/part-number/rules/inductor/wurth-sunlord.definitions.ts': 'src/domain/part-number/rules/inductor/wurth-sunlord.definitions.ts',
  'src/data/part-number/rules/mlcc/cctc-tcc.definitions.ts': 'src/domain/part-number/rules/mlcc/cctc-tcc.definitions.ts',
  'src/data/part-number/rules/mlcc/murata.definitions.ts': 'src/domain/part-number/rules/mlcc/murata.definitions.ts',
  'src/data/part-number/rules/mlcc/samsung.definitions.ts': 'src/domain/part-number/rules/mlcc/samsung.definitions.ts',
  'src/data/part-number/rules/mlcc/tdk.definitions.ts': 'src/domain/part-number/rules/mlcc/tdk.definitions.ts',
  'src/data/part-number/rules/mlcc/yageo.definitions.ts': 'src/domain/part-number/rules/mlcc/yageo.definitions.ts',
  'src/data/part-number/rules/resistor/index.definitions.ts': 'src/domain/part-number/rules/resistor/index.definitions.ts',
})

export const canonicalRuleBindingPath = (relative: string): string =>
  Object.hasOwn(legacyRuleBindings, relative) ? legacyRuleBindings[relative] : relative
