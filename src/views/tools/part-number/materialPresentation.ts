import { t, type PlainLocaleMessageKey } from '@/composables/useLocale'
import type { SelectionColumnKey } from '@/features/materials/part-number/selection-columns'

export function categoryText(category: string): string {
  switch (category) {
    case 'resistor':
      return t('materials.resistor')
    case 'mlcc':
      return t('materials.capacitor')
    case 'inductor':
      return t('materials.inductor')
    case 'charger':
      return t('materials.battery-charging')
    case 'mcu':
      return 'MCU'
    case 'dcdc':
      return 'DC/DC'
    case 'ldo':
      return 'LDO'
    default:
      return category
  }
}
const selectionColumnKeys: Readonly<Record<SelectionColumnKey, PlainLocaleMessageKey>> = {
  rowNumber: 'materials.row',
  category: 'materials.category',
  partNumber: 'materials.part-number',
  partDescription: 'materials.part-description',
  raw: 'materials.original-description',
  score: 'materials.match-score',
  manufacturer: 'materials.manufacturer',
  spec: 'materials.structured-specifications',
  qty: 'materials.quantity',
  recommended: 'materials.recommended',
  source: 'materials.source',
  remark: 'materials.notes',
  bomSourceRow: 'materials.source-row',
  actions: 'materials.actions'
}
export function selectionColumnText(column: SelectionColumnKey): string {
  return t(selectionColumnKeys[column])
}
