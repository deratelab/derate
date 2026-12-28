import { t } from '@/composables/useLocale'
import { ElMessage } from 'element-plus'
import { writeTextToClipboard } from '@/infrastructure/desktop/clipboard'

export async function copyCalcResult(
  text: string,
  successMessage = t('calculator.copy-value', { value: text })
): Promise<void> {
  const outcome = await writeTextToClipboard(text)
  if (outcome.ok) {
    ElMessage.success(successMessage)
  } else {
    ElMessage.warning(t('calculator.copy-failed-copy-the-value-manually'))
  }
}
