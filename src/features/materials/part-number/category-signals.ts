import type { PartCategory, ParsedPart } from '@/domain/part-number/types'
export type CategorySignalSource = 'pn-rule' | 'unit' | 'keyword' | 'category-name'
export interface CategorySignal {
  category: PartCategory
  source: CategorySignalSource
  reason: string
  fragment: string
}
export const CATEGORY_ORDER: readonly PartCategory[] = ['resistor', 'inductor', 'mlcc']

export function collectCategorySignalsWithParser(
  text: string,
  parsePartNumber: (text: string) => ParsedPart | null
): CategorySignal[] {
  const raw = text.trim()
  if (!raw) return []

  // 1) 规则匹配优先（parsePartNumber 已注册电阻/电感/MLCC 全部规则）
  const parsed = parsePartNumber(raw)
  if (parsed) {
    return [
      {
        category: parsed.category,
        source: 'pn-rule',
        reason: `料号规则命中（${parsed.manufacturer || parsed.series || parsed.partNumber}）`,
        fragment: parsed.partNumber
      }
    ]
  }

  const signals: CategorySignal[] = []
  const push = (
    category: PartCategory,
    source: CategorySignalSource,
    reason: string,
    fragment: string
  ): void => {
    if (
      signals.some(
        (signal) =>
          signal.category === category && signal.source === source && signal.fragment === fragment
      )
    )
      return
    signals.push({ category, source, reason, fragment })
  }

  const t = raw.toLowerCase()

  // 2) 关键词/单位启发（与既有回退层级同序）
  const mlccUnit = t.match(/\d+(?:\.\d+)?\s*(pf|nf|uf|mf|f)\b/) ?? t.match(/(?:μf|µf)/)
  if (mlccUnit) push('mlcc', 'unit', '容值单位', mlccUnit[0])
  const mlccDielectric = t.match(/(x7r|x7t|x5r|x6r|x6s|x6t|x7s|x8r|c0g|np0|cog|y5v|y5u|z5u|u2j)/)
  if (mlccDielectric) push('mlcc', 'unit', '介质代码', mlccDielectric[0])

  const inductorUnit = t.match(/\d+(?:\.\d+)?\s*(uh|mh|nh|h)\b/) ?? t.match(/(?:μh|µh)/)
  if (inductorUnit) push('inductor', 'unit', '感值单位', inductorUnit[0])

  const resistorUnit = t.match(/\d+(?:\.\d+)?\s*(k?[ωΩ]|m?[ωΩ]|ohm)/)
  if (resistorUnit) push('resistor', 'unit', '阻值单位', resistorUnit[0])
  // R 码电阻（4R7 / R10）的 R 后紧跟数字，不能用 \b 边界
  const resistorRCode = t.match(/\d+(?:\.\d+)?\s*(?:k|r)(?:\b|\d)/)
  if (resistorRCode) push('resistor', 'unit', 'R 码阻值', resistorRCode[0])
  // R 开头电阻码（R10 = 0.1Ω），R 前无数字
  const resistorPrefix = t.match(/\br\d+(?:\.\d+)?/)
  if (resistorPrefix) push('resistor', 'unit', 'R 前缀阻值', resistorPrefix[0])

  // 3) 关键词也作为 shadow 信号保留；排在单位之后，首项仍保持生产回退顺序。
  if (/电容|容值|介质/.test(raw))
    push('mlcc', 'keyword', '中文关键词（电容/容值/介质）', '电容|容值|介质')
  if (/电感|感值/.test(raw)) push('inductor', 'keyword', '中文关键词（电感/感值）', '电感|感值')
  if (/电阻|阻值|欧姆/.test(raw))
    push('resistor', 'keyword', '中文关键词（电阻/阻值/欧姆）', '电阻|阻值|欧姆')

  return signals
}
