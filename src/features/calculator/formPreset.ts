import { t } from '@/composables/useLocale'
import { ElMessage } from 'element-plus'
import { calculatorError } from './calculator-error'
import { classifyNumber } from '@/features/calculator/presentation/numeric-draft'
import {
  calcPresetErrorMessage,
  type CalcPresetPayload,
  type LoadCalcPresetResult,
  type SaveCalcPresetResult
} from '@/features/calculator/calcPreset'

// 保留不完整原文，交给预设字段校验拒绝，避免空串被 Number 转成 0。
export function numOrRaw(raw: string): number | string {
  return classifyNumber(raw) === 'complete' ? Number(raw) : raw
}

export function reportPresetSave(
  result: SaveCalcPresetResult,
  success: string,
  { invalid = t('calculator.incomplete-or-invalid-parameters') }: { invalid?: string } = {}
): void {
  if (result.ok) {
    ElMessage.success(success)
    return
  }
  const detail =
    result.reason === 'invalid'
      ? result.error
        ? calculatorError(result.error)
        : invalid
      : result.reason === 'storage'
        ? calcPresetErrorMessage(result.error)
        : t('calculator.invalid-parameters')
  ElMessage.error(t('calculator.could-not-save-preset') + detail)
}

export function readFormPreset(result: LoadCalcPresetResult) {
  if (result.ok) return result.payload
  if (result.reason === 'empty') ElMessage.info(t('calculator.no-saved-preset'))
  else
    ElMessage.error(
      t('calculator.the-preset-is-invalid-for-this-tool-current-inputs-were') +
        (result.reason === 'invalid' && result.error ? ': ' + calculatorError(result.error) : '')
    )
  return null
}

/** Repair only the detached save payload, never the mounted draft or persisted preset. */
export function repairHiddenNumber(
  payload: CalcPresetPayload,
  key: string,
  fallback: number,
  check: () => unknown,
  defaultScale?: number
): void {
  try {
    check()
  } catch {
    payload.values[key] = fallback
    if (defaultScale !== undefined) payload.unitScales[key] = defaultScale
  }
}
