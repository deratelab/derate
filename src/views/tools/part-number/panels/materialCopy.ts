import { t } from '@/composables/useLocale'
import { writeTextToClipboard } from '@/infrastructure/desktop/clipboard'
import { ElMessage } from 'element-plus'

/** Copy a literal value with one localized result, evaluated after the write settles. */
export async function copyMaterialText(value: string, success: () => string): Promise<void> {
  const outcome = await writeTextToClipboard(value)
  if (outcome.ok) ElMessage.success(success())
  else ElMessage.error(t('materials.copy-failed-retry-or-copy-manually'))
}

type FieldLabel =
  | 'materials.raw-data'
  | 'materials.original-description'
  | 'materials.part-number'
  | 'materials.reference-designator'

export async function copyMaterialField(value: string, label: FieldLabel): Promise<void> {
  if (!value) return
  await copyMaterialText(value, () => t('materials.copied-selection-field', { label: t(label) }))
}
