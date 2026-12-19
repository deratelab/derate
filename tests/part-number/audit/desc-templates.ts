/**
 * 共享描述模板库：从真实描述中提取的表达模板。
 *
 * 原则：
 * - 只参数化语义明确的字段（封装 / 阻值 / 精度 / 功率）；
 * - `formatter` 只依赖冻结规则派生的文本（本模块 + `pn-oracle.ts`），**不依赖被测 parser**；
 * - `applicability` 为语义/证据约束，避免无条件笛卡尔积；不满足即跳过并进入覆盖报告；
 * - 需要「电压」等 PN 编码无法提供的字段时，该模板声明为依赖缺失 → 走
 *   `template not applicable` 分支，不捏造产品维度；
 * - 复杂/不可安全参数化的描述（如内嵌厂商料号 `RC0201FR-073K24L`、`厚膜电阻_...`）
 *   不强行为模板，保留为 PN 专属 original case。
 */
import type { AuditRecord, DescTemplate, PnBreakdown, TemplateRenderContext } from './types'
import {
  formatBareValue,
  formatCeramicValue,
  formatOhmSuffixValue,
  formatOhmWithUnit,
  formatToleranceBare,
  formatUnitTailValue,
  oraclePower
} from './pn-oracle'

/** 模板的 shape 声明 → 正则（`#` 代表一个数字/小数） */
export function shapeToRegExp(shape: string): RegExp {
  const escaped = shape.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^${escaped.replace(/#/g, '(\\d+(?:\\.\\d+)?)')}$`)
}

/** 真实描述的形态指纹（与审计/覆盖报告口径一致） */
export function descriptionShape(desc: string): string {
  return desc.replace(/\d+(\.\d+)?/g, '#')
}

/** 全部模板（`sourceShapes` 由 `resolveTemplateSources` 与真实数据对齐） */
export const DESC_TEMPLATES: DescTemplate[] = [
  {
    templateId: 'TPL-CN-SIZE-FIRST',
    sourceCaseIds: [],
    sourceShapes: ['贴片电阻 # #Ω ±#% #/#W'],
    formatTraits: '中文前缀 + 封装 + 阻值（Ω 单位）+ 精度 + 功率',
    requiredFields: ['size', 'value', 'tolerance', 'power'],
    optionalFields: [],
    applicability: () => true,
    applicabilityText: '封装/阻值/精度/功率均为 PN 与封装配置表可派生字段，恒适用',
    formatter: (bd, ctx) =>
      `贴片电阻 ${bd.size} ${formatOhmWithUnit(bd.resistance)} ${bd.tolText} ${ctx.powerText}`
  },
  {
    templateId: 'TPL-CN-OHM-SUFFIX',
    sourceCaseIds: [],
    sourceShapes: ['贴片电阻 # OHM ±#% #/#W #', '贴片电阻 #K OHM ±#% #/#W #'],
    formatTraits: '中文前缀 + 裸阻值 + OHM 单位词 + 精度 + 功率 + 尾置封装',
    requiredFields: ['size', 'value', 'tolerance', 'power'],
    optionalFields: [],
    applicability: (bd) => bd.resistance >= 1,
    applicabilityText: '真实数据使用裸阻值（整数/千欧）写法，未覆盖 <1Ω，故要求 阻值 ≥ 1Ω',
    formatter: (bd, ctx) =>
      `贴片电阻 ${formatBareValue(bd.resistance)} OHM ${bd.tolText} ${ctx.powerText} ${bd.size}`
  },
  {
    templateId: 'TPL-CN-SEMICOLON',
    sourceCaseIds: [],
    sourceShapes: [
      '普通电阻;#K;±#%;#;#/#W;贴片;',
      '普通电阻;#R;±#%;#;#/#W;贴片;',
      '普通电阻;#R;±#%;#;#/#W;贴片;;'
    ],
    formatTraits: '中文前缀 + 分号分隔（阻值;精度;封装;功率）+ 贴片 + 空尾字段',
    requiredFields: ['size', 'value', 'tolerance', 'power'],
    optionalFields: [],
    applicability: (bd) => bd.resistance >= 1,
    applicabilityText: '来源形态使用自带单位尾码的阻值写法，未覆盖 <1Ω，故要求 阻值 ≥ 1Ω',
    formatter: (bd, ctx) =>
      `普通电阻;${formatUnitTailValue(bd.resistance)};${bd.tolText};${bd.size};${ctx.powerText};贴片;;`
  },
  {
    templateId: 'TPL-RES-COMMA',
    sourceCaseIds: [],
    sourceShapes: ['RES,#,#Ω,±#%,#/#W', 'RES,#,#KΩ,±#%,#/#W', 'RES,#,#K,±#%,#/#W'],
    formatTraits: 'RES + 逗号分隔（封装;阻值;精度;功率），5 字段无电压',
    requiredFields: ['size', 'value', 'tolerance', 'power'],
    optionalFields: [],
    applicability: () => true,
    applicabilityText: '恒适用；与 6 字段带电压族同构，去掉了 PN 无法提供的电压字段',
    formatter: (bd, ctx) =>
      `RES,${bd.size},${formatOhmWithUnit(bd.resistance)},${bd.tolText},${ctx.powerText}`
  },
  {
    templateId: 'TPL-RES-COMMA-VOLTAGE',
    sourceCaseIds: [],
    sourceShapes: [
      'RES,#,#KΩ,±#%,#/#W,#V',
      'RES,#,#Ω,±#%,#/#W,#V',
      'RES,#,#MΩ,±#%,#/#W,#V',
      'RES,#,#R,±#%,#/#W,#V',
      '"RES,#,#Ω,±#%,#/#W,#V"',
      'RES,#,#KΩ,±#%，#/#W,#V'
    ],
    formatTraits: 'RES + 逗号分隔，末段为耐压（#V）',
    requiredFields: ['size', 'value', 'tolerance', 'power', 'voltage'],
    optionalFields: [],
    applicability: () => false,
    applicabilityText:
      '要求「电压」字段；GR/AG 料号编码不含耐压，代表组无法提供 → 不适用（该族由 TPL-RES-COMMA 承载）',
    formatter: (bd, ctx) =>
      `RES,${bd.size},${formatOhmWithUnit(bd.resistance)},${bd.tolText},${ctx.powerText},`
  },
  {
    templateId: 'TPL-RES-DASH',
    sourceCaseIds: [],
    sourceShapes: ['RES-#,#KΩ,#%,#/#W,#V'],
    formatTraits: 'RES- 前缀 + 逗号分隔，精度不带 ±（裸百分比）',
    requiredFields: ['size', 'value', 'tolerance', 'power'],
    optionalFields: ['voltage'],
    applicability: () => true,
    applicabilityText: '恒适用；末段电压为可选字段，本模板按无电压 4 字段渲染',
    formatter: (bd, ctx) =>
      `RES-${bd.size},${formatOhmWithUnit(bd.resistance)},${formatToleranceBare(bd.tolText)},${ctx.powerText}`
  },
  {
    templateId: 'TPL-RES-LEADFREE-OHM',
    sourceCaseIds: [],
    sourceShapes: ['RES # #ohm +/-#% LEAD-FREE - Y#', 'RES # #Kohm +/-#% LEAD-FREE - Y#'],
    formatTraits: 'RES + 空格分隔 + 裸阻值紧接 ohm + `+/-` 裸精度 + LEAD-FREE - Y01',
    requiredFields: ['size', 'value', 'tolerance'],
    optionalFields: ['power'],
    applicability: (bd) => bd.resistance >= 1,
    applicabilityText: '来源形态为 ≥1Ω 的裸阻值 + ohm 写法，故要求 阻值 ≥ 1Ω',
    formatter: (bd) =>
      `RES ${bd.size} ${formatOhmSuffixValue(bd.resistance)}ohm +/-${formatToleranceBare(bd.tolText)} LEAD-FREE - Y01`
  },
  {
    templateId: 'TPL-RES-LEADFREE-OHM-POWER',
    sourceCaseIds: [],
    sourceShapes: [
      'RES # #ohm +/-#% #/#W LEAD-FREE - Y#',
      'RES # #Kohm +/-#% #/#W LEAD-FREE - Y#'
    ],
    formatTraits: '同 LEAD-FREE 族，但精度与 LEAD-FREE 之间含功率字段',
    requiredFields: ['size', 'value', 'tolerance', 'power'],
    optionalFields: [],
    applicability: (bd) => bd.resistance >= 1,
    applicabilityText: '来源形态为 ≥1Ω 且含功率字段，故要求 阻值 ≥ 1Ω',
    formatter: (bd, ctx) =>
      `RES ${bd.size} ${formatOhmSuffixValue(bd.resistance)}ohm +/-${formatToleranceBare(
        bd.tolText
      )} ${ctx.powerText} LEAD-FREE - Y01`
  },
  {
    templateId: 'TPL-CN-SMD-CERAMIC',
    sourceCaseIds: [],
    sourceShapes: ['SMD陶瓷电阻 #K,±#%,#', 'SMD陶瓷电阻 #Ω,±#%,#'],
    formatTraits: 'SMD陶瓷电阻 + 逗号分隔（阻值;精度;封装），≥1k 用 K、其余用 Ω',
    requiredFields: ['size', 'value', 'tolerance'],
    optionalFields: [],
    applicability: () => true,
    applicabilityText: '恒适用；阻值写法按量级确定（≥1k 用 K，其余用 Ω）',
    formatter: (bd) =>
      `SMD陶瓷电阻 ${formatCeramicValue(bd.resistance)},${bd.tolText},${bd.size}`
  },
  {
    templateId: 'TPL-R-SIZE-PREFIX',
    sourceCaseIds: [],
    sourceShapes: ['#Ω # ±#% SMD ROHS'],
    formatTraits: '阻值（Ω）+ `R` 前缀封装 + 精度 + `SMD ROHS`',
    requiredFields: ['size', 'value', 'tolerance'],
    optionalFields: [],
    applicability: (bd) => bd.size === '0201',
    applicabilityText: '来源证据仅覆盖 `R0201` 写法（0201），其余封装不套用',
    formatter: (bd) => `${formatOhmWithUnit(bd.resistance)} R${bd.size} ${bd.tolText} SMD ROHS`
  },
  {
    templateId: 'TPL-SMD-ALLOY',
    sourceCaseIds: [],
    sourceShapes: ['"SMD合金电阻 #Ω,±#%,# #W"'],
    formatTraits: 'SMD合金电阻 + 小数阻值 + 精度 + 尾置封装与功率',
    requiredFields: ['size', 'value', 'tolerance', 'power'],
    optionalFields: [],
    applicability: (bd) => bd.resistance < 1,
    applicabilityText: '来源证据为低阻值合金写法（0.01Ω），故要求 阻值 < 1Ω',
    formatter: (bd, ctx) =>
      `SMD合金电阻 ${formatOhmWithUnit(bd.resistance)},${bd.tolText},${bd.size} ${ctx.powerText}`
  }
]

/** 模板渲染上下文（功率文本来自封装配置表派生） */
export function templateRenderContext(bd: PnBreakdown): TemplateRenderContext {
  return { powerText: oraclePower(bd.size, bd.resistance) }
}

/** 该 PN 可安全应用的模板 */
export function applicableTemplates(bd: PnBreakdown): DescTemplate[] {
  return DESC_TEMPLATES.filter((template) => template.applicability(bd))
}

/** 该 PN 上不适用（跳过）的模板 id（进入覆盖报告） */
export function notApplicableTemplates(bd: PnBreakdown): DescTemplate[] {
  return DESC_TEMPLATES.filter((template) => !template.applicability(bd))
}

/**
 * 用真实记录回填模板来源（provenance）：shape 与真实描述的形态指纹精确匹配。
 * 返回新对象，避免共享可变状态。
 */
export function resolveTemplateSources(records: AuditRecord[]): DescTemplate[] {
  return DESC_TEMPLATES.map((template) => {
    const matchers = template.sourceShapes.map(shapeToRegExp)
    const sourceCaseIds = records
      .filter((record) => matchers.some((matcher) => matcher.test(record.desc.trim())))
      .map((record) => record.caseId)
      .sort()
    return { ...template, sourceCaseIds }
  })
}

/** 校验：声明为 GR 编码可派生字段的模板，其 requiredFields 必须落在可派生集合内 */
export const FORMATTABLE_FIELDS: ReadonlyArray<string> = [
  'series',
  'size',
  'value',
  'tolerance',
  'power'
]
