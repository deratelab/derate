import { expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  deferred,
  ctl,
  mark,
  seqOf,
  countOf,
  type ToolVm,
  mountTool,
  connectSuccess,
  fireDataEvent,
  settle
} from './serial-session'

export function connectionLifetimeCases(): void {
  it('open 在 unmount 之后 resolve：不发布连接/成功提示，不注册监听，并在同序列补偿 close', async () => {
    const successSpy = vi.spyOn(ElMessage, 'success')
    const { wrapper, vm } = await mountTool()

    vm.connectPort()
    await flushPromises()
    expect(ctl.openCalls.length).toBe(1)

    wrapper.unmount()
    await flushPromises()

    // open 在卸载后才完成：不得发布成功，不得注册监听
    ctl.openCalls[0].d.resolve('串口 COM6 已打开')
    await settle()

    expect(successSpy, '失效会话不得 toast 成功').not.toHaveBeenCalled()
    expect(ctl.listenRegs.length, '失效会话不得注册监听').toBe(0)
    expect(ctl.activeListeners.size, '无遗留监听').toBe(0)
    expect(ctl.closeCalls, '迟到 open 必须补偿关闭这次连接').toBe(1)
    expect(
      seqOf('invoke:close_serial_port') > seqOf('resolve:open_serial_port'),
      '补偿 close 必须发生在 open resolve 之后（不是卸载时对空连接的无条件 close）'
    ).toBe(true)
  })

  it('data 注册成功而 error 注册失败：清理已取得句柄并释放本会话连接，不留“已连接”假象', async () => {
    const errorSpy = vi.spyOn(ElMessage, 'error')
    const { wrapper, vm } = await mountTool()

    vm.connectPort()
    await flushPromises()
    ctl.openCalls[0].d.resolve('串口 COM6 已打开')
    await flushPromises()

    const dataReg = ctl.listenRegs.find((r) => r.event === 'serial-data')
    expect(dataReg, 'data 监听已发起').toBeTruthy()
    dataReg!.d.resolve(() => {
      dataReg!.unsubscribed = true
      ctl.activeListeners.delete(dataReg!.id)
      mark('unlisten:serial-data')
    })
    await flushPromises()

    const errReg = ctl.listenRegs.find((r) => r.event === 'serial-error')
    expect(errReg, 'error 监听已发起').toBeTruthy()
    errReg!.d.reject(new Error('listen serial-error failed'))
    await settle()

    expect(dataReg!.unsubscribed, 'data 句柄必须被释放').toBe(true)
    expect(ctl.activeListeners.size, '不得遗留 active 监听').toBe(0)
    expect(ctl.closeCalls, '注册失败必须释放本会话连接').toBe(1)
    expect((wrapper.vm as unknown as ToolVm).isConnected, '失败后 UI 不得停留在“已连接”').toBe(false)
    expect(errorSpy, '应提示失败').toHaveBeenCalled()

    wrapper.unmount()
    await settle()
    expect(ctl.closeCalls, '已释放后卸载不得重复关闭别人的连接').toBe(1)
  })

  it('data listen 迟到 resolve：取消函数立即执行且恰好一次，且不再继续注册 error', async () => {
    const { wrapper, vm } = await mountTool()

    vm.connectPort()
    await flushPromises()
    ctl.openCalls[0].d.resolve('串口 COM6 已打开')
    await flushPromises()
    const dataReg = ctl.listenRegs.find((r) => r.event === 'serial-data')
    expect(dataReg, 'data 监听已发起').toBeTruthy()

    // 卸载时 data 监听尚未 resolve
    wrapper.unmount()
    await flushPromises()

    dataReg!.d.resolve(() => {
      dataReg!.unsubscribed = true
      ctl.activeListeners.delete(dataReg!.id)
      mark('unlisten:serial-data')
    })
    await settle()

    expect(dataReg!.unsubscribed, '迟到 data 句柄立即释放').toBe(true)
    expect(countOf('unlisten:serial-data'), 'data 释放恰好一次').toBe(1)
    expect(ctl.activeListeners.size, 'active listener = 0').toBe(0)
    expect(
      ctl.listenRegs.filter((r) => r.event === 'serial-error').length,
      '失效会话不得继续注册 error 监听'
    ).toBe(0)
  })

  it('error listen 迟到 resolve：卸载释放 data，迟到 error 句柄立即释放且各恰好一次', async () => {
    const { wrapper, vm } = await mountTool()

    vm.connectPort()
    await flushPromises()
    ctl.openCalls[0].d.resolve('串口 COM6 已打开')
    await flushPromises()

    const dataReg = ctl.listenRegs.find((r) => r.event === 'serial-data')
    expect(dataReg, 'data 监听已发起').toBeTruthy()
    dataReg!.d.resolve(() => {
      dataReg!.unsubscribed = true
      ctl.activeListeners.delete(dataReg!.id)
      mark('unlisten:serial-data')
    })
    await flushPromises()

    const errReg = ctl.listenRegs.find((r) => r.event === 'serial-error')
    expect(errReg, 'error 监听已发起').toBeTruthy()

    // 卸载时 error 监听尚未 resolve
    wrapper.unmount()
    await flushPromises()

    errReg!.d.resolve(() => {
      errReg!.unsubscribed = true
      ctl.activeListeners.delete(errReg!.id)
      mark('unlisten:serial-error')
    })
    await settle()

    expect(dataReg!.unsubscribed, '卸载释放 data').toBe(true)
    expect(errReg!.unsubscribed, '迟到 error 立即释放').toBe(true)
    expect(countOf('unlisten:serial-data'), 'data 释放恰好一次').toBe(1)
    expect(countOf('unlisten:serial-error'), 'error 释放恰好一次').toBe(1)
    expect(ctl.activeListeners.size, 'active listener = 0').toBe(0)
  })

  it('快速 remount A→B：旧 cleanup 完成前 B 不 open，旧 close 不误关新连接', async () => {
    const a = await mountTool()
    a.vm.connectPort()
    await flushPromises()
    expect(ctl.openCalls.length, 'A 的 open 已发起').toBe(1)

    a.wrapper.unmount()
    await flushPromises()
    const b = await mountTool()
    b.vm.connectPort()
    await flushPromises()
    expect(ctl.openCalls.length, 'A 未完成前 B 不得发起第二个 open').toBe(1)

    ctl.openCalls[0].d.resolve('open A')
    await settle()
    expect(ctl.openCalls.length, 'A 完成后 B 的 open 才发起').toBe(2)
    expect(ctl.closeCalls, 'A 迟到 open 补偿 close 恰好一次').toBe(1)
    expect(seqOf('invoke:close_serial_port'), 'close 在 A open resolve 之后').toBeGreaterThan(
      seqOf('resolve:open_serial_port')
    )
    expect(seqOf('invoke:open_serial_port', 2), 'B open 在 A 补偿 close 之后').toBeGreaterThan(
      seqOf('invoke:close_serial_port')
    )

    ctl.openCalls[1].d.resolve('open B')
    await flushPromises()
    const dataRegs = ctl.listenRegs.filter((r) => r.event === 'serial-data')
    expect(dataRegs.length, '只有 B 注册 data 监听（A 失效不注册）').toBe(1)
    dataRegs[0].d.resolve(() => {
      dataRegs[0].unsubscribed = true
      ctl.activeListeners.delete(dataRegs[0].id)
      mark('unlisten:serial-data')
    })
    await flushPromises()
    const errReg = ctl.listenRegs.find((r) => r.event === 'serial-error')
    expect(errReg, 'B 注册 error 监听').toBeTruthy()
    errReg!.d.resolve(() => {
      errReg!.unsubscribed = true
      ctl.activeListeners.delete(errReg!.id)
      mark('unlisten:serial-error')
    })
    await settle()

    expect((b.wrapper.vm as unknown as ToolVm).isConnected, 'B 连接成功').toBe(true)
    expect(ctl.closeCalls, '旧 close 未误关 B 的新连接').toBe(1)
    expect(ctl.activeListeners.size, 'B 两个监听 active').toBe(2)

    b.wrapper.unmount()
    await settle()
  })

  it('pending read/drain 在卸载后完成：不写 store、不 toast', async () => {
    const errorSpy = vi.spyOn(ElMessage, 'error')
    const { wrapper, store, vm } = await mountTool()
    await connectSuccess(wrapper, vm)

    fireDataEvent()
    await flushPromises()
    expect(ctl.readCalls.length, 'drain 已发起 read').toBe(1)
    const recordsBefore = store.receivedData.length
    const bytesBefore = store.receivedBytes

    wrapper.unmount()
    await flushPromises()

    ctl.readCalls[0].resolve({ text: 'hello', hex: '68 65 6C 6C 6F', overflow: 0 })
    await settle()

    expect(store.receivedData.length, '失效会话不得写记录').toBe(recordsBefore)
    expect(store.receivedBytes, '失效会话不得累加接收字节').toBe(bytesBefore)
    expect(errorSpy, '失效会话不得 toast').not.toHaveBeenCalled()
  })

  it('pending send 在卸载后完成：不写记录/统计、不 toast', async () => {
    const errorSpy = vi.spyOn(ElMessage, 'error')
    const { wrapper, store, vm } = await mountTool()
    await connectSuccess(wrapper, vm)

    store.sendData = 'hi'
    await flushPromises()
    vm.sendSerialData()
    await flushPromises()
    expect(ctl.sendCalls.length, 'send 已发起').toBe(1)

    wrapper.unmount()
    await flushPromises()

    ctl.sendCalls[0].d.resolve('已发送 2 字节')
    await settle()

    expect(store.sentBytes, '失效会话不得累加发送字节').toBe(0)
    expect(store.receivedData.filter((r) => r.direction === 'out').length, '失效会话不得写发送记录').toBe(0)
    expect(errorSpy, '失效会话不得 toast').not.toHaveBeenCalled()
  })

  it('循环发送 continuation 在卸载后完成：不再调度、不写记录', async () => {
    const { wrapper, store, vm } = await mountTool()
    await connectSuccess(wrapper, vm)

    store.sendData = 'hi'
    store.loopCount = 3
    store.loopInterval = 50
    vm.startLoopSend()
    await flushPromises()
    expect(ctl.sendCalls.length, '循环首步已发送').toBe(1)

    wrapper.unmount()
    await flushPromises()

    ctl.sendCalls[0].d.resolve('已发送 2 字节')
    await settle(6)
    // 真实推进时间超过 loopInterval：卸载后不得再调度下一次发送（不以“未推进 timer”充当证据）
    await new Promise((r) => setTimeout(r, 180))
    await settle(3)

    expect(ctl.sendCalls.length, '卸载后循环不得继续调度下一次发送').toBe(1)
    expect(store.sentBytes, '失效会话不得累加发送字节').toBe(0)
  })

  it('循环发送中关闭确认框在卸载后才确认：不再重复 close、不 toast “已断开”', async () => {
    const infoSpy = vi.spyOn(ElMessage, 'info')
    const confirmDeferred = deferred<void>()
    const confirmSpy = vi.spyOn(ElMessageBox, 'confirm').mockReturnValue(confirmDeferred.promise as never)

    const { wrapper, store, vm } = await mountTool()
    await connectSuccess(wrapper, vm)
    expect(ctl.closeCalls, '连接阶段不 close').toBe(0)

    store.sendData = 'hi'
    store.loopCount = 3
    store.loopInterval = 50
    void vm.startLoopSend()
    await flushPromises()

    vm.disconnectPort()
    await flushPromises()
    expect(confirmSpy, '循环发送运行中关闭必须弹出确认框').toHaveBeenCalledTimes(1)

    // 确认框未决时卸载
    wrapper.unmount()
    await settle()
    expect(ctl.closeCalls, '卸载释放本会话连接恰好一次').toBe(1)

    // 卸载后确认框才 resolve → 不得再次 close、不得 toast
    confirmDeferred.resolve()
    await settle()
    expect(ctl.closeCalls, '迟到确认不得再次 close').toBe(1)
    expect(infoSpy, '失效会话不得 toast 断开提示').not.toHaveBeenCalled()
  })

  it('同实例重复 connect 单飞：pending 期间拒绝重复操作，只排一次 open', async () => {
    const { wrapper, vm } = await mountTool()

    vm.connectPort()
    await flushPromises()
    vm.connectPort()
    vm.connectPort()
    await flushPromises()

    expect(ctl.openCalls.length, 'pending 期间重复 connect 不得排多个 open').toBe(1)

    ctl.openCalls[0].d.resolve('串口 COM6 已打开')
    await settle()
    expect(ctl.openCalls.length, '完成后仍只有一次 open').toBe(1)

    wrapper.unmount()
    await settle()
  })
}
