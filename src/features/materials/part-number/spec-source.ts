import { normalizeLabelKey } from '@/shared/labels'
import { resolveBomFieldRole } from './bom-field-roles'
import {
  CATEGORY_SYNONYMS,
  isTcrLabel,
  type ParsedPart,
  type PartCategory,
  type PartDatabaseEntry
} from '@/domain/part-number'
import {
  allPnLikeAtoms,
  classifyToken,
  isPnLikeAtom,
  isPotentialSourcePnAtom,
  normalizeQueryTokens
} from './search-query'
import {
  type SpecDiagnostic,
  type UnverifiedSourcePn,
  type SourceIdentity,
  type SpecUnderstandingOptions,
  type InputParsePort,
  type BomSpecFieldSpan
} from './spec-understanding-model'
import { malformedUnderscoreFieldOfToken } from './spec-recognition'
import { walkDescription } from './spec-description'

interface SourcePnInfo {
  partNumber: string
  parsed: ParsedPart | null
  catalogEntry: PartDatabaseEntry | null
}

interface SourceNoteSegment {
  start: number
  end: number
  /**
   * 未确认来源料号证据（数组而非单值）。
   *
   * 混合片段可同时含**多个**未知 PN 原子，每条都必须单独登记原文，不能只留一条。
   * 已确认 PN 片段与普通括号为空数组。
   */
  notes: UnverifiedSourcePn[]
  /** 替换文本：合格注记的已确认 PN／可建模片段。null＝保留原括号（不可建模：PN 字样/空值） */
  replacement: string | null
}

function findEntry(
  entries: readonly PartDatabaseEntry[],
  partNumber: string
): PartDatabaseEntry | null {
  return (
    entries.find((entry) => entry.partNumber.toLowerCase() === partNumber.toLowerCase()) ?? null
  )
}

// ═══════════════════════════════════════════
// 括号来源注记的有界分段（共享层局部，不改全局分词器）
// ═══════════════════════════════════════════

/** 明确来源标签（冻结列举；英文大小写不敏感） */
const SOURCE_NOTE_LABELS: ReadonlySet<string> = new Set(['创新料号', '厂商料号', 'mpn'])

/** 注记内容：`标签 : 值`（分隔符 `:`／`：`，允许边界空白） */
const NOTE_LABELED = /^\s*([^\s:：]+)\s*[:：]\s*(.+?)\s*$/

const isSourceLabel = (label: string) =>
  SOURCE_NOTE_LABELS.has(normalizeLabelKey(label)) ||
  resolveBomFieldRole(label) === 'manufacturerPartNumber'

/** Remove only named voltage fields from free-text/source discovery, preserving UTF-16 offsets. */
export function maskVoltageFields(raw: string, spans: readonly BomSpecFieldSpan[] = []): string {
  let text = raw
  for (const span of spans) {
    if (span.role !== 'voltage') continue
    text = text.slice(0, span.start) + ' '.repeat(span.end - span.start) + text.slice(span.end)
  }
  return text
}

/** Explicit source declarations, also outside brackets. A delimited list is not a single target. */
export function declaredSourcePartNumbers(raw: string): string[] {
  const found: string[] = []
  for (const separator of raw.matchAll(/[:：=]/g)) {
    const at = separator.index!
    // Match a bounded suffix before the separator, allowing known multiword header aliases.
    const preceding = raw
      .slice(Math.max(0, at - 80), at)
      .trimEnd()
      .split(/[\s:：=(),;，；（）]+/)
    const label = [3, 2, 1].some(
      (words) => preceding.length >= words && isSourceLabel(preceding.slice(-words).join(' '))
    )
    if (!label) continue
    let tail = raw.slice(at + 1).trimStart()
    const first = /^[^\s,;，；、()（）:：=]+/.exec(tail)?.[0]
    if (!first) continue
    found.push(first)
    tail = tail.slice(first.length)
    while (tail) {
      const next = /^\s*[,;，；、]\s*([^\s,;，；、()（）:：=]+)/.exec(tail)
      if (
        !next ||
        (!isPnLikeAtom(next[1]) && !/^\d{6,}$/.test(next[1])) ||
        /^\s*[:：=]/.test(tail.slice(next[0].length))
      )
        break
      found.push(next[1])
      tail = tail.slice(next[0].length)
    }
  }
  return found
}

/**
 * 共享层括号来源注记分段。
 *
 * 只识别**完整配对**的半角 `(...)`／全角 `（...）`（非嵌套），标签限定 `创新料号`／`厂商料号`／
 * `MPN`（大小写不敏感），值为单个 PN 字样原子。紧邻 ASCII 字母数字或外侧仍是括号时保守不分段，
 * 避免切开规格串或嵌套注记。完整 `raw` 不变。
 *
 * §10.2.4：值为**已确认** PN（正式 parser 或库内 exact）时不作为未验证注记，而是按原值重新注入
 * 描述行走文本，走原「描述优先／同类补缺／跨类诊断／多 PN 歧义」流程。
 *
 * 括号处理边界：**括号不构成隐藏已建模规格的豁免**。不合格的括号（非列举标签、标签值
 * 非 PN 字样原子、普通括号、多值等）不再整段留作不可识别残余，而是**局部去标签后把可建模片段
 * 交回原字段流程**：跨类核心量据此触发固定类别冲突、第二封装据此触发字段冲突、非法值据此触发
 * INVALID_FIELD。不改全局 tokenizer／PN grammar，也不放宽普通未知残余的有效规格优先原则。
 */
export function extractSourceNotes(
  raw: string,
  entries: readonly PartDatabaseEntry[],
  parsePartNumber: InputParsePort | null
): {
  text: string
  resistorText: string
  notes: UnverifiedSourcePn[]
  invalidNestedFields: Extract<SpecDiagnostic, { kind: 'INVALID_FIELD' }>[]
  segments: readonly SourceNoteSegment[]
  resistorTcrReplacements: ReadonlyMap<number, string>
} {
  const segments: SourceNoteSegment[] = []
  // 仅供已确认电阻的字段行走保留TCR标签；其他品类仍用原分段文本。
  const resistorTcrReplacements = new Map<number, string>()
  const invalidNestedFields: Extract<SpecDiagnostic, { kind: 'INVALID_FIELD' }>[] = []
  // 只拒绝不支持的括号形式中的已知规格，不从中构造请求或来源身份。
  const rejectUnsupportedSpec = (fragment: string, note: string): void => {
    if (invalidNestedFields.length > 0) return
    const labeled = fragment.match(NOTE_LABELED)
    const tokens = normalizeQueryTokens(labeled?.[2] ?? fragment)
    for (const category of ['resistor', 'mlcc', 'inductor'] as const) {
      const classified = tokens
        .map((token) => classifyToken(category, token, null, { allowBareUnitlessValue: false }))
        .find((item) => item !== null && item.field !== 'category')
      const invalid = walkDescription(category, tokens, null).invalidFields[0]
      const field =
        classified && classified.field !== 'category' ? classified.field : invalid?.field
      if (field) {
        invalidNestedFields.push({
          kind: 'INVALID_FIELD',
          field,
          detail: `嵌套或不完整注记中的规格尚不支持，请将规格移到外层后查询：${note}`
        })
        return
      }
    }
  }
  const brackets: string[] = []
  let regionStart = -1
  let unsupportedRegion = false
  const firstBracket = raw.search(/[()（）]/)
  let tokenStart = firstBracket < 0 ? 0 : raw.slice(0, firstBracket).search(/\S+$/)
  if (tokenStart < 0) tokenStart = firstBracket
  for (let index = firstBracket; index >= 0 && index < raw.length; index += 1) {
    const char = raw[index]
    if (/\s/.test(char)) tokenStart = index + 1
    if (char === '(' || char === '（') {
      if (brackets.length === 0) {
        regionStart = index
        unsupportedRegion = false
      } else unsupportedRegion = true
      brackets.push(char)
    } else if (char === ')' || char === '）') {
      if (brackets.length === 0)
        rejectUnsupportedSpec(raw.slice(tokenStart, index), raw.slice(tokenStart, index + 1))
      else {
        if (brackets.pop() !== (char === ')' ? '(' : '（')) unsupportedRegion = true
        if (brackets.length === 0 && unsupportedRegion) {
          rejectUnsupportedSpec(
            raw.slice(regionStart + 1, index).replace(/[()（）]/g, ' '),
            raw.slice(regionStart, index + 1)
          )
        }
      }
      tokenStart = index + 1
    }
  }
  if (brackets.length > 0)
    rejectUnsupportedSpec(
      raw.slice(regionStart + 1).replace(/[()（）]/g, ' '),
      raw.slice(regionStart)
    )
  let match: RegExpExecArray | null
  const completeBracket = /\(([^()]*)\)|（([^（）]*)）/g
  while ((match = completeBracket.exec(raw)) !== null) {
    const matchText = match[0]
    const inner = match[1] ?? match[2] ?? ''
    const start = match.index
    const end = start + match[0].length
    const before = start > 0 ? raw[start - 1] : ''
    const after = end < raw.length ? raw[end] : ''
    // 括号紧邻 ASCII 字母数字 → 可能切开规格串；外侧仍是括号 → 嵌套注记。均保守不分段
    if (/[A-Za-z0-9]/.test(before) || /[A-Za-z0-9]/.test(after)) continue
    if (before === '(' || before === '（' || after === ')' || after === '）') {
      continue
    }
    const labeled = inner.match(NOTE_LABELED)
    if (labeled && isTcrLabel(labeled[1])) resistorTcrReplacements.set(start, ` ${inner} `)
    if (labeled && isSourceLabel(labeled[1]) && isPnLikeAtom(labeled[2].trim())) {
      const value = labeled[2].trim()
      const confirmed =
        parsePartNumber !== null &&
        (parsePartNumber(value) !== null || findEntry(entries, value) !== null)
      segments.push({
        start,
        end,
        notes: confirmed
          ? []
          : [{ raw: match[0], label: labeled[1].trim(), value, from: 'labeled-note' }],
        // 未确认注记：移除（保留边界空格）并记证据；已确认注记：重新注入走原来源流程
        replacement: confirmed ? ` ${value} ` : ' '
      })
      continue
    }
    // 非合格括号：局部去标签后把**可建模片段**交回原字段流程；含 PN 字样原子或空值则保留原括号
    const fragment = (labeled ? labeled[2] : inner).trim()
    const fragmentTokens = fragment.split(/\s+/).filter((token) => token !== '')
    // 混合片段必须**拆分**——未知 PN 原子逐条登记为未验证来源证据，
    // 同一片段内已可建模的规格（跨类值/非法值）继续参加原冲突与非法值流程。
    // 整段保留会让 `100nF` 以残余 token 形态逃逸，等于用「不可建模」掩盖可建模证据；
    // 整段丢弃又会删掉未知 PN 原文。这里两者都不做。
    const pnTokens = fragmentTokens.filter((token) => isPnLikeAtom(token))
    const modelableTokens = fragmentTokens.filter((token) => !isPnLikeAtom(token))
    if (pnTokens.length > 0 && modelableTokens.length > 0) {
      const confirmedPnTokens = pnTokens.filter(
        (value) =>
          parsePartNumber && (parsePartNumber(value) !== null || findEntry(entries, value) !== null)
      )
      const unknownPnTokens = pnTokens.filter((value) => !confirmedPnTokens.includes(value))
      const explicitSourceLabel = labeled !== null && isSourceLabel(labeled[1])
      segments.push({
        start,
        end,
        notes: (explicitSourceLabel ? unknownPnTokens : []).map((value) => ({
          raw: matchText,
          label: labeled ? labeled[1].trim() : null,
          value,
          from: 'labeled-note'
        })),
        replacement: ` ${[...modelableTokens, ...confirmedPnTokens, ...(explicitSourceLabel ? [] : unknownPnTokens)].join(' ')} `
      })
      continue
    }
    segments.push({
      start,
      end,
      notes: [],
      replacement: fragment !== '' && !allPnLikeAtoms(fragment) ? ` ${fragment} ` : null
    })
  }
  let text = raw
  let resistorText = raw
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index]
    const resistorReplacement = resistorTcrReplacements.get(segment.start) ?? segment.replacement
    if (resistorReplacement !== null) {
      resistorText =
        resistorText.slice(0, segment.start) + resistorReplacement + resistorText.slice(segment.end)
    }
    if (segment.replacement === null) continue // 保留原括号（不可建模片段）
    text = text.slice(0, segment.start) + segment.replacement + text.slice(segment.end)
  }
  return {
    text,
    resistorText,
    notes: segments.flatMap((segment) => segment.notes),
    invalidNestedFields,
    segments,
    resistorTcrReplacements
  }
}

/** token 是否为完整 PN：正式 parser 确认或库内 exact（与整串判定同源） */
function isSourcePnToken(
  token: string,
  entries: readonly PartDatabaseEntry[],
  parsePartNumber: InputParsePort | null
): boolean {
  if (!parsePartNumber) return isPotentialSourcePnAtom(token, entries)
  if (parsePartNumber(token)) return true
  return entries.some((entry) => entry.partNumber.toLowerCase() === token.toLowerCase())
}

/** 整串 PN_ONLY 确认：parser 或完整 Catalog exact */
export function confirmWholeInputPn(
  raw: string,
  entries: readonly PartDatabaseEntry[],
  parsePartNumber: InputParsePort | null
): SourcePnInfo | null {
  if (!parsePartNumber) return null
  const parsed = parsePartNumber(raw)
  if (parsed) return { partNumber: raw, parsed, catalogEntry: findEntry(entries, raw) }
  const entry = findEntry(entries, raw)
  if (entry) return { partNumber: entry.partNumber, parsed: null, catalogEntry: entry }
  return null
}

/** 来源 PN 类别（parser 优先，库内身份回退） */
export function sourcePnCategory(pn: SourcePnInfo): PartCategory | null {
  return pn.parsed?.category ?? pn.catalogEntry?.category ?? null
}

/** 来源身份展示模型（parser params 或 catalog specs；不伪造 ParsedPart） */
export function sourceIdentityOf(info: SourcePnInfo): SourceIdentity {
  if (info.parsed) {
    return {
      partNumber: info.parsed.partNumber,
      from: 'parser',
      manufacturer: info.parsed.manufacturer,
      category: info.parsed.category,
      series: info.parsed.series,
      params: info.parsed.params.map((param) => ({ name: param.name, value: param.value }))
    }
  }
  const entry = info.catalogEntry
  return {
    partNumber: info.partNumber,
    from: 'catalog-exact',
    manufacturer: entry?.manufacturer ?? null,
    category: entry?.category ?? null,
    series: entry?.series ?? null,
    params: entry ? Object.entries(entry.specs).map(([name, value]) => ({ name, value })) : []
  }
}

export function collectSourcePns(
  tokens: readonly string[],
  notes: readonly UnverifiedSourcePn[],
  options: SpecUnderstandingOptions,
  parsePartNumber: InputParsePort | null
) {
  const entries = options.catalog.entries
  //    MPN 角色列的**全部**值作为来源 PN 证据——已确认进入 sourcePns，
  //    未确认只记诊断；重复同身份归一，多个不同身份保留（不取第一颗）。
  const bomSourcePns = [
    ...new Set((options.bomContext?.sourcePns ?? []).map((v) => v.trim()).filter(Boolean))
  ]
  const bomSourcePnField = options.bomContext?.sourcePnField?.trim() || '厂商料号'
  const unverifiedSourcePns: UnverifiedSourcePn[] = [...notes]
  const confirmedBomPns = bomSourcePns.filter((value) =>
    isSourcePnToken(value, entries, parsePartNumber)
  )
  for (const value of bomSourcePns) {
    if (parsePartNumber && isSourcePnToken(value, entries, parsePartNumber)) continue
    if (unverifiedSourcePns.some((note) => note.value === value)) continue
    unverifiedSourcePns.push({
      raw: value,
      label: null,
      value,
      from: 'bom-mpn-field',
      field: bomSourcePnField
    })
  }
  const categoryLedDescription = tokens.some(
    (token) => /[\u3400-\u9fff]/.test(token) && CATEGORY_SYNONYMS.get(token) !== undefined
  )
  function identify(partNumber: string): SourcePnInfo {
    return {
      partNumber,
      parsed: parsePartNumber ? parsePartNumber(partNumber) : null,
      catalogEntry: parsePartNumber ? findEntry(entries, partNumber) : null
    }
  }
  const tokenSourcePns = tokens
    .filter((token) => !(categoryLedDescription && malformedUnderscoreFieldOfToken(token) !== null))
    .filter((token) => isSourcePnToken(token, entries, parsePartNumber))
    .map(identify)
  const fieldSourcePns = confirmedBomPns.map(identify)
  const sourcePns: SourcePnInfo[] = [...tokenSourcePns]
  for (const info of fieldSourcePns) {
    if (!sourcePns.some((pn) => pn.partNumber.toLowerCase() === info.partNumber.toLowerCase())) {
      sourcePns.push(info)
    }
  }
  return { sourcePns, unverifiedSourcePns }
}
