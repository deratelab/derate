import { expect, it } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { ipc, ctl, mountTool, connectSuccess, settle } from './serial-session'

export function payloadHistoryCases(): void {
  it('循环次数与间隔独立接受编辑，清空分别回退到 1 次和 500 ms', async () => {
    const { wrapper, store } = await mountTool()
    store.loopEnabled = true
    await settle()
    const [count, interval] = wrapper.findAllComponents({ name: 'ElInputNumber' })
    count.vm.$emit('update:modelValue', 7)
    interval.vm.$emit('update:modelValue', 50)
    expect([store.loopCount, store.loopInterval]).toEqual([7, 50])
    interval.vm.$emit('update:modelValue', undefined)
    expect([store.loopCount, store.loopInterval]).toEqual([7, 500])
    count.vm.$emit('update:modelValue', undefined)
    expect([store.loopCount, store.loopInterval]).toEqual([1, 500])
    wrapper.unmount()
    await settle()
  })

  it('行尾符计入实际文本和字节，回执使用发送时的输入而非新草稿', async () => {
    const { wrapper, store, vm } = await mountTool()
    await connectSuccess(wrapper, vm)
    for (const [mode, suffix, hex] of [
      ['none', '', 'E6 B5 8B'],
      ['lf', '\n', 'E6 B5 8B 0A'],
      ['cr', '\r', 'E6 B5 8B 0D'],
      ['crlf', '\r\n', 'E6 B5 8B 0D 0A']
    ] as const) {
      store.sendMode = 'ascii'
      store.sendData = '测'
      store.sendLineEnding = mode
      const sending = vm.sendSerialData()
      const call = ctl.sendCalls.at(-1)!
      expect(call).toMatchObject({ data: '测' + suffix, hex: false })
      store.sendMode = 'hex'
      store.sendData = '0xAB CD'
      store.sendLineEnding = 'none'
      call.d.resolve('sent')
      await sending
      expect(store.receivedData.at(-1)).toMatchObject({ text: '测' + suffix, hex })
      expect(store.sendHistory[0]).toEqual({ mode: 'ascii', text: '测', lineEnding: mode })
    }
    expect(store.sentBytes).toBe(16)
    store.sendLineEnding = 'crlf'
    const sendingHex = vm.sendSerialData()
    const hexCall = ctl.sendCalls.at(-1)!
    expect(hexCall).toMatchObject({ data: '0xAB CD', hex: true })
    hexCall.d.resolve('sent')
    await sendingHex
    expect(store.sentBytes).toBe(18)
    expect(store.receivedData.at(-1)).toMatchObject({ text: '0xAB CD', hex: 'AB CD' })
    wrapper.unmount()
    await settle()
  })

  it('校验包含行尾符的 4096 字节边界，循环发送不占用手动历史', async () => {
    const { wrapper, store, vm } = await mountTool()
    await connectSuccess(wrapper, vm)
    store.sendLineEnding = 'crlf'
    store.sendData = 'X'.repeat(4095)
    await vm.sendSerialData()
    expect(ctl.sendCalls).toHaveLength(0)
    expect(store.sendHistory).toHaveLength(0)
    store.sendData = 'X'.repeat(4094)
    const running = vm.startLoopSend()
    const call = ctl.sendCalls[0]
    expect(call.data).toHaveLength(4096)
    expect(call.data.endsWith('\r\n')).toBe(true)
    call.d.resolve('sent')
    await running
    expect(store.sentBytes).toBe(4096)
    expect(store.sendHistory).toHaveLength(0)
    wrapper.unmount()
    await settle()
  })

  it('限制手动发送历史容量，筛选日志时原统计和导出仍使用完整集合', async () => {
    const { wrapper, store } = await mountTool()
    for (let index = 1; index <= 31; index++)
      store.rememberSuccessfulSend({ mode: 'ascii', text: 'AT' + index, lineEnding: 'none' })
    expect(store.sendHistory).toHaveLength(30)
    expect(store.sendHistory[0].text).toBe('AT31')
    expect(store.sendHistory.at(-1)?.text).toBe('AT2')
    store.pushRecord({ direction: 'in', time: '12:00:00.000', text: 'match me', hex: '6D' })
    store.pushRecord({ direction: 'out', time: '12:00:00.001', text: 'TX other', hex: '54' })
    store.receivedBytes = 8
    store.sentBytes = 8
    await wrapper.get('input[aria-label="筛选收发记录"]').setValue('MATCH')
    expect(wrapper.findAll('.record')).toHaveLength(1)
    expect(wrapper.get('.record-body').text()).toBe('match me')
    expect(store.receivedData).toHaveLength(2)
    expect(store.receivedBytes).toBe(8)
    expect(store.sentBytes).toBe(8)
    await wrapper.findAll('button').find((button) => button.text() === '导出日志')!.trigger('click')
    const exported = ipc.invoke.mock.calls.find(([command]) => command === 'save_serial_log')
    expect(JSON.stringify(exported)).toContain('match me')
    expect(JSON.stringify(exported)).toContain('TX other')
    wrapper.unmount()
    await settle()
  })

  it('发送输入框支持方向键上下回溯手动发送历史并在底部恢复原草稿', async () => {
    const { wrapper, store, vm } = await mountTool()
    await connectSuccess(wrapper, vm, 0)
    ctl.readCalls[0].resolve({ text: '', hex: '', overflow: 0 })
    await settle()

    store.sendMode = 'ascii'
    store.sendLineEnding = 'crlf'
    store.sendData = 'AT+VER'
    const send1 = vm.sendSerialData()
    await flushPromises()
    ctl.sendCalls[0].d.resolve('ok')
    await send1

    store.sendMode = 'hex'
    store.sendData = 'AA 55'
    const send2 = vm.sendSerialData()
    await flushPromises()
    ctl.sendCalls[1].d.resolve('ok')
    await send2

    store.sendMode = 'ascii'
    store.sendLineEnding = 'lf'
    store.sendData = 'draft-cmd'
    await settle()

    const input = wrapper.find('.send-input input')
    await input.trigger('keydown', { key: 'ArrowUp' })
    expect(store.sendMode).toBe('hex')
    expect(store.sendData).toBe('AA 55')

    await input.trigger('keydown', { key: 'ArrowUp' })
    expect(store.sendMode).toBe('ascii')
    expect(store.sendLineEnding).toBe('crlf')
    expect(store.sendData).toBe('AT+VER')

    // 已达最早历史，继续上移停留在最早一条
    await input.trigger('keydown', { key: 'ArrowUp' })
    expect(store.sendData).toBe('AT+VER')

    await input.trigger('keydown', { key: 'ArrowDown' })
    expect(store.sendMode).toBe('hex')
    expect(store.sendData).toBe('AA 55')

    // 下移退出历史，恢复进入历史前的草稿与行尾符
    await input.trigger('keydown', { key: 'ArrowDown' })
    expect(store.sendMode).toBe('ascii')
    expect(store.sendLineEnding).toBe('lf')
    expect(store.sendData).toBe('draft-cmd')

    wrapper.unmount()
    await settle()
  })
}
