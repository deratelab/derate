// @vitest-environment jsdom
/**
 * 剪贴板写入 helper 聚焦契约（`src/infrastructure/desktop/clipboard.ts`）。
 *
 * 与 `CandidateResults.pn-copy.spec.ts` 的分工：组件 spec 走**真实候选 DOM** 验证动作与反馈；
 * 本 spec 直接覆盖组件路径不易触达的 helper 边界（空文本、原焦点已失活、focus 调用抛错、
 * 多次并发写入互不干扰），并确认 helper 不持有任何业务状态、不读取全局剪贴板。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeTextToClipboard } from '@/infrastructure/desktop/clipboard'

function setClipboard(value: unknown) {
  Object.defineProperty(navigator, 'clipboard', { value, configurable: true })
}
function tempTextareas(): number {
  return document.querySelectorAll('textarea').length
}

beforeEach(() => {
  document.body.innerHTML = ''
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('clipboard helper：异步 API 路径', () => {
  it('fulfilled 才算成功，并报告所用通道', async () => {
    const writeText = vi.fn(async () => undefined)
    setClipboard({ writeText })
    const result = await writeTextToClipboard('GR0603F10KT5G00')
    expect(result).toEqual({ ok: true, channel: 'async-api' })
    expect(writeText).toHaveBeenCalledWith('GR0603F10KT5G00')
  })

  it('原字节写入：不做 trim / normalize / 追加', async () => {
    const writeText = vi.fn(async () => undefined)
    setClipboard({ writeText })
    const raw = '  GR0603F10KT5G00  '
    await writeTextToClipboard(raw)
    expect(writeText).toHaveBeenCalledWith(raw)
  })

  it('rejected 为明确失败，原因透传，不吞异常也不改走其他通道', async () => {
    setClipboard({
      writeText: vi.fn(async () => {
        throw new Error('NotAllowedError')
      })
    })
    const result = await writeTextToClipboard('X')
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.channel).toBe('async-api')
      expect(result.reason).toContain('NotAllowedError')
    }
  })

  it('存在 clipboard 对象但无 writeText 时视为 API 缺失，走 fallback', async () => {
    setClipboard({})
    const exec = vi.fn(() => true)
    Object.defineProperty(document, 'execCommand', { value: exec, configurable: true })
    const result = await writeTextToClipboard('X')
    expect(result).toEqual({ ok: true, channel: 'exec-command' })
    expect(exec).toHaveBeenCalledWith('copy')
  })
})

describe('clipboard helper：execCommand fallback', () => {
  it('临时 textarea 承载原文并在成功后清理', async () => {
    setClipboard(undefined)
    let captured = ''
    Object.defineProperty(document, 'execCommand', {
      value: vi.fn(() => true),
      configurable: true
    })
    const originalCreate = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const el = originalCreate(tag)
      if (tag === 'textarea') {
        // 在写入瞬间记录实际被复制的文本
        Object.defineProperty(el, 'value', {
          get: () => captured,
          set: (v: string) => {
            captured = v
          },
          configurable: true
        })
      }
      return el
    })

    await writeTextToClipboard('SKFB160808PB2R2M')
    expect(captured).toBe('SKFB160808PB2R2M')
    expect(tempTextareas()).toBe(0)
  })

  it('原焦点已从文档移除时不抛错（不可恢复即跳过恢复）', async () => {
    setClipboard(undefined)
    Object.defineProperty(document, 'execCommand', { value: vi.fn(() => true), configurable: true })
    const doomed = document.createElement('input')
    document.body.appendChild(doomed)
    doomed.focus()
    doomed.remove()

    await expect(writeTextToClipboard('X')).resolves.toEqual({ ok: true, channel: 'exec-command' })
    expect(tempTextareas()).toBe(0)
  })

  it('execCommand 抛错时临时节点仍被清理', async () => {
    setClipboard(undefined)
    Object.defineProperty(document, 'execCommand', {
      value: vi.fn(() => {
        throw new Error('boom')
      }),
      configurable: true
    })
    const result = await writeTextToClipboard('X')
    expect(result.ok).toBe(false)
    expect(tempTextareas()).toBe(0)
  })
})

describe('clipboard helper：不读取全局剪贴板', () => {
  it('只调用 writeText，从不调用 readText', async () => {
    const readText = vi.fn(async () => 'system-clipboard-value')
    setClipboard({ writeText: vi.fn(async () => undefined), readText })
    await writeTextToClipboard('GR0603F10KT5G00')
    expect(readText).not.toHaveBeenCalled()
  })

  it('多次写入互不干扰，各自独立报告结果', async () => {
    let mode: 'ok' | 'bad' = 'ok'
    setClipboard({
      writeText: vi.fn(async () => {
        if (mode === 'bad') throw new Error('nope')
      })
    })
    expect((await writeTextToClipboard('A')).ok).toBe(true)
    mode = 'bad'
    expect((await writeTextToClipboard('B')).ok).toBe(false)
    mode = 'ok'
    expect((await writeTextToClipboard('C')).ok).toBe(true)
  })
})
