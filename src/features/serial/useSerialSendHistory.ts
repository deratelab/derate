import { t } from '@/composables/useLocale'
import type { useSerialToolStoreWithOut, SerialSendHistoryEntry } from './serialTool'

export function useSerialSendHistory(serialStore: ReturnType<typeof useSerialToolStoreWithOut>) {
  function historyLabel(entry: SerialSendHistoryEntry): string {
    const command = entry.text.replace(/[\r\n]+/g, ' ').slice(0, 44)
    if (entry.mode === 'hex') return 'Hex · ' + command
    const suffix =
      entry.lineEnding === 'none' ? t('serial.no-line-ending') : entry.lineEnding.toUpperCase()
    return suffix + ' · ' + command
  }

  let sendHistoryIndex = -1
  let sendDraftBeforeHistory: SerialSendHistoryEntry | null = null

  function resetSendHistoryCursor(): void {
    sendHistoryIndex = -1
    sendDraftBeforeHistory = null
  }

  function applySendEntry(
    entry: SerialSendHistoryEntry,
    restoreLineEnding = entry.mode === 'ascii'
  ): void {
    serialStore.sendMode = entry.mode
    serialStore.sendData = entry.text
    if (restoreLineEnding) serialStore.sendLineEnding = entry.lineEnding
  }

  function restoreSendHistory(index: number): void {
    const entry = serialStore.sendHistory[index]
    if (!entry) return
    resetSendHistoryCursor()
    applySendEntry(entry)
  }

  function handleSendInputKeydown(event: Event | KeyboardEvent): void {
    if (!(event instanceof KeyboardEvent)) return
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    const history = serialStore.sendHistory
    if (!history.length) return
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (sendHistoryIndex === -1) {
        sendDraftBeforeHistory = {
          text: serialStore.sendData,
          mode: serialStore.sendMode,
          lineEnding: serialStore.sendLineEnding
        }
        sendHistoryIndex = 0
      } else if (sendHistoryIndex < history.length - 1) {
        sendHistoryIndex += 1
      }
      applySendEntry(history[sendHistoryIndex])
      return
    }
    if (sendHistoryIndex === -1) return
    event.preventDefault()
    if (sendHistoryIndex > 0) {
      sendHistoryIndex -= 1
      applySendEntry(history[sendHistoryIndex])
      return
    }
    const draft = sendDraftBeforeHistory
    resetSendHistoryCursor()
    if (draft) applySendEntry(draft, true)
  }
  return { historyLabel, resetSendHistoryCursor, restoreSendHistory, handleSendInputKeydown }
}
