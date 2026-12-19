/**
 * 串口日志文本格式化
 *
 * 纯函数：收发记录 → 文本日志（导出由原生 `save_serial_log` 承接）。
 * 逻辑与 DOM 解耦，便于单测。
 */

/** 串口收发记录（与 SerialPortTool 的 ReceivedItem 结构一致） */
export interface SerialLogRecord {
  direction: 'in' | 'out'
  time: string
  text: string
  hex: string
}

/** 方向中文/符号标签 */
const DIRECTION_LABEL: Record<SerialLogRecord['direction'], string> = {
  in: 'RX',
  out: 'TX'
}

/**
 * 收发记录 → 文本日志。
 * 每行格式：[HH:mm:ss.SSS] RX/TX <数据>；空记录返回空串。
 */
export function serialRecordsToText(records: SerialLogRecord[]): string {
  return records
    .map((record) => {
      const dir = DIRECTION_LABEL[record.direction] ?? record.direction
      const data = record.text || record.hex || ''
      return `[${record.time}] ${dir} ${data}`
    })
    .join('\n')
}
