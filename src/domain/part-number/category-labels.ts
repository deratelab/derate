import { normalizeLabelKey } from '@/shared/labels'
import type { PartCategory } from './types'

// ═══════════════════════════════════════════
// 类别同义词表（唯一权威表）
// ═══════════════════════════════════════════

/** 类别同义词（Field Classification Matrix 列举的「可识别类别名称」，不使用单字母缩写） */
export const CATEGORY_SYNONYMS: ReadonlyMap<string, PartCategory> = new Map([
  ['resistor', 'resistor'],
  ['res', 'resistor'],
  ['chipresistor', 'resistor'],
  ['电阻', 'resistor'],
  ['贴片电阻', 'resistor'],
  ['电阻器', 'resistor'],
  ['厚膜电阻', 'resistor'],
  ['薄膜电阻', 'resistor'],
  ['mlcc', 'mlcc'],
  ['cap', 'mlcc'],
  ['capacitor', 'mlcc'],
  ['电容', 'mlcc'],
  ['贴片电容', 'mlcc'],
  ['陶瓷电容', 'mlcc'],
  ['inductor', 'inductor'],
  ['ind', 'inductor'],
  ['电感', 'inductor'],
  ['贴片电感', 'inductor'],
  ['功率电感', 'inductor']
])

/**
 * 类别同义词识别（`CATEGORY_SYNONYMS` 唯一权威表）。
 *
 * 除既有 `category` 列校验外，也供上层类别识别收集「已登记类别名称」信号，
 * 以及自由文本解析消费**同类确定性类别标签**（B 卡）。
 * 只做整串归一化精确匹配，不做子串猜测，因此 `cap` 等词只在整字段/整单词时命中。
 */
export function matchCategoryName(text: string): PartCategory | null {
  return CATEGORY_SYNONYMS.get(normalizeLabelKey(text)) ?? null
}
export const PART_CATEGORY_LABELS = {
  mcu: 'MCU',
  dcdc: 'DC/DC',
  ldo: 'LDO',
  charger: '充电管理',
  resistor: '电阻',
  inductor: '电感',
  mlcc: '电容'
} as const
