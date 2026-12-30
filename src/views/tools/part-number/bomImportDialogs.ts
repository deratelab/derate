import type { PlainLocaleMessageKey } from '@/composables/useLocale'
import { onBeforeUnmount, shallowRef } from 'vue'
import type { EdaBomPreset } from '@/features/materials/files/eda-bom'
import type { ImportLayout } from '@/features/materials/files/parser'
import {
  previewBomColumns,
  conflictingBomColumns,
  type BomColumnRole,
  type BomColumn,
  type BomColumnOverrides
} from '@/features/materials/files/bom-columns'
import type { ImportedSheet } from '@/features/materials/files/contract'

export type BomImportLayout = ImportLayout & { preset?: EdaBomPreset }
export type BomImportRequest =
  | { stage: 'layout'; resolve: (value: BomImportLayout | null) => void }
  | {
      stage: 'columns'
      columns: readonly BomColumn[]
      resolve: (value: BomColumnOverrides | null) => void
    }

export const roleChoices: readonly (readonly [BomColumnRole, PlainLocaleMessageKey])[] = [
  ['unknown', 'materials.ignore-column'],
  ['assemblyInclude', 'materials.assembly-inclusion-column'],
  ['assemblyExclude', 'materials.assembly-exclusion-column'],
  ['category', 'materials.category'],
  ['series', 'materials.series'],
  ['manufacturer', 'materials.manufacturer'],
  ['quantity', 'materials.quantity'],
  ['lineNumber', 'materials.row'],
  ['referenceDesignator', 'materials.reference-designator'],
  ['itemNumber', 'materials.item-number'],
  ['manufacturerPartNumber', 'materials.manufacturer-part-number'],
  ['package', 'materials.package'],
  ['value', 'materials.value'],
  ['tolerance', 'materials.tolerance-column'],
  ['power', 'materials.power'],
  ['current', 'materials.current'],
  ['ratedCurrent', 'materials.rated-current'],
  ['saturationCurrent', 'materials.saturation-current'],
  ['rmsCurrent', 'materials.rms-current'],
  ['dcr', 'materials.dc-resistance'],
  ['dielectric', 'materials.dielectric'],
  ['voltage', 'materials.voltage'],
  ['tcr', 'materials.temperature-coefficient'],
  ['temperature', 'materials.temperature'],
  ['compliance', 'materials.certification'],
  ['description', 'materials.specification-description'],
  ['remark', 'materials.notes']
]

export function useBomImportDialogs() {
  const request = shallowRef<BomImportRequest | null>(null)
  let disposed = false

  function cancel() {
    const current = request.value
    request.value = null
    current?.resolve(null)
  }
  onBeforeUnmount(() => {
    disposed = true
    cancel()
  })

  function configureBomLayout(): Promise<BomImportLayout | null> {
    if (disposed || request.value) return Promise.resolve(null)
    return new Promise((resolve) => {
      request.value = { stage: 'layout', resolve }
    })
  }
  function confirmBomColumns(
    sheet: ImportedSheet,
    preset?: EdaBomPreset,
    columns = previewBomColumns(sheet, preset)
  ): Promise<BomColumnOverrides | null> {
    if (disposed || request.value) return Promise.resolve(null)
    return new Promise((resolve) => {
      request.value = { stage: 'columns', columns, resolve }
    })
  }
  function settleLayout(value: BomImportLayout) {
    const current = request.value
    if (current?.stage !== 'layout') return
    request.value = null
    current.resolve(value)
  }
  function settleColumns(value: BomColumnOverrides) {
    const current = request.value
    if (current?.stage !== 'columns' || conflictingBomColumns(current.columns, value).length) return
    request.value = null
    current.resolve(value)
  }
  return { request, cancel, configureBomLayout, confirmBomColumns, settleLayout, settleColumns }
}
