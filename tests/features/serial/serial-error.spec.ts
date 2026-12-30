import { afterEach, describe, expect, it } from 'vitest'
import { setLocale } from '@/composables/useLocale'
import { serialErrorCode, serialErrorMessage } from '@/features/serial/serial-error'

afterEach(() => setLocale('zh-CN'))

describe('serial error boundary', () => {
  it.each([
    ['serial-device-unavailable', '设备不可用', 'Device unavailable'],
    ['serial-device-busy', '串口被占用', 'Port is busy'],
    ['serial-write-busy', '数据仍在发送', 'Write in progress'],
    ['serial-device-disconnected', '设备已断开', 'Device disconnected'],
    ['serial-permission-denied', '访问被拒绝', 'Access denied'],
    ['serial-parameter-invalid', '串口参数非法', 'Invalid serial parameter'],
    ['serial-timeout', '操作超时', 'Operation timed out'],
    ['serial-task-failed', '后台任务失败', 'Background task failed'],
    ['serial-state-unavailable', '串口状态不可用', 'Serial state unavailable'],
    ['serial-not-open', '串口未打开', 'Port is not open'],
    ['serial-scan-failed', '无法扫描设备', 'Cannot scan devices'],
    ['serial-open-failed', '无法打开串口', 'Cannot open the port'],
    ['serial-reader-start-failed', '无法启动读取任务', 'Cannot start the reader'],
    ['serial-reader-failed', '读取任务异常退出', 'Reader stopped unexpectedly'],
    ['serial-read-failed', '无法读取数据', 'Cannot read data'],
    ['serial-write-failed', '写入失败', 'Write failed'],
    ['serial-baud-invalid', '波特率必须大于零', 'Baud rate must be greater than zero'],
    ['serial-parity-invalid', '校验位非法', 'Invalid parity'],
    ['serial-data-bits-invalid', '数据位非法', 'Invalid data bits'],
    ['serial-stop-bits-invalid', '停止位非法', 'Invalid stop bits'],
    ['serial-log-budget', '200 MiB', '200 MiB'],
    ['serial-log-name-invalid', '日志文件名非法', 'Invalid log filename'],
    ['serial-log-write-failed', '无法写入日志', 'Cannot write the log'],
    ['window-denied', '主窗口', 'main window'],
    ['serial-hex-empty', 'Hex 内容不能为空', 'Hex payload cannot be empty'],
    ['serial-hex-odd-length', '偶数个', 'even number'],
    ['serial-hex-invalid', '非法字符', 'invalid digits'],
    ['serial-send-empty', '输入', 'Enter a payload'],
    ['serial-send-budget', '4096', '4096']
  ])('translates %s exactly from strings and Error at the current locale', (code, zh, en) => {
    setLocale('zh-CN')
    expect(serialErrorCode(code)).toBe(code)
    expect(serialErrorMessage('serial.serial-error', code)).toContain(zh)
    setLocale('en-US')
    const message = serialErrorMessage('serial.serial-error', new Error(code))
    expect(message).toContain(en)
    expect(message).not.toContain(code)
    expect(message).not.toContain('undefined')
  })

  it('unknown or deceptive rejections never stringify, disclose or classify as released', () => {
    for (const reason of [
      undefined,
      null,
      0,
      Symbol(),
      'serial-not-open /private/device',
      'unknown-secret',
      new Error('/private/device'),
      { code: 'serial-not-open' },
      {
        toString() {
          throw new Error('must not call')
        }
      }
    ]) {
      expect(serialErrorCode(reason)).toBeUndefined()
      setLocale('zh-CN')
      expect(serialErrorMessage('serial.failed-to-close-port', reason)).toBe(
        '关闭串口失败：请检查连接后重试'
      )
      setLocale('en-US')
      expect(serialErrorMessage('serial.failed-to-close-port', reason)).toBe(
        'Failed to close port: Check the connection and retry.'
      )
    }
  })
})
