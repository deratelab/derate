import { dcrFieldAtom } from './categories/inductor/projection'
import { resolveBomFieldRole } from './bom-field-roles'
import type { StructuredBomField } from './input-context-core'
import type { BomSpecFieldSpan } from './spec-understanding-core'
/** P3 §2：BOM 行字段 → 共享理解输入（纯装配；字段身份优先） */
export interface BomUnderstandingInput {
  /** 描述行走文本：规格列值（列序，必要时带列名标签）＋ 描述／备注列 ＋ 已识别的来源厂家／合规片段 */
  text: string
  /** 全部 MPN 角色列值（来源 PN 证据，按列序、去重；未确认时不进目标请求） */
  sourcePns: string[]
  /** MPN 字段列名 */
  sourcePnField: string | null
}

export function createBomInputAssembler(
  isKnownSourceWord: (value: string) => boolean,
  recognizeAttribute: (value: string) => unknown | null
) {
  /** 进入规格文本的字段角色（列名 → 语义；值按角色进入共享理解） */
  const SPEC_TEXT_ROLES: ReadonlySet<ReturnType<typeof resolveBomFieldRole>> = new Set([
    'value',
    'package',
    'tolerance',
    'power',
    'dielectric',
    'voltage',
    'current',
    'ratedCurrent',
    'saturationCurrent',
    'rmsCurrent',
    'dcr',
    'tcr',
    'temperature',
    'series',
    'category'
  ])

  /** 作为来源文本的字段角色（来源厂家／合规陈述；复用既有字典，不作规格证据） */
  const SOURCE_TEXT_ROLES: ReadonlySet<ReturnType<typeof resolveBomFieldRole>> = new Set([
    'manufacturer',
    'compliance'
  ])

  /**
   * 来源／合规列值中**可复用既有字典**的片段（来源厂家词或有界属性）。
   *
   * 来源列不得提供规格／类别证据：仅保留能被共享层既有来源词／属性字典识别的片段（如厂家名、
   * `RoHS`／`环保`），其余（如误填的 `100nF`／`0402`）按元数据丢弃，不并入规格文本。
   */
  function recognizedSourceTokens(value: string): string[] {
    return value
      .split(/\s+/)
      .filter(Boolean)
      .filter((token) => isKnownSourceWord(token) || recognizeAttribute(token) !== null)
  }

  /**
   * 按字段角色装配 BOM 行的理解输入（P3 §2 冻结优先级）。
   *
   * - 规格列（阻值／封装／精度／功率／介质／耐压／电流／DCR／TCR／温度／系列／类别）→ 规格文本，
   *   按原列序拼接：power／dcr／current 维度列以**列名标签**进入（字段身份直接决定字段，非法明确
   *   值停止）；重复列或与描述冲突时由共享理解既有冲突机制停止，不以任一覆盖另一侧；
   * - 描述列／备注列 → 描述文本（规格列真缺失时由描述提供）；
   * - MPN 列 → 来源 PN 证据（**全部**列值，不进入规格文本）；`itemNumber`／数量／行号／位号／未知列
   *   → 元数据，不进入规格、文本评分或类别证据；
   * - manufacturer／compliance → 仅保留既有字典可识别的来源词／属性片段（不作规格／类别证据）。
   */
  function assembleBomUnderstandingInput(
    fields: readonly StructuredBomField[] | undefined,
    raw: string
  ): BomUnderstandingInput {
    return prepareBomUnderstandingInput(fields, raw).input
  }

  /** 一次装配原文及字段范围；展示文本不再承担还原结构化字段角色的职责。 */
  function prepareBomUnderstandingInput(
    fields: readonly StructuredBomField[] | undefined,
    raw: string
  ): { input: BomUnderstandingInput; fieldSpans: BomSpecFieldSpan[] } {
    if (!fields || fields.length === 0) {
      // 粘贴行（无字段身份）：整行原文按共享 DESCRIPTION_SPEC 理解
      return { input: { text: raw.trim(), sourcePns: [], sourcePnField: null }, fieldSpans: [] }
    }
    const specValues: string[] = []
    const fieldSpans: BomSpecFieldSpan[] = []
    let specLength = 0
    const descriptionValues: string[] = []
    const sourceValues: string[] = []
    const sourcePns: string[] = []
    let sourcePnField: string | null = null
    for (const field of fields) {
      const value = field.value.trim()
      if (!value) continue
      const role = resolveBomFieldRole(field.name)
      if (role === 'manufacturerPartNumber') {
        // P3 §2/§4：多个 MPN 列全部保留为来源证据（去重、不取第一颗作目标）
        if (!sourcePns.some((pn) => pn.toLowerCase() === value.toLowerCase())) sourcePns.push(value)
        sourcePnField ??= field.name
        continue
      }
      if (SPEC_TEXT_ROLES.has(role)) {
        const rendered = `${field.name}:${role === 'dcr' ? dcrFieldAtom(value) : value}`
        // 保持既有标签 grammar 边界；复杂列名仍沿原文本语法，不能借迁移扩展其字段语义。
        if (/^[^\s:：=]{1,12}$/.test(field.name)) {
          fieldSpans.push({
            role,
            start: specLength,
            valueStart: specLength + field.name.length + 1,
            end: specLength + rendered.length
          })
        }
        specValues.push(rendered)
        specLength += rendered.length + 1
        continue
      }
      if (role === 'description' || role === 'remark') {
        descriptionValues.push(value)
        continue
      }
      if (SOURCE_TEXT_ROLES.has(role)) {
        sourceValues.push(...recognizedSourceTokens(value))
      }
      // quantity / lineNumber / referenceDesignator / itemNumber / unknown → 元数据，不进入
    }
    const text = [...specValues, ...descriptionValues, ...sourceValues].join(' ')
    const leading = text.length - text.trimStart().length
    return {
      input: {
        text: text.trim(),
        sourcePns,
        sourcePnField
      },
      fieldSpans: fieldSpans.map((field) => ({
        ...field,
        start: field.start - leading,
        valueStart: field.valueStart - leading,
        end: field.end - leading
      }))
    }
  }

  return { assembleBomUnderstandingInput, prepareBomUnderstandingInput }
}
