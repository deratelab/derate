/**
 * 串口工具通用纯函数（与 DOM / Tauri 解耦，便于单测）
 */

/**
 * 从空格分隔的大写 Hex 串统计字节数。
 * 与 Rust 侧 `to_hex`（`{:02X}` 空格分隔）输出格式保持一致；空串返回 0。
 */
export function countHexBytes(hex: string): number {
  if (!hex) return 0
  return hex.split(/\s+/).filter(Boolean).length
}

/**
 * 校验循环发送参数。
 * 合法返回 null，非法返回错误提示文案（供 ElMessage.warning 直接展示）。
 */
export function validateLoopConfig(count: number, interval: number): string | null {
  if (!Number.isInteger(count) || count < 1 || count > 9999) {
    return '循环次数须为 1-9999 的整数'
  }
  if (!Number.isInteger(interval) || interval < 50 || interval > 10000) {
    return '循环间隔须为 50-10000 ms 的整数'
  }
  return null
}
