import { ElMessage } from 'element-plus'

export async function copyCalcResult(text: string, successMessage = `已复制：${text}`): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    ElMessage.success(successMessage)
  } catch {
    ElMessage.warning('复制失败，请手动复制')
  }
}
