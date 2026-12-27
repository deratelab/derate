import { ElMessage } from 'element-plus'
import { classifyNumber } from '@/features/calculator/presentation/numeric-draft'
import {
  calcPresetErrorMessage,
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
  { invalid = '参数包含未完成或非法数值' }: { invalid?: string } = {}
): void {
  if (result.ok) {
    ElMessage.success(success)
    return
  }
  const detail =
    result.reason === 'invalid'
      ? invalid
      : result.reason === 'storage'
        ? calcPresetErrorMessage(result.error)
        : '参数无效'
  ElMessage.error('保存预设失败：' + detail)
}

export function readFormPreset(result: LoadCalcPresetResult) {
  if (result.ok) return result.payload
  if (result.reason === 'empty') ElMessage.info('暂无已保存的预设')
  else ElMessage.error('恢复预设失败：数据损坏或不适用于当前工具，已保留当前输入')
  return null
}
