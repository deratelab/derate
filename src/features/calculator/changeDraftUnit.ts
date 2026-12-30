import { t } from '@/composables/useLocale'
import { ElMessage } from 'element-plus'
import { classifyNumber, convertFiniteUnit } from '@/features/calculator/presentation/numeric-draft'

export function changeDraftUnit(
  target: Record<string, string>,
  scales: Record<string, number>,
  key: string,
  select: HTMLSelectElement
): void {
  const previous = scales[key] ?? 1
  const nextScale = Number(select.value)
  const raw = target[key]
  if (classifyNumber(raw) !== 'complete') {
    select.value = String(previous)
    ElMessage.warning(t('calculator.correct-input-before-unit-change'))
    return
  }
  const next = convertFiniteUnit(Number(raw), previous, nextScale)
  if (next === null) {
    select.value = String(previous)
    ElMessage.error(t('calculator.unit-result-not-representable'))
    return
  }
  scales[key] = nextScale
  target[key] = String(next)
}
