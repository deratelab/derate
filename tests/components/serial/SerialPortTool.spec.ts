// @vitest-environment jsdom
// 真实串口会话协调器与 store，只模拟 Tauri IPC 和浏览器缺失的 API。
import { describe, expect, it, vi } from 'vitest'
import { setLocale } from '@/composables/useLocale'
import { flushPromises } from '@vue/test-utils'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  ctl,
  ipcCtl,
  deferred,
  seqOf,
  installIpc,
  type ToolVm,
  mountTool,
  connectSuccess,
  fireDataEvent,
  settle
} from './serial-port/serial-session'
import { connectionLifetimeCases } from './serial-port/connection-lifetime'
import { payloadHistoryCases } from './serial-port/payload-history'

describe('connection-lifetime', connectionLifetimeCases)
describe('payload-history', payloadHistoryCases)

describe('disconnect', () => {
  /** 真实 UI 语义：用户在关闭确认框点「关闭」。 */
  const confirmOnce = () => vi.spyOn(ElMessageBox, 'confirm').mockReturnValue(Promise.resolve() as never)

  it('显式断开使 pending read 失效：不写记录/字节、状态为未连接', async () => {
    confirmOnce()
    const { wrapper, store, vm } = await mountTool()
    await connectSuccess(wrapper, vm)
    expect(ctl.readCalls.length, '连接后 drain 已发起 read').toBe(1)
    const pending = ctl.readCalls[0]
    const recBefore = store.receivedData.length
    const bytesBefore = store.receivedBytes

    await vm.disconnectPort()
    await settle()
    expect(vm.isConnected, '断开后未连接').toBe(false)

    pending.resolve({ text: 'stale', hex: '73 74 61 6C 65', overflow: 0 })
    await settle()
    expect(store.receivedData.length, '失效会话不得写记录').toBe(recBefore)
    expect(store.receivedBytes, '失效会话不得累加接收字节').toBe(bytesBefore)
    wrapper.unmount()
    await settle()
  })

  it('显式断开使已捕获 data/error callback 失效：不再触发 read、不 toast', async () => {
    confirmOnce()
    const errorSpy = vi.spyOn(ElMessage, 'error')
    const { wrapper, vm } = await mountTool()
    const { dataReg, errReg } = await connectSuccess(wrapper, vm)
    ctl.readCalls[0].resolve({ text: '', hex: '', overflow: 0 })
    await settle()

    await vm.disconnectPort()
    await settle()
    const before = ctl.readCalls.length
    dataReg.handler({ payload: dataReg.sessionId })
    errReg.handler({ payload: [errReg.sessionId, 'late boom'] })
    await settle()
    expect(ctl.readCalls.length, '失效 callback 不得再发起 read').toBe(before)
    expect(errorSpy, '失效 error callback 不得 toast').not.toHaveBeenCalled()
    wrapper.unmount()
    for (const read of ctl.readCalls) read.resolve({ text: '', hex: '', overflow: 0 })
    await settle()
  })

  it('显式断开使 pending send 失效：不写发送记录/字节', async () => {
    confirmOnce()
    const { wrapper, store, vm } = await mountTool()
    await connectSuccess(wrapper, vm)
    store.sendData = 'hi'
    await flushPromises()
    vm.sendSerialData()
    await flushPromises()
    expect(ctl.sendCalls.length, 'send 已发起').toBe(1)

    await vm.disconnectPort()
    await settle()
    ctl.sendCalls[0].d.resolve('已发送 2 字节')
    await settle()
    expect(store.sentBytes, '失效会话不得累加发送字节').toBe(0)
    expect(store.receivedData.filter((r) => r.direction === 'out').length, '失效会话不得写发送记录').toBe(0)
    wrapper.unmount()
    await settle()
  })

  it('同实例 断开→重连：新资格生效、旧结果不污染、store/config 保留', async () => {
    confirmOnce()
    const { wrapper, store, vm } = await mountTool()
    await connectSuccess(wrapper, vm, 0)
    ctl.readCalls[0].resolve({ text: 'first', hex: '66 69 72 73 74', overflow: 0 })
    await settle()
    const recAfterFirst = store.receivedData.length
    expect(recAfterFirst, '首轮收到 1 条').toBe(1)

    await vm.disconnectPort()
    await settle()
    expect(vm.isConnected, '断开后未连接').toBe(false)
    expect(store.receivedData.length, '断开保留记录 owner').toBe(recAfterFirst)
    expect(store.portConfig.port, '断开保留 config').toBe('COM6')
    expect(ctl.closeCalls, '断开成功关闭一次').toBe(1)

    await connectSuccess(wrapper, vm, 1)
    expect(ctl.openCalls.length, '重连发起第二次 open').toBe(2)
    expect(ctl.readCalls.length, '重连后新会话 drain 发起第二次 read').toBe(2)

    wrapper.unmount()
    ctl.readCalls[1].resolve({ text: 'late', hex: '6C 61 74 65', overflow: 0 })
    await settle()
    expect(store.receivedData.length, '失效会话不得写入迟到数据').toBe(recAfterFirst)
  })

  it('显式断开使 pending open 失效：迟到 open 补偿 close、不发布监听/成功提示', async () => {
    confirmOnce()
    const successSpy = vi.spyOn(ElMessage, 'success')
    const { wrapper, vm } = await mountTool()
    vm.connectPort()
    await flushPromises()
    expect(ctl.openCalls.length, 'open 已发起').toBe(1)

    // 真实交错：用户在 open 未决时点关闭。断开会串行等待该 open（不交错），
    // 故这里先发起 disconnect（不 await），再让迟到的 open 完成。
    const disconnecting = vm.disconnectPort()
    await flushPromises()
    ctl.openCalls[0].d.resolve('串口 COM6 已打开')
    await settle()
    await disconnecting

    expect((wrapper.vm as unknown as ToolVm).isConnected).toBe(false)
    expect(successSpy, '失效会话不得 toast 成功').not.toHaveBeenCalled()
    expect(ctl.listenRegs.length, '失效会话不得注册监听').toBe(0)
    expect(ctl.closeCalls, '迟到 open 补偿关闭一次').toBe(1)
    expect(seqOf('invoke:close_serial_port'), '补偿 close 在 open resolve 之后').toBeGreaterThan(
      seqOf('resolve:open_serial_port')
    )
    wrapper.unmount()
    await settle()
  })

  it('native close 拒绝：不伪报已断开、保留恰好一条诊断、状态一致且可重试', async () => {
    confirmOnce()
    const infoSpy = vi.spyOn(ElMessage, 'info')
    const errorSpy = vi.spyOn(ElMessage, 'error')
    const { wrapper, vm } = await mountTool()
    await connectSuccess(wrapper, vm)

    installIpc({ closeImpl: () => Promise.reject(new Error('CLOSE_TRANSPORT_FAILED')) })
    await vm.disconnectPort()
    await settle()

    expect(infoSpy.mock.calls.some((c) => String(c[0]).includes('已断开')), '不得伪报已断开').toBe(false)
    expect(errorSpy, '应保留恰好一条 close 失败诊断').toHaveBeenCalledTimes(1)
    expect(vm.isConnected, 'close 失败保持真实连接态').toBe(true)
    expect(ctl.closeCalls, '尝试关闭一次').toBe(1)

    // 恢复：失败后可重试并成功
    installIpc()
    await vm.disconnectPort()
    await settle()
    expect(vm.isConnected, '重试成功后未连接').toBe(false)
    expect(infoSpy.mock.calls.some((c) => String(c[0]).includes('已断开')), '成功后才提示已断开').toBe(true)
    expect(errorSpy, '重试成功不再新增诊断').toHaveBeenCalledTimes(1)
    wrapper.unmount()
    await settle()
  })

  it('监听取消函数抛错/异步拒绝：保留诊断且仍恰好调用一次', async () => {
    confirmOnce()
    const cerr = vi.spyOn(console, 'error').mockImplementation(() => {})
    let dataCalls = 0
    let errorCalls = 0
    const { wrapper, vm } = await mountTool()
    await connectSuccess(wrapper, vm, 0, {
      data: () => {
        dataCalls += 1
        throw new Error('UNLISTEN_SYNC_FAIL')
      },
      error: (() => {
        errorCalls += 1
        return Promise.reject(new Error('UNLISTEN_ASYNC_FAIL'))
      }) as unknown as () => void
    })

    await vm.disconnectPort()
    await settle()

    expect(dataCalls, '同步抛错的取消函数仍恰好调用一次').toBe(1)
    expect(errorCalls, '异步拒绝的取消函数仍恰好调用一次').toBe(1)
    expect(cerr.mock.calls.length, '释放失败必须保留诊断（不静默吞掉）').toBeGreaterThanOrEqual(2)
    wrapper.unmount()
    await settle()
  })

  it('迟到 open 补偿 close 失败：保留补偿归属并在同队列重试，后续新会话可开且不被误关', async () => {
    const cerr = vi.spyOn(console, 'error').mockImplementation(() => {})
    let closeSeq = 0
    installIpc({
      closeImpl: () => {
        closeSeq += 1
        return closeSeq === 1
          ? Promise.reject(new Error('COMPENSATE_CLOSE_FAIL'))
          : Promise.resolve('串口已关闭')
      }
    })

    const a = await mountTool()
    a.vm.connectPort()
    await flushPromises()
    expect(ctl.openCalls.length, 'A open 已发起').toBe(1)
    a.wrapper.unmount()
    await flushPromises()

    ctl.openCalls[0].d.resolve('open A')
    await settle()
    expect(closeSeq, '补偿失败后在同队列重试（两次尝试）').toBe(2)
    expect(ctl.closeCalls, '共两次 close 调用').toBe(2)
    expect(cerr.mock.calls.length, '补偿失败保留诊断').toBeGreaterThanOrEqual(1)

    // 队列不被毒化：新会话可 open，且不被 A 的 cleanup 误关
    const b = await mountTool()
    b.vm.connectPort()
    await flushPromises()
    expect(ctl.openCalls.length, '队列恢复后新会话可 open').toBe(2)
    ctl.openCalls[1].d.resolve('open B')
    await settle()
    const dataRegs = ctl.listenRegs.filter((r) => r.event === 'serial-data')
    expect(dataRegs.length, 'B 注册 data 监听').toBe(1)
    dataRegs[0].handled = true
    dataRegs[0].d.resolve(() => {
      dataRegs[0].unsubscribed = true
      ctl.activeListeners.delete(dataRegs[0].id)
    })
    await flushPromises()
    const errReg = ctl.listenRegs.find((r) => r.event === 'serial-error' && !r.handled)
    expect(errReg, 'B 注册 error 监听').toBeTruthy()
    errReg!.d.resolve(() => {
      errReg!.unsubscribed = true
      ctl.activeListeners.delete(errReg!.id)
    })
    await settle()
    expect((b.wrapper.vm as unknown as ToolVm).isConnected, 'B 连接成功').toBe(true)
    expect(ctl.closeCalls, 'A 的 cleanup 未误关 B').toBe(2)

    b.wrapper.unmount()
    await settle()
    expect(ctl.closeCalls, 'B 卸载关闭一次').toBe(3)
  })

  it('data 监听注册失败：释放本会话连接、状态不为已连接、保留诊断', async () => {
    const errorSpy = vi.spyOn(ElMessage, 'error')
    installIpc({ listenFail: new Set(['serial-data']) })
    const { wrapper, vm } = await mountTool()
    vm.connectPort()
    await flushPromises()
    ctl.openCalls[0].d.resolve('串口 COM6 已打开')
    await settle()

    expect(ctl.listenRegs.length, 'data 注册失败不产生句柄').toBe(0)
    expect(ctl.closeCalls, '注册失败释放本会话连接').toBe(1)
    expect(vm.isConnected, '不得停留在已连接').toBe(false)
    expect(errorSpy, '保留诊断').toHaveBeenCalled()
    wrapper.unmount()
    await settle()
    expect(ctl.closeCalls, '已释放后卸载不重复关闭').toBe(1)
  })

  it('open 拒绝后可重试：错误诊断 + 单飞释放 + 再次连接成功', async () => {
    const errorSpy = vi.spyOn(ElMessage, 'error')
    const { wrapper, vm } = await mountTool()
    vm.connectPort()
    await flushPromises()
    ctl.openCalls[0].d.reject(new Error('OPEN_FAIL'))
    await settle()
    expect(errorSpy, 'open 失败保留诊断').toHaveBeenCalled()
    expect(vm.isConnected, '失败后不连接').toBe(false)

    await connectSuccess(wrapper, vm, 1)
    expect(ctl.openCalls.length, '重试发起第二次 open').toBe(2)
    wrapper.unmount()
    await settle()
  })

  it('空闲连接直接关闭串口不弹确认框；仅循环发送运行中弹窗确认且支持取消', async () => {
    const confirmSpy = vi.spyOn(ElMessageBox, 'confirm')
    const { wrapper, store, vm } = await mountTool()
    await connectSuccess(wrapper, vm, 0)
    ctl.readCalls[0].resolve({ text: '', hex: '', overflow: 0 })
    await settle()

    await vm.disconnectPort()
    await settle()
    expect(confirmSpy, '未循环发送时直接关闭不弹确认框').not.toHaveBeenCalled()
    expect(vm.isConnected).toBe(false)
    expect(ctl.closeCalls).toBe(1)

    await connectSuccess(wrapper, vm, 1)
    ctl.readCalls[1].resolve({ text: '', hex: '', overflow: 0 })
    await settle()
    store.sendData = 'hi'
    store.loopCount = 3
    store.loopInterval = 50
    void vm.startLoopSend()
    await flushPromises()

    confirmSpy.mockRejectedValueOnce('cancel')
    await vm.disconnectPort()
    await settle()
    expect(confirmSpy, '循环发送运行中关闭必须弹窗确认').toHaveBeenCalledTimes(1)
    expect(vm.isConnected, '取消确认后保持连接').toBe(true)
    expect(ctl.closeCalls).toBe(1)

    confirmSpy.mockResolvedValueOnce('confirm' as never)
    await vm.disconnectPort()
    await settle()
    expect(confirmSpy).toHaveBeenCalledTimes(2)
    expect(vm.isConnected, '确认后停止循环并关闭串口').toBe(false)
    expect(ctl.closeCalls).toBe(2)

    wrapper.unmount()
    await settle()
  })
})

describe('release-failures', () => {
  describe('串口异常资源释放', () => {
    it.each(['event', 'read'] as const)('%s failure releases the native owner and listeners before reconnecting', async kind => {
      const { wrapper, vm } = await mountTool()
      const { errReg } = await connectSuccess(wrapper, vm)
      if (kind === 'event') errReg.handler({ payload: [errReg.sessionId, 'device removed'] })
      else {
        expect(ctl.readCalls.length).toBeGreaterThan(0)
        ctl.readCalls[0].reject(new Error('read failed'))
      }
      await settle()
      expect(vm.isConnected).toBe(false)
      expect(ctl.closeCalls).toBe(1)
      expect(ctl.activeListeners.size).toBe(0)
      const reads = ctl.readCalls.length
      errReg.handler({ payload: [errReg.sessionId, 'late error'] })
      fireDataEvent()
      await settle()
      expect(ctl.readCalls).toHaveLength(reads)
      expect(ctl.closeCalls).toBe(1)
      await connectSuccess(wrapper, vm, 1)
      wrapper.unmount()
      await settle()
      expect(ctl.closeCalls).toBe(2)
    })

    it('treats only the stable native not-open code as an already closed owner', async () => {
      const { wrapper, vm } = await mountTool()
      const { errReg } = await connectSuccess(wrapper, vm)
      ipcCtl.closeImpl = () => Promise.reject('serial-not-open')
      errReg.handler({ payload: [errReg.sessionId, 'device removed'] })
      await settle()
      expect(vm.isConnected).toBe(false)
      expect(ctl.activeListeners.size).toBe(0)
      wrapper.unmount()
      await settle()
    })

    it('retains an explicit close action when releasing an errored connection fails', async () => {
      const { wrapper, vm } = await mountTool()
      const { errReg } = await connectSuccess(wrapper, vm)
      ipcCtl.closeImpl = () => Promise.reject(new Error('CLOSE_FAIL'))
      errReg.handler({ payload: [errReg.sessionId, 'device removed'] })
      await settle()
      expect(vm.isConnected).toBe(true)
      expect(ctl.activeListeners.size).toBe(0)
      ipcCtl.closeImpl = () => Promise.resolve('closed')
      await vm.disconnectPort()
      await settle()
      expect(vm.isConnected).toBe(false)
      wrapper.unmount()
      await settle()
    })
  })

  it('close 失败不得恢复旧 read/callback 的发布资格，仍可重试关闭', async () => {
    vi.spyOn(ElMessageBox, 'confirm').mockReturnValue(Promise.resolve() as never)
    vi.spyOn(ElMessage, 'error')
    const { wrapper, store, vm } = await mountTool()
    const { dataReg } = await connectSuccess(wrapper, vm)
    const pending = ctl.readCalls[0]
    installIpc({ closeImpl: () => Promise.reject(new Error('CLOSE_FAIL')) })
    await vm.disconnectPort()
    await settle()
    pending.resolve({ text: 'late', hex: '6C 61 74 65', overflow: 0 })
    await settle()
    const observed = { records: store.receivedData.length, bytes: store.receivedBytes }
    const before = ctl.readCalls.length
    dataReg.handler({ payload: dataReg.sessionId })
    await settle()
    const after = ctl.readCalls.length
    installIpc()
    await vm.disconnectPort()
    const disconnected = !vm.isConnected
    wrapper.unmount()
    for (const read of ctl.readCalls) read.resolve({ text: '', hex: '', overflow: 0 })
    await settle()
    expect(observed).toEqual({ records: 0, bytes: 0 })
    expect(after).toBe(before)
    expect(disconnected).toBe(true)
  })
  it('旧会话补偿与卸载 close 均失败时，新会话不得绕过释放直接 open', async () => {
    const cerr = vi.spyOn(console, 'error').mockImplementation(() => {})
    installIpc({ closeImpl: () => Promise.reject(new Error('CLOSE_FAIL')) })
    const a = await mountTool()
    a.vm.connectPort()
    await flushPromises()
    a.wrapper.unmount()
    ctl.openCalls[0].d.resolve('open A')
    await settle()
    const b = await mountTool()
    b.vm.connectPort()
    await settle()
    const observed = ctl.openCalls.length
    installIpc()
    await connectSuccess(b.wrapper, b.vm, 1)
    expect(b.vm.isConnected, '旧连接成功释放后新会话可重试').toBe(true)
    b.wrapper.unmount()
    for (const op of ctl.openCalls.slice(1)) op.d.resolve('open B')
    await settle()
    expect(cerr).toHaveBeenCalled()
    expect(observed).toBe(1)
  })
  it('等旧 owner 释放期间卸载的新会话不得在 await 后 open', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    installIpc({ closeImpl: () => Promise.reject(new Error('CLOSE_FAIL')) })
    const a = await mountTool()
    a.vm.connectPort()
    await flushPromises()
    a.wrapper.unmount()
    ctl.openCalls[0].d.resolve('open A')
    await settle()
    const release = deferred<string>()
    installIpc({ closeImpl: () => release.promise })
    const b = await mountTool()
    b.vm.connectPort()
    await settle()
    b.wrapper.unmount()
    release.resolve('closed A')
    await settle()
    const observed = ctl.openCalls.length
    for (const op of ctl.openCalls.slice(1)) op.d.resolve('late B')
    await settle()
    expect(observed, '释放 await 后再次核对资格，失效 B 不 open').toBe(1)
  })

  it('监听注册与补偿 close 同时失败，不把占用端口藏在未连接 UI 后', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(ElMessageBox, 'confirm').mockReturnValue(Promise.resolve() as never)
    const errors = vi.spyOn(ElMessage, 'error')
    installIpc({ listenFail: new Set(['serial-error']), closeImpl: () => Promise.reject(new Error('CLOSE_FAIL')) })
    const { wrapper, vm } = await mountTool()
    vm.connectPort()
    await flushPromises()
    ctl.openCalls[0].d.resolve('open')
    await settle()
    const oldData = ctl.listenRegs.find((reg) => reg.event === 'serial-data')
    expect(oldData, 'data 注册必须先完成，才触发 error 注册拒绝及补偿').toBeDefined()
    oldData!.d.resolve(() => {
      oldData!.unsubscribed = true
      ctl.activeListeners.delete(oldData!.id)
    })
    await settle()
    const compensated = ctl.closeCalls
    const connected = vm.isConnected
    const closeDiagnostic = errors.mock.calls.some(([message]) => String(message) === '关闭串口失败：请检查连接后重试')
    const readsBefore = ctl.readCalls.length
    oldData?.handler({ payload: oldData.sessionId })
    await settle()
    const readsAfter = ctl.readCalls.length
    installIpc()
    await vm.disconnectPort()
    wrapper.unmount()
    for (const read of ctl.readCalls) read.resolve({ text: '', hex: '', overflow: 0 })
    await settle()
    expect(compensated, '原生补偿 close 确实执行失败').toBe(1)
    expect(connected, '补偿释放未成功，必须保留关闭/重试入口').toBe(true)
    expect(closeDiagnostic, '用户能看到 close 失败实证').toBe(true)
    expect(readsAfter, '监听失败后旧 callback 无资格').toBe(readsBefore)
  })
})

it('switches an active serial session to English without resetting settings or payload', async () => {
  const { wrapper, store, vm } = await mountTool()
  try {
    setLocale('zh-CN')
    await connectSuccess(wrapper, vm)
    const config = { ...store.portConfig }
    store.sendData = 'AT'
    await flushPromises()
    expect(wrapper.text()).toContain('串口配置')
    setLocale('en-US')
    await flushPromises()
    expect(wrapper.text()).toContain('Serial configuration')
    expect(wrapper.text()).toContain('Connected')
    expect(wrapper.text()).toContain('Close port')
    expect(store.portConfig).toEqual(config)
    expect(store.sendData).toBe('AT')
    expect(vm.isConnected).toBe(true)
    const warning = vi.spyOn(ElMessage, 'warning')
    store.loopCount = 0
    await vm.startLoopSend()
    expect(warning).toHaveBeenCalledWith('Repeat count must be an integer from 1 to 9999')
    setLocale('zh-CN')
    await flushPromises()
    expect(wrapper.text()).toContain('串口配置')
  } finally {
    setLocale('zh-CN')
    wrapper.unmount()
    for (const read of ctl.readCalls) read.resolve({ text: '', hex: '', overflow: 0 })
    await settle()
  }
})


describe('native serial failure presentation', () => {
  const privatePath = '/private/device/secret-port'
  it('localizes a scan rejection at the latest locale without leaking transport detail', async () => {
    const { wrapper, vm } = await mountTool()
    const warning = vi.spyOn(ElMessage, 'warning')
    const pending = deferred<unknown[]>()
    ipcCtl.scanImpl = () => pending.promise
    try {
      setLocale('zh-CN')
      const scan = vm.scanPorts()
      setLocale('en-US')
      pending.reject('serial-device-unavailable')
      await scan
      expect(warning).toHaveBeenLastCalledWith('Port scan failed: Device unavailable. Check the connection and whether another app is using the port.')
      setLocale('zh-CN')
      ipcCtl.scanImpl = () => Promise.reject(new Error(privatePath))
      await vm.scanPorts()
      expect(warning).toHaveBeenLastCalledWith('扫描串口失败：请检查连接后重试')
    } finally {
      wrapper.unmount()
      setLocale('zh-CN')
      await settle()
    }
  })

  it('localizes open and close codes, retains the close retry and suppresses raw details', async () => {
    const { wrapper, vm } = await mountTool()
    const error = vi.spyOn(ElMessage, 'error')
    try {
      setLocale('en-US')
      void vm.connectPort()
      await settle()
      ctl.openCalls[0].d.reject('serial-device-busy')
      await settle()
      expect(error).toHaveBeenLastCalledWith('Failed to open port: Port is busy. Close other apps using it and retry.')
      await connectSuccess(wrapper, vm, 1)
      ipcCtl.closeImpl = () => Promise.reject(new Error('serial-task-failed'))
      await vm.disconnectPort()
      expect(vm.isConnected).toBe(true)
      expect(error).toHaveBeenLastCalledWith('Failed to close port: Background task failed. Retry the operation.')
      ipcCtl.closeImpl = () => Promise.reject({ path: privatePath })
      setLocale('zh-CN')
      await vm.disconnectPort()
      expect(vm.isConnected).toBe(true)
      expect(error).toHaveBeenLastCalledWith('关闭串口失败：请检查连接后重试')
      ipcCtl.closeImpl = () => Promise.reject(new Error('serial-not-open'))
      await vm.disconnectPort()
      expect(vm.isConnected).toBe(false)
      expect(error).toHaveBeenCalledTimes(3)
    } finally {
      wrapper.unmount()
      setLocale('zh-CN')
      await settle()
    }
  })

  it('localizes active read and event failures, including failed compensation, without a stale drain blocking reconnection', async () => {
    const { wrapper, vm } = await mountTool()
    const error = vi.spyOn(ElMessage, 'error')
    try {
      setLocale('en-US')
      const { errReg } = await connectSuccess(wrapper, vm)
      const staleRead = ctl.readCalls[0]
      ipcCtl.closeImpl = () => Promise.reject(new Error('serial-task-failed'))
      errReg.handler({ payload: [errReg.sessionId, 'serial-device-disconnected'] })
      await settle()
      expect(error.mock.calls.map(([message]) => message)).toEqual([
        'Serial error: Device disconnected. Reconnect the device and reopen the port.',
        'Failed to close port: Background task failed. Retry the operation.'
      ])
      expect(vm.isConnected).toBe(true)
      ipcCtl.closeImpl = () => Promise.resolve('closed')
      await vm.disconnectPort()
      await connectSuccess(wrapper, vm, 1)
      expect(ctl.readCalls).toHaveLength(2)
      staleRead.reject(new Error(privatePath))
      await settle()
      expect(error).toHaveBeenCalledTimes(2)
      ctl.readCalls[1].reject('serial-not-open')
      await settle()
      expect(error).toHaveBeenLastCalledWith('Read failed: Port is not open. Open the port and retry.')
      expect(vm.isConnected).toBe(false)
    } finally {
      wrapper.unmount()
      setLocale('zh-CN')
      await settle()
    }
  })

  it('localizes send failures without counting failed bytes or persisting failed payloads', async () => {
    const { wrapper, vm, store } = await mountTool()
    const error = vi.spyOn(ElMessage, 'error')
    try {
      await connectSuccess(wrapper, vm)
      store.sendData = 'AT'
      setLocale('en-US')
      const send = vm.sendSerialData()
      await settle()
      ctl.sendCalls[0].d.reject(new Error('serial-write-failed'))
      await send
      expect(error).toHaveBeenLastCalledWith('Send failed: Write failed. Check the connection and retry.')
      expect(store.sentBytes).toBe(0)
      expect(store.sendHistory).toEqual([])
      expect(store.receivedData.filter(record => record.direction === 'out')).toEqual([])
    } finally {
      wrapper.unmount()
      setLocale('zh-CN')
      await settle()
    }
  })

  it('reports log cancellation, safe filename and localized failure without exposing paths', async () => {
    const { wrapper, vm, store } = await mountTool()
    const error = vi.spyOn(ElMessage, 'error')
    const info = vi.spyOn(ElMessage, 'info')
    const success = vi.spyOn(ElMessage, 'success')
    store.pushRecord({direction: 'in', time: '00:00:00.000', text: 'AT', hex: '41 54'})
    try {
      setLocale('en-US')
      await vm.exportLog()
      expect(info).toHaveBeenLastCalledWith('Export cancelled')
      expect(error).not.toHaveBeenCalled()
      ipcCtl.saveImpl = () => Promise.resolve('record.txt')
      await vm.exportLog()
      expect(success).toHaveBeenLastCalledWith('Log exported to: record.txt')
      ipcCtl.saveImpl = () => Promise.resolve(privatePath)
      await vm.exportLog()
      expect(error).toHaveBeenLastCalledWith('Log export failed: Invalid log filename. Choose another name.')
      ipcCtl.saveImpl = () => Promise.reject('serial-log-write-failed')
      await vm.exportLog()
      expect(error).toHaveBeenLastCalledWith('Log export failed: Cannot write the log. Choose a writable location and retry.')
      expect(JSON.stringify([...success.mock.calls, ...error.mock.calls])).not.toContain(privatePath)
    } finally {
      wrapper.unmount()
      setLocale('zh-CN')
      await settle()
    }
  })
})


it('suppresses late scan and log errors after unmount', async () => {
  const { wrapper, store, vm } = await mountTool()
  const warning = vi.spyOn(ElMessage, 'warning')
  const error = vi.spyOn(ElMessage, 'error')
  const scan = deferred<unknown[]>()
  const log = deferred<string | null>()
  ipcCtl.scanImpl = () => scan.promise
  ipcCtl.saveImpl = () => log.promise
  store.pushRecord({direction: 'in', time: '00:00:00.000', text: 'AT', hex: '41 54'})
  const pendingScan = vm.scanPorts()
  const pendingLog = vm.exportLog()
  wrapper.unmount()
  scan.reject(new Error('/private/device'))
  log.reject('serial-log-write-failed')
  await Promise.all([pendingScan, pendingLog])
  await settle()
  expect(warning).not.toHaveBeenCalled()
  expect(error).not.toHaveBeenCalled()
})


it('fences held read/send and queued old events across close and reopen without blocking close', async () => {
  const { wrapper, store, vm } = await mountTool()
  const errors = vi.spyOn(ElMessage, 'error')
  try {
    const a = await connectSuccess(wrapper, vm)
    const oldId = ctl.openCalls[0].sessionId
    expect(ctl.readCalls[0].sessionId).toBe(oldId)
    store.sendData = 'old'
    const pending = vm.sendSerialData()
    await settle()
    expect(ctl.sendCalls[0].sessionId).toBe(oldId)
    await vm.disconnectPort()
    expect(vm.isConnected).toBe(false)
    const b = await connectSuccess(wrapper, vm, 1)
    const newId = ctl.openCalls[1].sessionId
    expect(newId).not.toBe(oldId)
    expect(ctl.readCalls[1].sessionId).toBe(newId)
    // Native late operations are denied against B; even delivery to B's newly
    // installed listeners cannot make an A event look like a B event.
    b.dataReg.handler({ payload: oldId })
    b.errReg.handler({ payload: [oldId, 'serial-device-disconnected'] })
    a.errReg.handler({ payload: [oldId, 'serial-device-disconnected'] })
    ctl.readCalls[0].reject('serial-not-open')
    ctl.sendCalls[0].d.reject('serial-not-open')
    await pending
    await settle()
    ctl.readCalls[1].resolve({ text: 'new', hex: '6E 65 77', overflow: 0 })
    await settle()
    expect(vm.isConnected).toBe(true)
    expect(errors).not.toHaveBeenCalled()
    expect(ctl.closeCalls).toBe(1)
    expect(ctl.closeSessionIds).toEqual([oldId])
    expect(ctl.readCalls).toHaveLength(2)
    expect(store.receivedData.map(record => record.text)).toEqual(['new'])
    expect(store.sentBytes).toBe(0)
    expect(store.sendHistory).toEqual([])
    store.sendData = 'B'
    const send = vm.sendSerialData()
    await settle()
    expect(ctl.sendCalls[1].sessionId).toBe(newId)
    ctl.sendCalls[1].d.resolve('sent')
    await send
    expect(store.sentBytes).toBe(1)
  } finally {
    wrapper.unmount()
    await settle()
  }
})


it('retains the connected owner and retries close when the native writer is still busy', async () => {
  const { wrapper, vm, store } = await mountTool()
  const error = vi.spyOn(ElMessage, 'error')
  const info = vi.spyOn(ElMessage, 'info')
  try {
    setLocale('en-US')
    await connectSuccess(wrapper, vm)
    const owner = ctl.openCalls[0].sessionId
    store.sendData = 'AT'
    const sending = vm.sendSerialData()
    await settle()
    store.loopEnabled = true
    ipcCtl.closeImpl = () => Promise.reject('serial-write-busy')
    await vm.disconnectPort()
    expect(vm.isConnected).toBe(true)
    expect(ctl.closeSessionIds).toEqual([owner])
    expect(error).toHaveBeenLastCalledWith('Failed to close port: Write in progress. Retry after it finishes.')
    expect(info).not.toHaveBeenCalledWith('Port disconnected')
    await settle()
    const button = (label: string) => wrapper.findAll('button').find((b) => b.text() === label)!
    expect(button('Send').element.disabled).toBe(true)
    expect(button('Repeat send').element.disabled).toBe(true)
    expect(button('Retry close').element.disabled).toBe(false)
    await vm.sendSerialData()
    await vm.startLoopSend()
    expect(vm.isLoopRunning).toBe(false)
    expect(ctl.sendCalls).toHaveLength(1)
    ctl.sendCalls[0].d.resolve('sent')
    await sending
    ipcCtl.closeImpl = () => Promise.resolve('closed')
    await button('Retry close').trigger('click')
    await settle()
    expect(vm.isConnected).toBe(false)
    expect(ctl.closeSessionIds).toEqual([owner, owner])
    expect(info).toHaveBeenLastCalledWith('Port disconnected')
  } finally {
    wrapper.unmount()
    setLocale('zh-CN')
    await settle()
  }
})
