import { describe, expect, it } from 'vitest'
import { serialRecordsToText, type SerialLogRecord } from '@/features/serial/serial-log'

const sample: SerialLogRecord[] = [
  { direction: 'in', time: '10:00:00.123', text: 'hello', hex: '68 65 6C 6C 6F' },
  { direction: 'out', time: '10:00:01.456', text: '01 A0 FF', hex: '01 A0 FF' }
]

describe('serialRecordsToText 日志序列化', () => {
  it('每行 = [时间] 方向 数据，RX/TX 区分收发', () => {
    const text = serialRecordsToText(sample)
    const lines = text.split('\n')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toBe('[10:00:00.123] RX hello')
    expect(lines[1]).toBe('[10:00:01.456] TX 01 A0 FF')
  })

  it('空记录返回空串', () => {
    expect(serialRecordsToText([])).toBe('')
  })

  it('text 为空时回退 hex 数据', () => {
    const rec: SerialLogRecord[] = [
      { direction: 'in', time: '00:00:00.000', text: '', hex: 'DE AD BE EF' }
    ]
    expect(serialRecordsToText(rec)).toBe('[00:00:00.000] RX DE AD BE EF')
  })
})
