/**
 * 规格理解词法与解析核心。
 *
 * 唯一行为规格：`docs/architecture.md#input-contract`。
 *
 * 两种隔离职责：
 * - **纯词法模式**（`createLexicalSpecUnderstandingCore`，生产路径 `input-understanding.ts` 使用）：
 *   不调用规则 parser，也不在理解阶段确认 Catalog exact；只完成描述字段提取、冲突/非法值检测、
 *   括号注记拆解与潜在来源料号收集。目标 PN 身份确认与按字段补缺统一交由业务层（`input-understanding.ts`
 *   / `engine.ts`）按需执行。
 * - **解析器支持模式**（`createSpecUnderstandingCore(parsePartNumber)`，供输入管线测试与受控直调使用）：
 *   在纯词法流程之外叠加整串 `PN_ONLY` 确认、已确认来源注记重新注入，以及来源 PN 类别回退/跨类与来源厂家诊断；
 *   不在此模块内执行按字段补缺（统一归 `supplementBusinessInput`）。
 *
 * 设计边界：
 * - 本模块是现有领域内的**纯函数 owner**：不建平行数值模型、配置体系、持久化状态或新引擎；
 * - 复用既有标准规格能力（`classifyToken` / `extractResistorSpec` / 单位解析）与唯一
 *   `candidate-evaluator`；`CandidateRequest` 仍是唯一匹配请求；
 * - 不经过显示格式化或精度截断再匹配；数值比较沿用 normalized equality。
 */
import {
  normalizeQueryTokenSpans,
  resolveManufacturerId,
  type CandidateRequest,
  type PartCategory
} from '@/domain/part-number'
import { createRowTokens, normalizeQueryTokens } from './search-query'
import { requestFromQuery } from './field-semantics'
import type { BomFieldRole } from './bom-field-roles'
import {
  type SpecDiagnostic,
  type UnverifiedSourcePn,
  type SpecUnderstanding,
  type SpecUnderstandingOptions,
  type BomSpecFieldSpan,
  type InputParsePort,
  specFieldLabel
} from './spec-understanding-model'
import {
  isKnownSourceWord,
  recognizeAttribute,
  detectUnsupportedDevice,
  conflictingResistorSeries,
  malformedUnderscoreFieldOfToken,
  collectCategoryEvidence,
  negativeResistorCoreOfToken,
  invalidResistorCoreOfToken
} from './spec-recognition'
import {
  extractSourceNotes,
  maskVoltageFields,
  confirmWholeInputPn,
  sourcePnCategory,
  sourceIdentityOf,
  collectSourcePns
} from './spec-source'
import { type DescriptionWalk, walkDescription } from './spec-description'

export type {
  SmartIntent,
  UnsupportedDeviceKind,
  SpecFieldName,
  FieldOrigin,
  SpecDiagnostic,
  UnverifiedSourcePn,
  RecognizedAttribute,
  SourceIdentity,
  SpecUnderstanding,
  SpecUnderstandingOptions,
  BomSpecFieldSpan,
  InputParsePort
} from './spec-understanding-model'

// ═══════════════════════════════════════════
// 请求装配（复用既有口径；不携带源 PN 身份/排序优先）
// ═══════════════════════════════════════════

/** 由请求构造匹配请求（唯一字段投影见 `field-semantics`） */
function requestFromWalk(
  category: PartCategory,
  walk: DescriptionWalk,
  options: { dropTextTokens?: boolean } = {}
): CandidateRequest {
  // 冻结 §3：源 PN 的 exactPartNumber / partNumberTokens / series 不进入目标请求
  return requestFromQuery(category, walk.query, {
    includeIdentity: false,
    textTokens: options.dropTextTokens ? [] : walk.textTokens
  })
}

function resolveWholeInputPnOnly(
  raw: string,
  options: SpecUnderstandingOptions,
  parser: InputParsePort,
  unverifiedNotes: UnverifiedSourcePn[]
): SpecUnderstanding | null {
  const whole = confirmWholeInputPn(raw, options.catalog.entries, parser)
  if (!whole) return null
  const manufacturer = whole.parsed?.manufacturer ?? whole.catalogEntry?.manufacturer ?? null
  const category = sourcePnCategory(whole)
  const pnDiagnostics: SpecDiagnostic[] = []
  if (options.fixedCategory && category !== null && category !== options.fixedCategory) {
    pnDiagnostics.push({
      kind: 'FIXED_CATEGORY_CONFLICT',
      required: options.fixedCategory,
      detected: category,
      detail: `要求类别 ${options.fixedCategory} 与原件类别 ${category} 冲突：整串「${whole.partNumber}」是${category}原 PN，仅保留只读来源身份，不重标类别、不生成候选`
    })
  }
  const bomColumnPns = (options.bomContext?.sourcePns ?? [])
    .map((value) => value.trim())
    .filter(Boolean)
  const pnOnlyAllSources = [whole.partNumber, ...bomColumnPns].filter(
    (value, index, list) =>
      list.findIndex((item) => item.toLowerCase() === value.toLowerCase()) === index
  )
  return {
    raw,
    intent: 'PN_ONLY',
    category,
    categoryEvidence: {
      from: 'partNumber',
      detail: `整串确认为原 PN（${whole.parsed ? '正式 parser' : '库内 exact'}）`
    },
    request: null,
    requestErrors: [],
    textTokens: [],
    residualTokens: [],
    unverifiedSourcePns: unverifiedNotes,
    fieldOrigins: [],
    diagnostics: pnDiagnostics,
    attributes: [],
    sourcePartNumbers: [whole.partNumber],
    allSourcePartNumbers: pnOnlyAllSources,
    sourceIdentity: sourceIdentityOf(whole),
    sourceManufacturer: manufacturer
      ? { raw: manufacturer, id: resolveManufacturerId(manufacturer, category ?? 'resistor') }
      : null,
    blocked: false,
    blockReason: null
  }
}

function buildSpecUnderstandingCore(parser: InputParsePort | null) {
  function understandSpecInput(
    input: string,
    options: SpecUnderstandingOptions,
    row = createRowTokens(options.catalog.entries)
  ): SpecUnderstanding {
    return understandWithVoltageScope(input, options, row, true)
  }

  function understandWithVoltageScope(
    input: string,
    options: SpecUnderstandingOptions,
    row: ReturnType<typeof createRowTokens>,
    explicitVoltage: boolean
  ): SpecUnderstanding {
    const entries = options.catalog.entries
    const raw = input.trim()
    // 共享层括号来源注记分段（完整 raw 不变；命中段不进入描述行走）
    const voltageFields =
      explicitVoltage &&
      (!options.fixedCategory ||
        options.fixedCategory === 'resistor' ||
        options.fixedCategory === 'mlcc')
        ? (options.bomContext?.fieldSpans?.filter((field) => field.role === 'voltage') ?? [])
        : []
    const sourceText = maskVoltageFields(raw, voltageFields)
    const sourceNotes = extractSourceNotes(sourceText, entries, parser)
    const tokens = normalizeQueryTokens(sourceNotes.text)

    // 1) PN_ONLY（仅解析器支持模式）：整串被正式 parser 或完整 Catalog exact 确认
    if (parser !== null) {
      const pnOnly = resolveWholeInputPnOnly(raw, options, parser, sourceNotes.notes)
      if (pnOnly) return pnOnly
    }

    // 2) 区分来源料号和描述，保留完整原文及未确认的来源证据。
    const { sourcePns, unverifiedSourcePns } = collectSourcePns(
      tokens,
      sourceNotes.notes,
      options,
      parser
    )
    const sourcePartNumbers = sourcePns.map((pn) => pn.partNumber)
    const descriptionTokens = tokens.filter((token) => !sourcePartNumbers.includes(token))
    const categoryEvidenceTokens = options.bomContext?.fieldSpans
      ? (() => {
          const values: Array<{ readonly text: string; readonly start: number }> = []
          const addedValueFields = new Set<BomSpecFieldSpan>()
          for (const token of normalizeQueryTokenSpans(raw)) {
            const field = options.bomContext!.fieldSpans!.find(
              (span) => token.start < span.end && token.end > span.start
            )
            if (field) {
              if (field.role === 'value' && !addedValueFields.has(field)) {
                addedValueFields.add(field)
                for (const valueToken of normalizeQueryTokenSpans(
                  raw.slice(field.valueStart, field.end)
                ))
                  values.push({ text: valueToken.text, start: field.valueStart + valueToken.start })
              }
              continue
            }
            if (
              !sourcePartNumbers.some(
                (partNumber) => partNumber.toLowerCase() === token.text.toLowerCase()
              )
            )
              values.push({ text: token.text, start: token.start })
          }
          return values.sort((left, right) => left.start - right.start).map((value) => value.text)
        })()
      : descriptionTokens
    // 原件唯一性判定必须看**全部**明确来源证据。`sourcePartNumbers` 只是可靠身份
    // （可用于字段补缺）；未确认来源 PN 不升级身份，但也绝不能从歧义前件中消失。
    const allSourcePartNumbers = [
      ...sourcePartNumbers,
      ...unverifiedSourcePns.map((note) => note.value)
    ].filter(
      (value, index, list) =>
        list.findIndex((item) => item.toLowerCase() === value.toLowerCase()) === index
    )

    // 3) 类别证据角色：描述核心证据优先；PN 类别仅在描述无类别证据时回退
    const diagnostics: SpecDiagnostic[] = []
    // 显式来源料号陈述未确认 → 只记录原文/证据与可读诊断
    for (const note of unverifiedSourcePns) {
      diagnostics.push({
        kind: 'UNVERIFIED_SOURCE_PN',
        detail: `来源料号「${note.value}」未验证（${note.label ? `${note.label}：` : ''}仅记录原文，不参与规格补缺、类别判定或候选身份，不自动确认）`,
        raw: note.raw,
        value: note.value,
        label: note.label
      })
    }
    // 明确特殊器件类型 → 停止普通电阻匹配。
    // 证据先于类别/字段冲突判定：保护不依赖 B 常数、尺寸或电流偶然冲突，
    // 也不因补齐四槽、固定电阻类别、结构化类别字段或来源 PN 例外而失效。
    // 类型证据使用原文token，避免来源注记分段/类别归一化隐藏嵌套或紧邻PN的器件名称。
    // 规格请求及来源证据仍完全沿既有sourceNotes/descriptionTokens路径。
    const unsupportedDevice = detectUnsupportedDevice(
      normalizeQueryTokens(sourceText).filter(
        (token) => !sourcePartNumbers.some((pn) => pn.toLowerCase() === token.toLowerCase())
      )
    )
    if (unsupportedDevice) {
      const detail = `该器件类型不在普通电阻匹配范围：${unsupportedDevice.label}（依据「${unsupportedDevice.evidence.join('、')}」）；不生成普通电阻候选、不自动填写或推荐`
      diagnostics.push({
        kind: 'UNSUPPORTED_DEVICE_TYPE',
        device: unsupportedDevice.device,
        label: unsupportedDevice.label,
        evidence: unsupportedDevice.evidence,
        detail
      })
      return blockedOutcome(
        raw,
        { from: 'none', detail: `明确器件类型证据：${unsupportedDevice.label}` },
        diagnostics,
        sourcePartNumbers,
        detail,
        unverifiedSourcePns
      )
    }

    const evidence = collectCategoryEvidence(categoryEvidenceTokens, row, {
      fixedCategory: options.fixedCategory ?? null
    })
    let category: PartCategory | null = null
    let categoryEvidence: SpecUnderstanding['categoryEvidence'] = {
      from: 'none',
      detail: '无类别证据'
    }

    if (sourceNotes.invalidNestedFields.length > 0) {
      diagnostics.push(...sourceNotes.invalidNestedFields)
      return blockedOutcome(
        raw,
        categoryEvidence,
        diagnostics,
        sourcePartNumbers,
        sourceNotes.invalidNestedFields.map((diagnostic) => diagnostic.detail).join('；'),
        unverifiedSourcePns
      )
    }

    const fixed = options.fixedCategory ?? null
    /** 固定类别冲突 → 停止候选（§2.2/§2.7：不降级为关键词重试、不重标身份） */
    const stopForFixedConflict = (
      detected: PartCategory | null,
      detail: string
    ): SpecUnderstanding => {
      diagnostics.push({
        kind: 'FIXED_CATEGORY_CONFLICT',
        required: fixed as PartCategory,
        detected,
        detail
      })
      return blockedOutcome(
        raw,
        categoryEvidence,
        diagnostics,
        sourcePartNumbers,
        detail,
        unverifiedSourcePns
      )
    }

    if (evidence.core.length === 1) {
      const core = evidence.core[0]
      categoryEvidence = { from: 'description', detail: `描述核心参数证据：${core}` }
      if (fixed && core !== fixed) {
        return stopForFixedConflict(
          core,
          `描述核心参数属于「${core}」，与要求类别「${fixed}」冲突；停止规格匹配，不按「${fixed}」查询`
        )
      }
      category = core
    } else if (evidence.core.length > 1) {
      if (fixed) {
        return stopForFixedConflict(
          null,
          `描述同时含跨类别核心参数（${evidence.core.join('、')}），与要求类别「${fixed}」无法确定一致；停止规格匹配`
        )
      }
      diagnostics.push({
        kind: 'AMBIGUOUS_CATEGORY',
        detail: `描述自身跨类别核心参数（${evidence.core.join('、')}）；停止规格匹配并报告`
      })
      return keywordOutcome(
        raw,
        null,
        categoryEvidence,
        diagnostics,
        sourcePartNumbers,
        null,
        unverifiedSourcePns
      )
    } else if (evidence.secondary.length === 1) {
      const secondary = evidence.secondary[0]
      categoryEvidence = { from: 'description', detail: `描述次级类别证据：${secondary}` }
      if (fixed && secondary !== fixed) {
        return stopForFixedConflict(
          secondary,
          `描述次级类别证据属于「${secondary}」，与要求类别「${fixed}」冲突；停止规格匹配`
        )
      }
      category = secondary
    } else if (evidence.secondary.length > 1) {
      if (fixed) {
        return stopForFixedConflict(
          null,
          `描述含多个类别证据（${evidence.secondary.join('、')}），与要求类别「${fixed}」无法确定一致；停止规格匹配`
        )
      }
      diagnostics.push({
        kind: 'AMBIGUOUS_CATEGORY',
        detail: `描述自身多个类别证据（${evidence.secondary.join('、')}）；停止规格匹配并报告`
      })
      return keywordOutcome(
        raw,
        null,
        categoryEvidence,
        diagnostics,
        sourcePartNumbers,
        null,
        unverifiedSourcePns
      )
    } else if (parser !== null && sourcePns.length > 0) {
      // 解析器支持模式：描述没有类别证据时允许可靠 PN 类别回退（冻结 §2.2/§2.5）
      const confirmed = [
        ...new Set(
          sourcePns
            .map((pn) => sourcePnCategory(pn))
            .filter((value): value is PartCategory => value !== null)
        )
      ]
      if (confirmed.length === 1) {
        if (fixed && confirmed[0] !== fixed) {
          categoryEvidence = {
            from: 'partNumber',
            detail: `描述无类别证据，来源 PN 类别：${confirmed[0]}`
          }
          return stopForFixedConflict(
            confirmed[0],
            `描述无类别证据，来源 PN 类别「${confirmed[0]}」与要求类别「${fixed}」冲突；停止规格匹配，不重标身份`
          )
        }
        category = confirmed[0]
        categoryEvidence = {
          from: 'partNumber',
          detail: `描述无类别证据，按来源 PN 类别回退：${category}`
        }
      } else if (confirmed.length > 1) {
        if (fixed) {
          return stopForFixedConflict(
            null,
            `多个来源 PN 类别不一致（${confirmed.join('、')}），无法与要求类别「${fixed}」一致；停止规格匹配`
          )
        }
        diagnostics.push({
          kind: 'AMBIGUOUS_CATEGORY',
          detail: `多个来源 PN 类别不一致（${confirmed.join('、')}）；不选择首个来源 PN`
        })
        return keywordOutcome(
          raw,
          null,
          categoryEvidence,
          diagnostics,
          sourcePartNumbers,
          null,
          unverifiedSourcePns
        )
      }
    }

    // 明确负核心值或明确非法阻值表达式必须在无类别 → keyword 早返前成为电阻类别证据，
    // 但不把任意带 '-' 的未知 token 升级为规格；仅在描述自身无其它类别证据时生效。
    // 诊断、无核心请求和 evaluator missingCore 门禁在下文既有路径完成。
    if (
      !fixed &&
      options.bomContext === undefined &&
      category === null &&
      evidence.core.length === 0 &&
      evidence.secondary.length === 0 &&
      categoryEvidenceTokens.some(
        (token) =>
          negativeResistorCoreOfToken(token) !== null ||
          invalidResistorCoreOfToken(token) !== null ||
          /(?:电阻|电阻器|电容|电感|resistor|capacitor|inductor|mlcc|cap|res|ind)[-−–—](?:$|[\s+\-−–—0-9])/i.test(
            token
          )
      )
    ) {
      const malformed = categoryEvidenceTokens.find(
        (token) =>
          /(?:电容|capacitor|mlcc|cap)[-−–—]/i.test(token) ||
          /(?:电感|inductor|ind)[-−–—]/i.test(token)
      )
      category = malformed
        ? /(?:电容|capacitor|mlcc|cap)[-−–—]/i.test(malformed)
          ? 'mlcc'
          : 'inductor'
        : 'resistor'
      categoryEvidence = { from: 'description', detail: '非法核心字段证据：' + category }
    }

    // 描述无类别证据 → 调用方固定类别作为上下文补充（不扩 grammar、不篡改 raw）。
    // 空输入不引入类别（保持原「无类别」语义，接点另有空输入的失效路径）。
    if (category === null && fixed && (tokens.length > 0 || voltageFields.length > 0)) {
      category = fixed
      categoryEvidence = {
        from: 'fixed',
        detail: `调用方固定类别约束：${fixed}（描述无类别证据，按该类别既有语法理解）`
      }
    }

    // 4) 单 token 且无法确认为原 PN：明确不能确认（不猜测厂家授权）
    if (category === null && tokens.length === 1 && /\d/.test(tokens[0])) {
      diagnostics.push({
        kind: 'UNCONFIRMED_PN',
        detail: `无法确认「${tokens[0]}」为原 PN（正式 parser 与库内 exact 均不支持）`
      })
    }

    // An inferred non-voltage category retains its original lexical behavior.
    // Only resistor/MLCC have this independent voltage request contract.
    if (voltageFields.length && category && category !== 'resistor' && category !== 'mlcc') {
      return understandWithVoltageScope(input, options, row, false)
    }

    // 5) 无类别：保持现有 Smart 类别/搜索语义（KEYWORD_SEARCH 由接点走原链路）
    if (category === null) {
      return keywordOutcome(
        raw,
        null,
        categoryEvidence,
        diagnostics,
        sourcePartNumbers,
        null,
        unverifiedSourcePns
      )
    }

    // 6) 描述 token 行走（字段权威 + 冲突检测）
    const registry = row.registry(category)
    const walkText = category === 'resistor' ? sourceNotes.resistorText : sourceNotes.text
    const walkTokenSpans = options.bomContext?.fieldSpans
      ? normalizeQueryTokenSpans(walkText).filter(
          (token) => !sourcePartNumbers.includes(token.text)
        )
      : null
    const fieldEvidence = new Map<number, { role: BomFieldRole; value: string }>()
    // 来源注记只改变文本分段；按同一组编辑平移字段范围，不靠 token 次序或标签内容猜对应关系。
    const translatedOffset = (offset: number): number => {
      let translated = offset
      for (const segment of sourceNotes.segments) {
        const replacement =
          category === 'resistor'
            ? (sourceNotes.resistorTcrReplacements.get(segment.start) ?? segment.replacement)
            : segment.replacement
        if (replacement !== null && segment.end <= offset) {
          translated += replacement.length - (segment.end - segment.start)
        }
      }
      return translated
    }
    // A named voltage column is an indivisible value, not a list of description atoms.
    // Reinsert its complete original span after note processing, in column order.
    if (walkTokenSpans && voltageFields.length) {
      for (const field of voltageFields) {
        walkTokenSpans.push({
          text: raw.slice(field.start, field.end),
          start: translatedOffset(field.start),
          end: translatedOffset(field.end)
        })
      }
      walkTokenSpans.sort((a, b) => a.start - b.start)
    }
    const walkTokens =
      walkTokenSpans?.map((token) => token.text) ??
      (category === 'resistor' && sourceNotes.resistorText !== sourceNotes.text
        ? normalizeQueryTokens(walkText).filter((token) => !sourcePartNumbers.includes(token))
        : descriptionTokens)
    for (const field of options.bomContext?.fieldSpans ?? []) {
      const start = translatedOffset(field.start)
      const valueStart = translatedOffset(field.valueStart)
      const end = translatedOffset(field.end)
      const index =
        walkTokenSpans?.findIndex(
          (token) => token.start === start && token.end >= valueStart && token.end <= end
        ) ?? -1
      if (index >= 0) {
        fieldEvidence.set(index, {
          role: field.role,
          value: voltageFields.includes(field)
            ? raw.slice(field.valueStart, field.end).trim()
            : walkText.slice(valueStart, walkTokenSpans![index].end).trim()
        })
      }
    }
    const walk = walkDescription(
      category,
      walkTokens,
      registry,
      options.bomContext !== undefined,
      fieldEvidence,
      // 仅在正式 free-text 主 walk 启用负值探测；共享来源注记/BOM 预检查默认不启用。
      true,
      row
    )
    diagnostics.push(
      ...walk.crossCategoryLabels.map((label) => ({
        kind: 'CROSS_CATEGORY_LABEL' as const,
        detail: `描述内存在与已识别类别 ${category} 冲突的跨类证据「${label}」；停止规格匹配并报告`
      }))
    )
    diagnostics.push(
      ...walk.conflicts.map((conflict) => ({
        kind: 'FIELD_CONFLICT' as const,
        field: conflict.field,
        description: conflict.description,
        partNumber: conflict.partNumber
      }))
    )
    diagnostics.push(...walk.invalidFields)
    // 电阻 TCR 只保留原文与“未参与”依据（非阻断诊断，不造成候选/推荐限制）
    diagnostics.push(
      ...walk.tcrNotes.map((raw) => ({
        kind: 'TCR_NOT_APPLIED' as const,
        raw,
        detail: `TCR ${raw}：电阻 TCR 未参与本次匹配（不阻断、不计分、不限制推荐或默认填写）`
      }))
    )

    // 6.1) 调用方显式系列条件（仅电阻有可见系列下拉；A 默认调用不进入本分支）
    if (category === 'resistor' && options.fixedSeries) {
      const declared = conflictingResistorSeries(descriptionTokens, options.fixedSeries)
      if (declared) {
        diagnostics.push({
          kind: 'SERIES_CONDITION_CONFLICT',
          required: options.fixedSeries,
          declared,
          detail: `显式系列条件「${options.fixedSeries}」与输入显式声明的系列「${declared}」冲突；停止规格匹配，不静默覆盖`
        })
      } else {
        walk.query.series = options.fixedSeries
      }
    }

    // 6.2) 固定类别：单 token 既非已确认 PN，也不是该类别可理解的核心/结构值 → 明确不能确认
    //      （不删原输入后按默认规格查询；冻结 §2.3）
    if (
      fixed &&
      tokens.length === 1 &&
      /\d/.test(tokens[0]) &&
      !walk.hasCoreValue &&
      !walk.hasStructuredField
    ) {
      diagnostics.push({
        kind: 'UNCONFIRMED_PN',
        detail: `无法确认「${tokens[0]}」为原 PN（正式 parser 与库内 exact 均不支持），且不是「${fixed}」可理解的规格值`
      })
    }

    // 来源厂家词与来源 PN 厂家不一致仅记录，不否决描述规格（冻结 §4；仅解析器支持模式）
    if (parser !== null) {
      const pnManufacturer =
        sourcePns[0]?.parsed?.manufacturer ?? sourcePns[0]?.catalogEntry?.manufacturer ?? null
      if (walk.sourceManufacturer && pnManufacturer) {
        const pnId = resolveManufacturerId(pnManufacturer, category)
        if (walk.sourceManufacturer.id && pnId && walk.sourceManufacturer.id !== pnId) {
          diagnostics.push({
            kind: 'SOURCE_MANUFACTURER_MISMATCH',
            detail: `来源厂家词 ${walk.sourceManufacturer.raw} 与来源 PN 厂家 ${pnManufacturer} 不一致；仅记录，不否决描述规格`
          })
        }
      }
    }

    const hasDescriptionEvidence =
      walk.hasCoreValue ||
      walk.hasStructuredField ||
      walk.attributes.length > 0 ||
      sourcePns.length > 0 ||
      walk.invalidFields.length > 0
    if (!hasDescriptionEvidence) {
      const conflict = diagnostics.find(
        (diagnostic) => diagnostic.kind === 'SERIES_CONDITION_CONFLICT'
      )
      if (conflict?.kind === 'SERIES_CONDITION_CONFLICT') {
        return blockedOutcome(
          raw,
          categoryEvidence,
          diagnostics,
          sourcePartNumbers,
          conflict.detail,
          unverifiedSourcePns
        )
      }
      // 仅有类别名/关键词：保持现有搜索语义
      return keywordOutcome(
        raw,
        category,
        categoryEvidence,
        diagnostics,
        sourcePartNumbers,
        walk.sourceManufacturer,
        unverifiedSourcePns
      )
    }

    const base = {
      raw,
      intent: 'DESCRIPTION_SPEC' as const,
      category,
      categoryEvidence,
      requestErrors: [...walk.query.requestErrors],
      textTokens: walk.textTokens,
      residualTokens: [] as string[],
      unverifiedSourcePns,
      attributes: walk.attributes,
      sourcePartNumbers,
      allSourcePartNumbers,
      sourceIdentity: null,
      sourceManufacturer: walk.sourceManufacturer
    }

    // 7) 描述自身歧义/冲突/跨类标签/请求侧错误：停止规格匹配并报告（不用 PN 掩盖）
    const fieldConflict = diagnostics.find(
      (diagnostic): diagnostic is Extract<SpecDiagnostic, { kind: 'FIELD_CONFLICT' }> =>
        diagnostic.kind === 'FIELD_CONFLICT'
    )
    const crossLabel = diagnostics.find(
      (diagnostic): diagnostic is Extract<SpecDiagnostic, { kind: 'CROSS_CATEGORY_LABEL' }> =>
        diagnostic.kind === 'CROSS_CATEGORY_LABEL'
    )
    const seriesConflict = diagnostics.find(
      (diagnostic): diagnostic is Extract<SpecDiagnostic, { kind: 'SERIES_CONDITION_CONFLICT' }> =>
        diagnostic.kind === 'SERIES_CONDITION_CONFLICT'
    )
    if (
      fieldConflict ||
      crossLabel ||
      seriesConflict ||
      walk.invalidFields.length > 0 ||
      walk.query.requestErrors.length > 0
    ) {
      const reason = fieldConflict
        ? `字段冲突：${specFieldLabel(fieldConflict.field, category)} 描述值 ${fieldConflict.description} 与 ${fieldConflict.partNumber} 不一致`
        : crossLabel
          ? crossLabel.detail
          : seriesConflict
            ? seriesConflict.detail
            : walk.invalidFields.length > 0
              ? walk.invalidFields.map((diagnostic) => diagnostic.detail).join('；')
              : `请求侧错误：${walk.query.requestErrors.map((error) => error.code).join('、')}`
      return {
        ...base,
        request: requestFromWalk(category, walk),
        fieldOrigins: walk.fieldOrigins,
        diagnostics,
        blocked: true,
        blockReason: reason
      }
    }

    // 8) 来源 PN 跨类诊断（仅解析器支持模式；生产纯词法路径由 supplementBusinessInput 承担）
    if (parser !== null) {
      for (const pn of sourcePns) {
        const pnCategory = sourcePnCategory(pn)
        if (pnCategory === null) continue
        if (pnCategory !== category) {
          diagnostics.push({
            kind: 'CATEGORY_CONFLICT_SOURCE_PN',
            detail: `描述类别 ${category} 与来源 PN ${pn.partNumber} 类别 ${pnCategory} 冲突；以描述类别理解，禁止从该 PN 补字段`,
            description: category,
            partNumber: pnCategory
          })
        }
      }
    }

    // 9) 缺失核心参数：不宽泛生成候选
    const hasCore = walk.query.value !== undefined || walk.query.unitlessValue !== undefined
    if (!hasCore) {
      diagnostics.push({ kind: 'MISSING_CORE_PARAMETER' })
      return {
        ...base,
        request: requestFromWalk(category, walk),
        fieldOrigins: walk.fieldOrigins,
        diagnostics,
        blocked: true,
        blockReason: '没有类别核心参数且不能可靠回退（missingCoreParameter）'
      }
    }

    // 10) 有效规格优先：到达此处即 DESCRIPTION_SPEC、类别明确、有核心参数、
    //     无 blocked／requestErrors／字段冲突／跨类标签／补缺歧义。此时未理解残余只作未验证
    //     文本，不作为候选硬过滤；原文与诊断保留。已建模条件与冲突已在上面停止，不放宽。
    const residualTokens = walk.textTokens
    const effectiveDiagnostics =
      residualTokens.length > 0
        ? [
            ...diagnostics,
            {
              kind: 'UNVERIFIED_RESIDUAL' as const,
              detail: `附加文本未验证，未参与规格匹配：${residualTokens.join('、')}`,
              tokens: residualTokens
            }
          ]
        : diagnostics

    return {
      ...base,
      request: requestFromWalk(category, walk, { dropTextTokens: true }),
      fieldOrigins: walk.fieldOrigins,
      textTokens: [],
      residualTokens,
      diagnostics: effectiveDiagnostics,
      blocked: false,
      blockReason: null
    }
  }

  return {
    isKnownSourceWord,
    recognizeAttribute,
    understandSpecInput,
    malformedUnderscoreField: malformedUnderscoreFieldOfToken
  }
}

/** 生产路径纯词法理解入口：不调用规则 parser，不做整串 PN_ONLY 确认或注记重新注入。 */
export function createLexicalSpecUnderstandingCore() {
  return buildSpecUnderstandingCore(null)
}

/** 规格理解核心入口：默认启用解析器支持模式；传入 `{ lexicalOnly: true }` 时退回纯词法模式。 */
export function createSpecUnderstandingCore(
  parsePartNumber: InputParsePort,
  optionsOfCore: { lexicalOnly?: boolean } = {}
) {
  return buildSpecUnderstandingCore(optionsOfCore.lexicalOnly === true ? null : parsePartNumber)
}

function keywordOutcome(
  raw: string,
  category: PartCategory | null,
  categoryEvidence: SpecUnderstanding['categoryEvidence'],
  diagnostics: SpecDiagnostic[],
  sourcePartNumbers: string[],
  sourceManufacturer: SpecUnderstanding['sourceManufacturer'] = null,
  unverifiedSourcePns: UnverifiedSourcePn[] = []
): SpecUnderstanding {
  return {
    raw,
    intent: 'KEYWORD_SEARCH',
    category,
    categoryEvidence,
    request: null,
    requestErrors: [],
    textTokens: [],
    residualTokens: [],
    unverifiedSourcePns,
    fieldOrigins: [],
    diagnostics,
    attributes: [],
    sourcePartNumbers,
    allSourcePartNumbers: [
      ...sourcePartNumbers,
      ...unverifiedSourcePns.map((note) => note.value)
    ].filter(
      (value, index, list) =>
        list.findIndex((item) => item.toLowerCase() === value.toLowerCase()) === index
    ),
    sourceIdentity: null,
    sourceManufacturer,
    blocked: false,
    blockReason: null
  }
}

/**
 * 固定类别/显式条件冲突 → 停止候选。
 *
 * 与 `keywordOutcome` 的区别：`blocked=true` **且 `category=null`**，接点据此停止而不
 * 降级为关键词重试（冻结 §2.7：真正的跨类冲突不能被关键词路径救回）。
 */
function blockedOutcome(
  raw: string,
  categoryEvidence: SpecUnderstanding['categoryEvidence'],
  diagnostics: SpecDiagnostic[],
  sourcePartNumbers: string[],
  blockReason: string,
  unverifiedSourcePns: UnverifiedSourcePn[] = []
): SpecUnderstanding {
  return {
    raw,
    intent: 'KEYWORD_SEARCH',
    category: null,
    categoryEvidence,
    request: null,
    requestErrors: [],
    textTokens: [],
    residualTokens: [],
    unverifiedSourcePns,
    fieldOrigins: [],
    diagnostics,
    attributes: [],
    sourcePartNumbers,
    allSourcePartNumbers: [
      ...sourcePartNumbers,
      ...unverifiedSourcePns.map((note) => note.value)
    ].filter(
      (value, index, list) =>
        list.findIndex((item) => item.toLowerCase() === value.toLowerCase()) === index
    ),
    sourceIdentity: null,
    sourceManufacturer: null,
    blocked: true,
    blockReason
  }
}
