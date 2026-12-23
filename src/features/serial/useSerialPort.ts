/**
 * 串口桥接层
 *
 * 封装 Tauri 自研串口命令（src-tauri/src/desktop/commands/serial.rs）的 invoke 调用。
 * 自研命令取代了第三方插件 tauri-plugin-serialport-api。
 */
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

/** 串口信息 */
export interface SerialPortInfo {
  port_name: string
  description: string
}

/** 单次读取结果 */
export interface SerialReadResult {
  text: string
  hex: string
  /** 本 drain 周期内被环形缓冲丢弃的字节数（>0 表示发生溢出） */
  overflow: number
}

/** 串口打开选项（缺省 8/N/1） */
export interface SerialOpenOptions {
  dataBits?: number
  stopBits?: number
  parity?: 'none' | 'odd' | 'even'
}

/** 扫描可用串口 */
export async function scanSerialPorts(): Promise<SerialPortInfo[]> {
  return await invoke<SerialPortInfo[]>('scan_serial_ports')
}

/** 打开串口 */
export async function openSerialPort(
  portName: string,
  baudRate: number,
  options?: SerialOpenOptions
): Promise<string> {
  return await invoke<string>('open_serial_port', {
    portName,
    baudRate,
    dataBits: options?.dataBits,
    stopBits: options?.stopBits,
    parity: options?.parity
  })
}

/** 关闭串口 */
export async function closeSerialPort(): Promise<string> {
  return await invoke<string>('close_serial_port')
}

/** 发送数据（UTF-8 文本；hex=true 时 data 视为 Hex 字符串，由后端解析为原始字节） */
export async function sendSerialData(data: string, hex = false): Promise<string> {
  const args: Record<string, unknown> = { data }
  if (hex) args.hex = true
  return await invoke<string>('send_serial_data', args)
}

/** 读取数据（组件侧按需轮询） */
export async function readSerialData(): Promise<SerialReadResult> {
  return await invoke<SerialReadResult>('read_serial_data')
}

/**
 * 保存串口日志（系统原生「另存为」对话框，用户自定义路径与文件名）。
 * 返回完整保存路径；用户取消时返回 null（前端提示「已取消」而非报错）。
 */
export async function saveSerialLog(content: string, defaultName: string): Promise<string | null> {
  return await invoke<string | null>('save_serial_log', { content, defaultName })
}

/** 订阅串口数据事件（后台读线程有数据时通知，返回取消订阅函数） */
export async function onSerialData(handler: () => void): Promise<() => void> {
  return await listen('serial-data', handler)
}

/** 订阅串口错误事件（读线程读错误/panic 时通知，返回取消订阅函数） */
export async function onSerialError(handler: (message: string) => void): Promise<() => void> {
  return await listen<string>('serial-error', (event) => handler(event.payload))
}

// ─────────────────────────────────────────────────────────────────────────────
// 串口会话生命周期协调
//
// 原生 `SerialState` 只持有一个全局连接，`close_serial_port` 无 session 参数、直接关闭「当前」
// 连接，`open_serial_port` 会替换当前连接。因此旧会话的迟到 open/close 若与当前会话交错，
// 会出现「旧 close 误关新连接」「迟到 open 留下无人持有的连接」「监听句柄泄漏」等竞态。
//
// 这里在既有串口桥接 bounded context 内建立模块级、带会话归属的 open/close 串行协调：
//   - 所有 open/close 进入同一队列，任一时刻只有一个原生连接变更在途；
//   - queued open 执行前核对会话资格，已失效则不开；
//   - 已启动但失效的 open 完成后，在同一序列补偿 close，再放行下一会话 open；
//   - owner 令牌保证旧会话的迟到 close 不会误关当前会话连接；
//   - 同实例重复 connect 单飞（pending 期间拒绝重复，且不排多个 open）。
// 不新增 Rust/IPC 命令、参数或返回结构，不引入通用资源管理框架。
// ─────────────────────────────────────────────────────────────────────────────

/** 前端串口会话令牌：每个组件实例一份，卸载/显式断开即失效。 */
export interface SerialSession {
  /** 会话序号（仅用于诊断，不参与原生协议） */
  readonly id: number
  /** 会话是否已失效 */
  disposed: boolean
}

let sessionSeq = 0

/** 创建一个新的串口会话令牌。 */
export function createSerialSession(): SerialSession {
  sessionSeq += 1
  return { id: sessionSeq, disposed: false }
}

/** open/close 串行队列尾；跨会话共享，保证原生连接变更不交错。 */
let serialQueue: Promise<unknown> = Promise.resolve()
/** 当前实际持有原生连接的会话（null = 无连接）。 */
let serialOwner: SerialSession | null = null
/** 已入队但尚未完成的 open 会话（重复 connect 单飞依据）。 */
const pendingOpens = new Set<SerialSession>()

function enqueueSerial<T>(task: () => Promise<T>): Promise<T> {
  const run = serialQueue.then(task, task)
  // 队列本身不得被前序任务失败毒化：吞掉链上的 rejection，仅向上游返回真实结果
  serialQueue = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

/** 判定 close 失败是否属于可确定的「无连接/已关闭」benign 情况（Rust 侧 close 文案）。 */
function isBenignCloseError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return message === 'serial-not-open'
}

/**
 * 关闭原生当前连接。
 *
 * 仅把可确定的「无连接/已关闭」视为 benign；其他失败**原样抛出**，由调用方保留诊断与所有权
 * （不得吞掉异常、不得伪报已释放、不做无界重试）。不新增 Rust/IPC 协议。
 */
async function closeNativeStrict(): Promise<void> {
  try {
    await closeSerialPort()
  } catch (error) {
    if (isBenignCloseError(error)) return
    throw error
  }
}

/**
 * 取得串口连接（带会话归属）。
 *
 * @returns true 表示原生连接已打开且归本会话所有；false 表示未打开（会话失效 / 重复 connect /
 *   迟到 open 被补偿关闭）。
 */
export function acquireSerialConnection(
  session: SerialSession,
  portName: string,
  baudRate: number,
  options?: SerialOpenOptions
): Promise<boolean> {
  // queued open 执行前 + 入队前双重资格检查；重复 connect 拒绝，不排多个 open
  if (session.disposed || pendingOpens.has(session)) return Promise.resolve(false)
  pendingOpens.add(session)
  return enqueueSerial(async () => {
    try {
      if (session.disposed) return false
      // 旧会话释放失败仍持有连接：必须先确认释放，不能借 native open 的替换语义绕过 cleanup。
      if (serialOwner && serialOwner !== session) {
        await closeNativeStrict()
        serialOwner = null
      }
      if (session.disposed) return false
      await openSerialPort(portName, baudRate, options)
      if (session.disposed) {
        // 已启动但失效：在同一序列补偿 close（关掉刚打开、当前无人持有的连接）。
        // 补偿失败时保留 owner 归本会话，使已入队的 release 可在同一队列内重试，不误关他会话。
        try {
          await closeNativeStrict()
          serialOwner = null
        } catch (error) {
          serialOwner = session
          // eslint-disable-next-line no-console
          console.error('串口补偿关闭失败（连接保留，等待队列内重试）', error)
        }
        return false
      }
      serialOwner = session
      return true
    } finally {
      pendingOpens.delete(session)
    }
  })
}

/**
 * 释放会话连接：仅当本会话仍是当前原生连接 owner 时才真正 close。
 *
 * - benign（无连接/已关闭）→ 视为已释放；
 * - 其他失败 → **抛出**且不清 `serialOwner`，保留诊断与补偿归属（可重试、不误关新会话）。
 */
export function releaseSerialConnection(session: SerialSession): Promise<void> {
  return enqueueSerial(async () => {
    if (serialOwner !== session) return
    await closeNativeStrict()
    serialOwner = null
  })
}
