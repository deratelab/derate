import {
  mapSpecWidthCharacters,
  RESISTOR_PACKAGE_TOKENS,
  MLCC_PACKAGE_TOKENS
} from '@/shared/units'
import { CATEGORY_SYNONYMS } from './category-labels'

/** 分隔符集合：空白（含 tab/换行）、中英文逗号、分号、竖线、以及作为字段分隔符的 `/` */
const SEPARATOR = /[\s,，;；|/]+/

/**
 * 原子片段：在拆分前保护，保证不被分隔符错误拆分。
 * 顺序即优先级——分数功率先于通用带单位数值，尺寸先于 R 码。
 */
const ATOM_SOURCES = [
  // 电阻封装别名 token（`R0402`／`r0603`）。先于「带单位数值」，
  // 否则 `\d+\s*[Rr]` 会把 `0603 R0603` 这类相邻写法粘成一个 token。
  `[Rr](?:${RESISTOR_PACKAGE_TOKENS.join('|')})(?![0-9A-Za-z])`,
  '\\d+(?:\\.\\d+)?\\s*/\\s*\\d+(?:\\.\\d+)?\\s*(?:W|V|A)', // 1/2W、1/16W、1 / 16W
  // 无单位分数（`1/16`）整体保留为单 token，避免被 `/` 拆成裸数字后
  // 伪造单位less 阻值；缺单位形式不升格为功率或阻值。右侧不得再跟数字/字母/小数点，
  // 避免把 `15.5/5.2mm` 这类尺寸从中间截断。
  '\\d+(?:\\.\\d+)?\\s*/\\s*\\d+(?:\\.\\d+)?(?![0-9A-Za-z./Ωµμ℃%])',
  // 缺分子的分数功率（`/10W`）整体保留，避免前导 `/` 被当分隔符吞掉后
  // 剩下 `10W` 被误读为 10W。
  '/\\s*\\d+(?:\\.\\d+)?\\s*(?:W|V|A)(?![0-9A-Za-z])',
  // TCR 数值形式（docs/architecture.md#candidate-contract）：`-50~100 ppm/℃` 等非对称范围必须先于对称形式，
  // 否则会被对称 atom 从中间截断；两种写法都须整体保留（含 ppm/℃ 之间的斜杠）。
  // `ppm` 之后不得再吞掉尾随空白——否则 `±100ppm LF`／`±100PPM 编带` 会与
  // 后续 token 粘成一段，TCR 不参与匹配后这些真实字段/文本会被一起丢掉。
  '[±+]?\\d+(?:\\.\\d+)?\\s*(?:~|～|至)\\s*[±+]?\\d+(?:\\.\\d+)?\\s*ppm(?:\\s*\\/\\s*(?:℃|°C|K))?',
  '[±+]?\\d+(?:\\.\\d+)?\\s*ppm(?:\\s*\\/\\s*(?:℃|°C|K))?',
  // ±1%、0.1%：不得以空白开头（否则会把前一个 token 如 '0402 5%' 整段吞并）、
  // 数字与 % 之间也不允许空白；带空格写法单独列出（以符号开头，仍不会吞并前一个 token）。
  // 容差表达内全角数字与全角百分号等价（±５％），仍不做全局 NFKC。
  '[±+]?[\\uFF10-\\uFF19\\d]+(?:\\.[\\uFF10-\\uFF19\\d]+)?[%\\uFF05]',
  '[±+]\\s+[\\uFF10-\\uFF19\\d]+(?:\\.[\\uFF10-\\uFF19\\d]+)?[%\\uFF05]',
  // 尺寸（4x4 / 4X4 / 4×4 / 2.5×2.0×1.0mm）。末尾边界断言 `(?![A-Za-z0-9])` 必需：
  // atom 正则以 /i 构建，`[×x*]` 会匹配大写 X，无边界校验时 `0603 X7R` 中 '0603 X7'
  // 会被当成尺寸表达式保护，再与残留的 'R' 合并为一个 token（'0603 X7R'），使封装与
  // 介质两个 hard structural constraint 静默丢失。边界要求「末尾数字/mm 之后不是字母或数字」：
  // 合法尺寸（4x4 / 4X4 / 4×4 / …mm）保持完整，介质码 X7R / X5R 不被吞并。
  '\\d+(?:\\.\\d+)?\\s*[×x*]\\s*\\d+(?:\\.\\d+)?(?:\\s*[×x*]\\s*\\d+(?:\\.\\d+)?)?(?:\\s*mm)?(?![A-Za-z0-9])',
  '\\d+R\\d*', // 4R7、100R、0R
  // 带空格的标准阻值单位（10 kΩ / 10 KΩ / 10 MΩ）：与紧写形式同属既有单位语法，
  // ASCII 与全角 shadow 使用同一原子集合；token 原文/span 仍由原串切片给出。
  '\\d+(?:\\.\\d+)?\\s*(?:[kK]Ω|MΩ)',
  // 带单位数值。微前缀统一接受三种等价写法：u（ASCII）/ µ（U+00B5 MICRO SIGN）/ μ（U+03BC GREEK MU），
  // 三种写法在解析与归一化上必须等价，不得因符号差异漏识别（H/F/A 均适用）。
  '\\d+(?:\\.\\d+)?\\s*(?:[kKmM]?(?:Ω|ohm)|[kKmM]?[Rr]|[pnu\\u00b5\\u03bcmkKM]?[Ff]|[pnu\\u00b5\\u03bcm]?[Hh]|[kK]?[Vv]|[m\\u00b5\\u03bc]?[Aa]|[m\\u00b5\\u03bc]?[Ww])(?![0-9A-Za-z])',
  // 完整数值单位优先；独立封装仍整体保护，但不再粘走相邻型号的W/F/R前缀。
  `(?:${RESISTOR_PACKAGE_TOKENS.join('|')})(?![0-9A-Za-z])`,
  '\\d+\\.\\d+' // 独立小数
]

/**
 * 规范化 token 化：
 * 1. 先保护原子片段（分数功率、精度、带单位数值、尺寸、R 码、小数）；
 * 2. 再按分隔符集合拆分，折叠连续分隔符、忽略首尾分隔符、不产生空 token；
 * 3. 还原受保护片段。
 */
export interface QueryTokenSpan {
  text: string
  start: number
  end: number
}

/** 同一 tokenizer 的原文范围；供结构化字段绑定证据，不根据显示标签反推角色。 */
export function normalizeQueryTokenSpans(input: string): QueryTokenSpan[] {
  return tokenize(input, true)
}

function tokenize(input: string, withSpans: true): QueryTokenSpan[]
function tokenize(input: string, withSpans: false): string[]
function tokenize(input: string, withSpans: boolean): QueryTokenSpan[] | string[] {
  if (!input) return []
  const atoms: string[] = []
  const spans: { end: number; delta: number }[] = []
  let delta = 0
  // U2：在全角等长 shadow 上查找既有原子边界（合法单位内空白也能命中），
  // 但写入掩码与输出 token 的始终是原串切片；不把投影串交给 PN/来源解析。
  // ASCII 与全角 shadow 共用同一 ATOM_SOURCES（kΩ/MΩ 空格原子已在其中）。
  const shadow = mapSpecWidthCharacters(input)
  const mlccLed = CATEGORY_SYNONYMS.get(input.split('_', 1)[0].trim()) === 'mlcc'
  const pattern = new RegExp(ATOM_SOURCES.join('|'), 'gi')
  let masked = ''
  let maskCursor = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(shadow)) !== null) {
    const start = match.index
    const end = start + match[0].length
    if (end <= start) {
      pattern.lastIndex++
      continue
    }
    const atom = input.slice(start, end)
    const replacement = `\u0001${atoms.length}\u0001`
    const maskedStart = start + delta
    if (withSpans) {
      spans.push({ end: maskedStart + replacement.length, delta: end - start - replacement.length })
    }
    atoms.push(atom)
    masked += input.slice(maskCursor, start) + replacement
    maskCursor = end
    delta += replacement.length - (end - start)
  }
  masked += input.slice(maskCursor)
  // Underscore is legal inside a PN atom. Only treat it as a field boundary in
  // a CJK category-led description, and only next to an already protected
  // whole specification atom. This keeps ASCII model strings (including RES_…
  // and CAP_…) and underscore-bearing PN fragments intact.
  const firstUnderscore = masked.indexOf('_')
  const firstLabel = firstUnderscore >= 0 ? masked.slice(0, firstUnderscore).trim() : ''
  const categoryLedDescription =
    firstUnderscore >= 0 && /[\u3400-\u9fff]/.test(firstLabel) && CATEGORY_SYNONYMS.has(firstLabel)
  if (categoryLedDescription) {
    const protectedAtom = /^\u0001\d+\u0001$/
    const atomText = (segment: string): string =>
      segment.replace(/\u0001(\d+)\u0001/g, (_match, index: string) => atoms[Number(index)])
    const segmentAt = (index: number, direction: -1 | 1): string => {
      let start = index
      let end = index + 1
      if (direction < 0) {
        end = index
        while (start > 0 && !/[\s,，;；|/_]/.test(masked[start - 1])) start--
        return masked.slice(start, end)
      }
      while (end < masked.length && !/[\s,，;；|/_]/.test(masked[end])) end++
      return masked.slice(index + 1, end)
    }
    const underscoreSeparators: number[] = []
    const markSeparator = (start: number, end: number): void => {
      for (let index = start; index <= end; index++) underscoreSeparators.push(index)
    }
    let inModelIdentifier = false
    let modelSegmentStart = firstUnderscore + 1
    for (let index = 0; index < masked.length; index++) {
      if (masked[index] !== '_') continue
      const boundaryStart = index
      while (masked[index + 1] === '_') index++
      if (boundaryStart === firstUnderscore) {
        markSeparator(boundaryStart, index)
        modelSegmentStart = index + 1
        continue
      }
      if (/[\s,，;；|/]/.test(masked.slice(modelSegmentStart, index))) inModelIdentifier = false
      const left = segmentAt(boundaryStart, -1)
      const right = segmentAt(index, 1)
      const leftText = atomText(left)
      const rightText = atomText(right)
      const explicitField = (value: string): boolean =>
        protectedAtom.test(right) &&
        /[%％Ω]|ohm|(?:ppm)|(?:[mµμ]W|W|V|A)\b|[pnuµμmk]?[FfHh]\b/i.test(value)

      // A category-led ASCII identifier may contain protected value/package
      // atoms (for example RC_0201_FR or ABC_10R_0402). Keep that entire run
      // until a field has an unambiguous unit or tolerance marker.
      if (inModelIdentifier || /^[A-Za-z][A-Za-z0-9.-]*$/.test(leftText)) {
        if (explicitField(rightText)) {
          markSeparator(boundaryStart, index)
          inModelIdentifier = false
        } else {
          inModelIdentifier = true
        }
        modelSegmentStart = index + 1
        continue
      }
      if (!protectedAtom.test(left) && !protectedAtom.test(right)) {
        modelSegmentStart = index + 1
        continue
      }

      // Do not split malformed numeric/tolerance fragments into a valid atom,
      // including signed prefixes and repeated underscore boundaries.
      const normalizedLeft = mapSpecWidthCharacters(leftText)
      const packageAtom =
        (protectedAtom.test(left) && /^\d+$/.test(normalizedLeft)) ||
        (mlccLed && (MLCC_PACKAGE_TOKENS as readonly string[]).includes(normalizedLeft))
      const numericLeft =
        !packageAtom && /^[±+\-−–—－]?(?:\d+(?:\.\d+)?)?$/.test(normalizedLeft) && leftText !== ''
      if (numericLeft) {
        modelSegmentStart = index + 1
        continue
      }
      markSeparator(boundaryStart, index)
      modelSegmentStart = index + 1
    }
    if (underscoreSeparators.length) {
      const chars = masked.split('')
      for (const index of underscoreSeparators) chars[index] = ' '
      masked = chars.join('')
    }
  }
  const restore = (text: string): string =>
    text.replace(/\u0001(\d+)\u0001/g, (_m, i: string) => atoms[Number(i)])
  if (!withSpans)
    return masked
      .split(SEPARATOR)
      .map((t) => t.trim())
      .filter(Boolean)
      .map(restore)
      .filter(Boolean)
  let spanCursor = 0
  let originalDelta = 0
  const originalOffset = (offset: number): number => {
    while (spanCursor < spans.length && spans[spanCursor].end <= offset) {
      originalDelta += spans[spanCursor++].delta
    }
    return offset + originalDelta
  }
  const leadingSeparator = new RegExp(`^${SEPARATOR.source}`)
  const result: QueryTokenSpan[] = []
  let cursor = 0
  for (const part of masked.split(SEPARATOR)) {
    const start = cursor + part.length - part.trimStart().length
    const end = cursor + part.trimEnd().length
    const text = restore(part.trim())
    if (text) result.push({ text, start: originalOffset(start), end: originalOffset(end) })
    cursor += part.length
    const separator = masked.slice(cursor).match(leadingSeparator)
    cursor += separator?.[0].length ?? 0
  }
  return result
}

export function normalizeQueryTokens(input: string): string[] {
  return tokenize(input, false)
}

/** Exposes the two raw sides only; callers classify the suffix with the existing field parser. */
export function malformedUnderscoreSpecParts(
  token: string
): { left: string; right: string } | null {
  const match = token.match(/^([±+−–—－-]?[０-９\d]+(?:\.[０-９\d]+)?|[±+−–—－-])_+([^_]+)$/)
  return match ? { left: match[1], right: match[2] } : null
}

/** 系列 token 归一（去空白 + 大写）；查询登记与品类比较共用同一规则 */
export function normalizeSeriesToken(series: string): string {
  return series.replace(/\s+/g, '').toUpperCase()
}
