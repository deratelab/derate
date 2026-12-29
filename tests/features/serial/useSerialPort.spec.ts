import { beforeEach, describe, expect, it, vi } from 'vitest'

// mock @tauri-apps/api/core 的 invoke，验证桥接层参数映射
const { invokeMock, listenMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  listenMock: vi.fn()
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }))
vi.mock('@tauri-apps/api/event', () => ({ listen: listenMock }))

import {
  scanSerialPorts,
  openSerialPort,
  closeSerialPort,
  sendSerialData,
  readSerialData,
  saveSerialLog,
  onSerialData,
  onSerialError
} from '@/features/serial/useSerialPort'

describe('useSerialPort 桥接层', () => {
  beforeEach(() => {
    invokeMock.mockReset()
  })

  it('scanSerialPorts 调用 scan_serial_ports 并返回端口列表', async () => {
    invokeMock.mockResolvedValue([{ port_name: 'COM3', description: 'USB Serial' }])
    const ports = await scanSerialPorts()
    expect(invokeMock).toHaveBeenCalledWith('scan_serial_ports')
    expect(ports[0].port_name).toBe('COM3')
  })

  it('openSerialPort 参数映射为 camelCase', async () => {
    invokeMock.mockResolvedValue('串口 COM3 已打开')
    await openSerialPort('session-A', 'COM3', 115200, { dataBits: 8, stopBits: 1, parity: 'even' })
    expect(invokeMock).toHaveBeenCalledWith('open_serial_port', {
      sessionId: 'session-A',
      config: {
        portName: 'COM3',
        baudRate: 115200,
        dataBits: 8,
        stopBits: 1,
        parity: 'even'
      }
    })
  })

  it('openSerialPort 未提供选项时传 undefined', async () => {
    invokeMock.mockResolvedValue('ok')
    await openSerialPort('session-A', 'COM3', 9600)
    expect(invokeMock).toHaveBeenCalledWith('open_serial_port', {
      sessionId: 'session-A',
      config: {
        portName: 'COM3',
        baudRate: 9600,
        dataBits: undefined,
        stopBits: undefined,
        parity: undefined
      }
    })
  })

  it('closeSerialPort / sendSerialData / readSerialData 命令名与参数', async () => {
    invokeMock.mockResolvedValueOnce('串口已关闭')
    await closeSerialPort('session-A')
    expect(invokeMock).toHaveBeenCalledWith('close_serial_port', { sessionId: 'session-A' })

    invokeMock.mockResolvedValueOnce('已发送 3 字节')
    await sendSerialData('session-A', 'abc')
    expect(invokeMock).toHaveBeenCalledWith('send_serial_data', {
      sessionId: 'session-A',
      data: 'abc'
    })

    invokeMock.mockResolvedValueOnce({ text: 'OK', hex: '4F 4B', overflow: 0 })
    const result = await readSerialData('session-A')
    expect(invokeMock).toHaveBeenCalledWith('read_serial_data', { sessionId: 'session-A' })
    expect(result.hex).toBe('4F 4B')
  })

  it('onSerialData 订阅 serial-data 事件并返回取消函数', async () => {
    const unlisten = vi.fn()
    listenMock.mockResolvedValue(unlisten)
    const handler = vi.fn()
    const unsubscribe = await onSerialData('session-A', handler)
    expect(listenMock).toHaveBeenCalledWith('serial-data', expect.any(Function))
    expect(unsubscribe).toBe(unlisten)
    const deliver = listenMock.mock.calls.at(-1)![1]
    deliver({ payload: 'old' })
    expect(handler).not.toHaveBeenCalled()
    deliver({ payload: 'session-A' })
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('only delivers serial-error events belonging to the requested session', async () => {
    const handler = vi.fn()
    listenMock.mockResolvedValue(vi.fn())
    await onSerialError('session-A', handler)
    const deliver = listenMock.mock.calls.at(-1)![1]
    deliver({ payload: ['old', 'serial-device-disconnected'] })
    expect(handler).not.toHaveBeenCalled()
    deliver({ payload: ['session-A', 'serial-device-disconnected'] })
    expect(handler).toHaveBeenCalledExactlyOnceWith('serial-device-disconnected')
  })

  it('saveSerialLog 调用 save_serial_log 并透传内容与默认文件名', async () => {
    invokeMock.mockResolvedValueOnce('串口日志_20250101_120000.txt')
    const path = await saveSerialLog('日志内容', '串口日志_20250101_120000.txt')
    expect(invokeMock).toHaveBeenCalledWith('save_serial_log', {
      content: '日志内容',
      defaultName: '串口日志_20250101_120000.txt'
    })
    expect(path).toBe('串口日志_20250101_120000.txt')
  })

  it('saveSerialLog 用户取消时返回 null', async () => {
    invokeMock.mockResolvedValueOnce(null)
    const path = await saveSerialLog('x', 'a.txt')
    expect(path).toBeNull()
  })
})
