import { t } from '@/composables/useLocale'
import { computed, nextTick, ref } from 'vue'
import { ElMessage, type ScrollbarInstance } from 'element-plus'
import { writeTextToClipboard } from '@/infrastructure/desktop/clipboard'
import { saveSerialLog } from './useSerialPort'
import { serialRecordsToText } from './serial-log'
import { serialErrorMessage } from './serial-error'
import type { useSerialToolStoreWithOut, SerialRecordItem } from './serialTool'

export function useSerialLog(serialStore: ReturnType<typeof useSerialToolStoreWithOut>) {
  let unmounted = false
  /** 自动滚动到底部开关（默认开；关闭后保持手动滚动位置） */
  const autoScroll = ref(true)
  /** 接收区 el-scrollbar 实例 */
  const receiveScrollbarRef = ref<ScrollbarInstance | null>(null)

  const logFilter = ref('')
  const filterText = computed(() => logFilter.value.trim().toLowerCase())
  const visibleRecords = computed(() =>
    filterText.value
      ? serialStore.receivedData.filter((item) =>
          recordText(item).toLowerCase().includes(filterText.value)
        )
      : serialStore.receivedData
  )

  function recordText(item: SerialRecordItem): string {
    return serialStore.displayMode === 'ascii' ? item.text : item.hex
  }

  async function copyRecord(item: SerialRecordItem): Promise<void> {
    const result = await writeTextToClipboard(recordText(item))
    if (unmounted) return
    if (result.ok) ElMessage.success(t('serial.record-copied'))
    else ElMessage.error(t('serial.copy-failed') + t('serial.error-copy-failed'))
  }

  /** 自动滚动到底部（仅在开关开启时生效） */
  function scrollToBottom() {
    if (!autoScroll.value) return
    nextTick(() => {
      const scrollbar = receiveScrollbarRef.value
      if (!scrollbar) return
      // EP 运行时暴露的 wrapRef 已解包为 DOM 元素（类型标注为 Ref，需断言）
      const wrap = scrollbar.wrapRef as unknown as HTMLDivElement | undefined
      if (wrap) scrollbar.setScrollTop(wrap.scrollHeight)
    })
  }

  /** 追加记录（写入 store 持久化）并触发自动滚动 */
  function pushRecord(item: SerialRecordItem) {
    serialStore.pushRecord(item)
    scrollToBottom()
  }

  /** 清空接收区（仅清数据，不影响串口连接） */
  function clearReceived() {
    serialStore.clearReceived()
    nextTick(() => {
      receiveScrollbarRef.value?.setScrollTop(0)
    })
  }

  /** 文件名时间戳（YYYYMMDD_HHmmss） */
  function fileTimestamp(): string {
    const d = new Date()
    const p = (n: number) => String(n).padStart(2, '0')
    return (
      `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
      `_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
    )
  }

  /** 导出收发日志：系统原生「另存为」对话框（Rust save_serial_log），自定义路径与文件名 */
  async function exportLog() {
    if (serialStore.receivedData.length === 0) return
    const text = serialRecordsToText(serialStore.receivedData)
    const defaultName = `串口日志_${fileTimestamp()}.txt`
    try {
      const savedPath = await saveSerialLog(text, defaultName)
      if (unmounted) return
      if (savedPath === null) {
        ElMessage.info(t('serial.export-cancelled'))
        return
      }
      if (
        typeof savedPath !== 'string' ||
        !savedPath ||
        savedPath === '.' ||
        savedPath === '..' ||
        /[\\/]/.test(savedPath)
      ) {
        ElMessage.error(serialErrorMessage('serial.log-export-failed', 'serial-log-name-invalid'))
        return
      }
      ElMessage.success(t('serial.log-exported-to', { savedPath }))
    } catch (error) {
      if (!unmounted) ElMessage.error(serialErrorMessage('serial.log-export-failed', error))
    }
  }
  return {
    autoScroll,
    receiveScrollbarRef,
    logFilter,
    filterText,
    visibleRecords,
    recordText,
    copyRecord,
    scrollToBottom,
    pushRecord,
    clearReceived,
    exportLog,
    markUnmounted: () => {
      unmounted = true
    }
  }
}
