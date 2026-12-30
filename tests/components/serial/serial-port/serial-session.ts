import { afterEach, beforeEach, expect, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import SerialPortTool from '@/features/serial/SerialPortTool.vue'
import { useSerialToolStoreWithOut } from '@/features/serial/serialTool'
import { installResizeObserver } from '../../../support/dom'

// ── jsdom polyfill：Element Plus 依赖 ResizeObserver / matchMedia ──
installResizeObserver()
if (typeof globalThis.matchMedia === 'undefined') {
  globalThis.matchMedia = (() => ({
    matches: false,
    addListener(): void {},
    removeListener(): void {},
    addEventListener(): void {},
    removeEventListener(): void {},
    dispatchEvent(): boolean {
      return false
    }
  })) as unknown as typeof window.matchMedia
}

// ── 低层 Tauri IPC mock ──
const ipc = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: ipc.invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen: ipc.listen }))

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}
export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

interface ListenReg {
  id: number
  event: string
  sessionId: string
  handler: (payload?: unknown) => void
  d: Deferred<() => void>
  unsubscribed: boolean
  /** 测试是否已 resolve 该注册（用于按“首个未处理注册”选取，避免与连接序号耦合）。 */
  handled: boolean
}

interface Ctl {
  seq: number
  events: Array<{ seq: number; kind: string }>
  openCalls: Array<{ port: string; sessionId: string; d: Deferred<string> }>
  closeCalls: number
  closeSessionIds: string[]
  readCalls: Array<Deferred<{ text: string; hex: string; overflow: number }> & { sessionId: string }>
  sendCalls: Array<{ sessionId: string; data: string; hex: boolean; d: Deferred<string> }>
  listenRegs: ListenReg[]
  activeListeners: Set<number>
  mark(kind: string): number
}

export let ctl: Ctl
let listenId = 0

export function mark(kind: string): void {
  ctl.mark(kind)
}
export function seqOf(kind: string, nth = 1): number {
  const hits = ctl.events.filter((e) => e.kind === kind)
  return hits[nth - 1] ? hits[nth - 1].seq : -1
}
export function countOf(kind: string): number {
  return ctl.events.filter((e) => e.kind === kind).length
}

/** 可控原生 IPC 装置：真实命令面 + 可注入的 close/listen 失败（不复制生产 session 计算）。 */
interface IpcControl {
  /** close_serial_port 实现；默认成功。 */
  closeImpl: () => Promise<string>
  scanImpl: () => Promise<unknown[]>
  saveImpl: () => Promise<string | null>
  /** 这些 event 的 listen 注册直接 reject（模拟注册失败）。 */
  listenFail: Set<string>
}

export let ipcCtl: IpcControl

export function installIpc(overrides: Partial<IpcControl> = {}): void {
  ipcCtl = {
    closeImpl: () => Promise.resolve('串口已关闭'),
    scanImpl: () => Promise.resolve([]),
    saveImpl: () => Promise.resolve(null),
    listenFail: new Set<string>(),
    ...overrides
  }
  ipc.invoke.mockReset()
  ipc.listen.mockReset()

  ipc.invoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
    mark(`invoke:${cmd}`)
    switch (cmd) {
      case 'scan_serial_ports':
        return ipcCtl.scanImpl()
      case 'open_serial_port': {
        const d = deferred<string>()
        d.promise.then(
          () => mark('resolve:open_serial_port'),
          () => mark('reject:open_serial_port')
        )
        ctl.openCalls.push({ port: String((args?.config as { portName?: string } | undefined)?.portName ?? ''), sessionId: String(args?.sessionId ?? ''), d })
        return d.promise
      }
      case 'close_serial_port':
        ctl.closeCalls += 1
        ctl.closeSessionIds.push(String(args?.sessionId ?? ''))
        return ipcCtl.closeImpl()
      case 'read_serial_data': {
        const d = deferred<{ text: string; hex: string; overflow: number }>()
        ctl.readCalls.push(Object.assign(d, { sessionId: String(args?.sessionId ?? '') }))
        return d.promise
      }
      case 'send_serial_data': {
        const d = deferred<string>()
        ctl.sendCalls.push({ sessionId: String(args?.sessionId ?? ''), data: String(args?.data ?? ''), hex: Boolean(args?.hex), d })
        return d.promise
      }
      case 'save_serial_log':
        return ipcCtl.saveImpl()
      default:
        return Promise.reject(new Error(`unsupported IPC: ${cmd}`))
    }
  })

  ipc.listen.mockImplementation((event: string, handler: (payload?: unknown) => void) => {
    if (ipcCtl.listenFail.has(event)) {
      mark(`listen-fail:${event}`)
      return Promise.reject(new Error(`listen ${event} failed`))
    }
    const id = (listenId += 1)
    const reg: ListenReg = { id, event, sessionId: ctl.openCalls.at(-1)?.sessionId ?? '', handler, d: deferred<() => void>(), unsubscribed: false, handled: false }
    ctl.listenRegs.push(reg)
    mark(`listen:${event}`)
    // 只有成功 resolve 才拿到真实句柄 → 才计入 active；reject 的注册没有句柄可释放
    reg.d.promise.then(
      () => {
        ctl.activeListeners.add(id)
        mark(`listen-resolved:${event}`)
      },
      () => mark(`listen-rejected:${event}`)
    )
    return reg.d.promise
  })
}

beforeEach(() => {
  listenId = 0
  ctl = {
    seq: 0,
    events: [],
    openCalls: [],
    closeCalls: 0,
    closeSessionIds: [],
    readCalls: [],
    sendCalls: [],
    listenRegs: [],
    activeListeners: new Set(),
    mark(kind: string) {
      this.seq += 1
      this.events.push({ seq: this.seq, kind })
      return this.seq
    }
  }
  installIpc()
})

afterEach(() => {
  vi.restoreAllMocks()
})

export type ToolVm = Record<string, unknown> & {
  scanPorts: () => Promise<void>
  exportLog: () => Promise<void>
  connectPort: () => Promise<void>
  disconnectPort: () => Promise<void>
  sendSerialData: () => Promise<void>
  startLoopSend: () => Promise<void>
  isConnected: boolean
}

function resetStore(): ReturnType<typeof useSerialToolStoreWithOut> {
  const store = useSerialToolStoreWithOut()
  store.portConfig.port = 'COM6'
  store.portConfig.baudRate = 115200
  store.receivedData = []
  store.receivedBytes = 0
  store.sentBytes = 0
  store.displayMode = 'ascii'
  store.sendMode = 'ascii'
  store.sendData = ''
  store.sendLineEnding = 'none'
  store.sendHistory = []
  store.loopEnabled = false
  store.loopCount = 1
  store.loopInterval = 50
  return store
}

export async function mountTool(): Promise<{
  wrapper: ReturnType<typeof mount>
  store: ReturnType<typeof useSerialToolStoreWithOut>
  vm: ToolVm
}> {
  const store = resetStore()
  const wrapper = mount(SerialPortTool, { global: { plugins: [ElementPlus] } })
  await flushPromises()
  const vm = wrapper.vm as unknown as ToolVm
  return { wrapper, store, vm }
}

/** 完成「open 成功 + data/error 两个监听注册成功」的真实连接路径（监听按 data→error 顺序注册）。
 *
 * @param k 第 k+1 次连接（0 基）；同一实例 disconnect→reconnect 时传 1、2… 以绑定新一轮 open/监听。
 * @param handles 可选自定义取消函数（用于注入抛错/异步拒绝而不改生产代码）。
 */
export async function connectSuccess(
  wrapper: ReturnType<typeof mount>,
  vm: ToolVm,
  k = 0,
  handles: { data?: () => void; error?: () => void } = {}
): Promise<{ dataReg: ListenReg; errReg: ListenReg }> {
  vm.connectPort()
  await flushPromises()
  expect(ctl.openCalls.length, `第 ${k + 1} 次 open`).toBe(k + 1)
  ctl.openCalls[k].d.resolve('串口 COM6 已打开')
  await flushPromises()

  const dataReg = ctl.listenRegs.find((r) => r.event === 'serial-data' && !r.handled)
  expect(dataReg, `第 ${k + 1} 次连接的 data 监听应已注册`).toBeTruthy()
  dataReg!.handled = true
  dataReg!.d.resolve(
    handles.data ??
      (() => {
        dataReg!.unsubscribed = true
        ctl.activeListeners.delete(dataReg!.id)
        mark('unlisten:serial-data')
      })
  )
  await flushPromises()

  const errReg = ctl.listenRegs.find((r) => r.event === 'serial-error' && !r.handled)
  expect(errReg, `第 ${k + 1} 次连接的 error 监听应已注册`).toBeTruthy()
  errReg!.handled = true
  errReg!.d.resolve(
    handles.error ??
      (() => {
        errReg!.unsubscribed = true
        ctl.activeListeners.delete(errReg!.id)
        mark('unlisten:serial-error')
      })
  )
  await flushPromises()

  expect((wrapper.vm as unknown as ToolVm).isConnected, '连接成功').toBe(true)
  return { dataReg: dataReg!, errReg: errReg! }
}

export function fireDataEvent(): void {
  const reg = ctl.listenRegs.find((r) => r.event === 'serial-data')
  expect(reg, 'data 监听已注册').toBeTruthy()
  reg!.handler({ payload: reg!.sessionId })
}

export async function settle(times = 5): Promise<void> {
  for (let i = 0; i < times; i += 1) await flushPromises()
}

export { ipc }
