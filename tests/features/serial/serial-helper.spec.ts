import { describe, expect, it } from 'vitest'
import { countHexBytes, validateLoopConfig } from '@/features/serial/serial-helper'

describe('countHexBytes 空格分隔 Hex 字节计数', () => {
  it('空串 / 空白返回 0', () => {
    expect(countHexBytes('')).toBe(0)
    expect(countHexBytes('   ')).toBe(0)
  })

  it('标准空格分隔大写 Hex 正确计数', () => {
    expect(countHexBytes('55 AA 11 55 AA 11')).toBe(6)
    expect(countHexBytes('0A FF 00')).toBe(3)
  })

  it('首尾/连续空白不影响计数（与 Rust to_hex 输出一致）', () => {
    expect(countHexBytes(' 55 AA  11 ')).toBe(3)
    expect(countHexBytes('DE AD BE EF')).toBe(4)
  })
})

describe('validateLoopConfig 循环发送参数校验', () => {
  it('合法参数返回 null', () => {
    expect(validateLoopConfig(1, 500)).toBeNull()
    expect(validateLoopConfig(9999, 10000)).toBeNull()
    expect(validateLoopConfig(100, 50)).toBeNull()
  })

  it('次数越界/非整数返回错误文案', () => {
    expect(validateLoopConfig(0, 500)).toBe('loop-count-invalid')
    expect(validateLoopConfig(10000, 500)).toBe('loop-count-invalid')
    expect(validateLoopConfig(1.5, 500)).toBe('loop-count-invalid')
  })

  it('间隔越界/非整数返回错误文案', () => {
    expect(validateLoopConfig(10, 49)).toBe('loop-interval-invalid')
    expect(validateLoopConfig(10, 10001)).toBe('loop-interval-invalid')
    expect(validateLoopConfig(10, 0)).toBe('loop-interval-invalid')
  })
})
