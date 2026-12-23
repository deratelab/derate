import { tr } from '@/composables/useLocale'
import { ElMessage } from 'element-plus'

export async function copyCalcResult(text: string, successMessage = tr(`已复制：${text}`, `Copied: ${text}`)): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    ElMessage.success(successMessage)
  } catch {
    ElMessage.warning(tr('复制失败，请手动复制', 'Copy failed; copy the value manually'))
  }
}
