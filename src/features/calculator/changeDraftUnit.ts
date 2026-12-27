import { t } from '@/composables/useLocale'
import { ElMessage } from 'element-plus'
import { classifyNumber } from '@/features/calculator/presentation/numeric-draft'

export function changeDraftUnit(
  target: Record<string, string>,
  scales: Record<string, number>,
  key: string,
  nextScale: number,
  significantDigits?: number
): void {
  const raw = target[key]
  if (classifyNumber(raw) !== 'complete') {
    ElMessage.warning(t('calculator.correct-input-before-unit-change'))
    return
  }
  const original = Number(raw)
  const next = (original * (scales[key] ?? 1)) / nextScale
  if (!Number.isFinite(next) || (original !== 0 && next === 0)) {
    ElMessage.error(t('calculator.unit-result-not-representable'))
    return
  }
  scales[key] = nextScale
  target[key] = String(
    significantDigits === undefined ? next : Number(next.toPrecision(significantDigits))
  )
}
