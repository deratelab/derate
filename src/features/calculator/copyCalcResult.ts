import { t } from '@/composables/useLocale'
import { ElMessage } from 'element-plus'

export async function copyCalcResult(text: string, successMessage = t('calculator.copy-value', { value: text })): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    ElMessage.success(successMessage)
  } catch {
    ElMessage.warning(t('calculator.copy-failed-copy-the-value-manually'))
  }
}
