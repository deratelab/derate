import { t } from '@/composables/useLocale'
import { computed, ref, onUnmounted } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { countHexBytes, validateLoopConfig, MAX_SEND_BYTES } from './serial-helper'
import { serialErrorCode, serialErrorMessage } from './serial-error'
import type { useSerialToolStoreWithOut, SerialLineEnding, SerialRecordItem } from './serialTool'
import {
  scanSerialPorts,
  sendSerialData as invokeSendSerialData,
  readSerialData,
  onSerialData,
  onSerialError,
  createSerialSession,
  acquireSerialConnection,
  releaseSerialConnection,
  type SerialPortInfo,
  type SerialSession
} from './useSerialPort'

/** 溢出提示节流间隔（避免高频溢出时弹窗刷屏） */
const OVERFLOW_WARN_INTERVAL = 5000

export function useSerialToolSession(
  serialStore: ReturnType<typeof useSerialToolStoreWithOut>,
  pushRecord: (item: SerialRecordItem) => void,
  resetSendHistoryCursor: () => void,
  markUnmounted: () => void
) {
  /** 会话态（不持久化）：端口列表 / 连接状态 / 扫描状态 */
  const availablePorts = ref<string[]>([])
  // A failed close retains ownership for retry, but never restores I/O.
  const connection = ref<'closed' | 'open' | 'closing' | 'retry'>('closed')
  const isConnected = computed(() => connection.value !== 'closed')
  const canSend = computed(() => connection.value === 'open')
  const isScanning = ref(false)
  /** 连接中（单飞标志：pending 期间拒绝重复 connect） */
  const isConnecting = ref(false)

  /**
   * 当前组件会话（每次挂载唯一）：持有本会话的监听句柄与失效标志。
   * 卸载/显式断开即失效；所有异步 continuation 在关键 await 后核对本会话资格，
   * 失效结果不写连接/记录/统计、不 toast、不继续注册或发送。
   */
  interface ToolSession extends SerialSession {
    unlistenData?: () => void
    unlistenError?: () => void
    /** Serial drain with one coalesced pending notification, scoped to this connection. */
    draining?: boolean
    pendingDrain?: boolean
  }
  let currentSession: ToolSession = createSerialSession()

  /** 会话是否仍为当前活动会话且未失效（异步 continuation 的发布资格）。 */
  function sessionAlive(session: ToolSession): boolean {
    return !session.disposed && session === currentSession
  }

  /** 组件是否已卸载（卸载后抑制 UI 发布；卸载同时失效会话）。 */
  let unmounted = false
  let scanSequence = 0

  const lineEndings: Record<SerialLineEnding, string> = {
    none: '',
    lf: '\n',
    cr: '\r',
    crlf: '\r\n'
  }
  /** 上次溢出提示时间（节流用） */
  let lastOverflowWarnAt = 0

  /** 循环发送状态 */
  const isLoopRunning = ref(false)
  /** 循环发送定时器句柄 */
  let loopTimer: ReturnType<typeof setTimeout> | null = null
  /** 剩余循环次数 */
  let loopRemaining = 0
  /** 已发送次数（停止/完成时提示用） */
  let loopSentCount = 0

  /** 当前时间（HH:mm:ss.SSS） */
  function nowTime(): string {
    const d = new Date()
    const pad = (n: number, len = 2) => String(n).padStart(len, '0')
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
  }

  /** 用已发送的同一字节序列构造 Hex 记录。 */
  function formatSentHex(bytes: ArrayLike<number>): string {
    return Array.from(bytes, (byte) => byte.toString(16).toUpperCase().padStart(2, '0')).join(' ')
  }

  /** 解析 Hex 输入为字节数组；非法时提示并返回 null */
  function hexToBytes(input: string): number[] | null {
    const cleaned = input.replace(/0x/gi, '').replace(/[\s,]+/g, '')
    if (!cleaned) {
      ElMessage.warning(t('serial.hex-payload-cannot-be-empty'))
      return null
    }
    if (cleaned.length % 2 !== 0) {
      ElMessage.warning(t('serial.hex-must-contain-an-even-number-of-digits-e-g'))
      return null
    }
    if (!/^[0-9a-fA-F]+$/.test(cleaned)) {
      ElMessage.warning(t('serial.hex-contains-invalid-digits-only-0-9-a-f-allowed'))
      return null
    }
    const bytes: number[] = []
    for (let i = 0; i < cleaned.length; i += 2) {
      bytes.push(parseInt(cleaned.slice(i, i + 2), 16))
    }
    return bytes
  }

  /** 扫描可用串口 */
  async function scanPorts() {
    const scan = ++scanSequence
    isScanning.value = true
    try {
      const ports: SerialPortInfo[] = await scanSerialPorts()
      if (!unmounted && scan === scanSequence) availablePorts.value = ports.map((p) => p.port_name)
    } catch (error) {
      if (!unmounted && scan === scanSequence) {
        ElMessage.warning(serialErrorMessage('serial.port-scan-failed', error))
        availablePorts.value = []
      }
    } finally {
      if (!unmounted && scan === scanSequence) isScanning.value = false
    }
  }

  /** 释放单个监听句柄（最多一次）；失败保留诊断，不静默吞掉。 */
  function releaseHandle(handle: (() => void) | undefined, label: string) {
    if (!handle) return
    try {
      // `listen` 返回的取消函数是 async（返回 Promise）：必须同时处理同步抛错与异步拒绝
      const result = handle() as unknown
      if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
        void (result as Promise<unknown>).catch((error) => {
          // eslint-disable-next-line no-console
          console.error(
            `Serial listener release failed (${label})`,
            serialErrorCode(error) ?? 'unknown'
          )
        })
      }
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error(
        `Serial listener release failed (${label})`,
        serialErrorCode(error) ?? 'unknown'
      )
    }
  }

  /** 释放本会话已取得的监听句柄（每个句柄最多执行一次）。 */
  function stopListening(session: ToolSession) {
    const dataUnlisten = session.unlistenData
    session.unlistenData = undefined
    releaseHandle(dataUnlisten, 'serial-data')
    const errorUnlisten = session.unlistenError
    session.unlistenError = undefined
    releaseHandle(errorUnlisten, 'serial-error')
  }

  /** 释放本会话连接；失败保留诊断（不伪报已释放），不影响上层流程。 */
  async function releaseConnectionQuietly(session: ToolSession) {
    try {
      await releaseSerialConnection(session)
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('Serial close failed', serialErrorCode(error) ?? 'unknown')
      // 活着的实例补偿释放失败：保留真实连接的关闭入口，但旧回调不再有发布资格。
      if (!unmounted && session === currentSession) {
        session.disposed = true
        stopListening(session)
        stopLoopSend()
        connection.value = 'retry'
        ElMessage.error(serialErrorMessage('serial.failed-to-close-port', error))
      }
    }
  }

  /** 异常后撤销旧回调资格，并释放真实连接；失败时保留显式关闭入口。 */
  async function failConnection(session: ToolSession, message: string) {
    if (!sessionAlive(session)) return
    session.disposed = true
    isConnecting.value = false
    stopListening(session)
    stopLoopSend()
    connection.value = 'closed'
    ElMessage.error(message)
    await releaseConnectionQuietly(session)
    if (!unmounted && currentSession === session && !isConnected.value)
      currentSession = createSerialSession()
  }

  /**
   * 订阅串口数据事件（后台读线程推送）与串口错误事件。
   *
   * 会话资格在每次 await 后核对：迟到取得的取消函数立即执行且最多一次；
   * 若 data 注册成功而 error 注册失败，则清理已取得句柄并释放本会话连接，
   * 不把资源留在「未连接」的 UI 背后。返回是否成功进入监听态。
   */
  async function startListening(session: ToolSession): Promise<boolean> {
    stopListening(session)

    let dataUnlisten: (() => void) | undefined
    try {
      dataUnlisten = await onSerialData(session.id, () => {
        if (!sessionAlive(session)) return
        void drainReceived(session)
      })
    } catch {
      // data 注册失败：撤销资格并释放本会话连接
      session.disposed = true
      await releaseConnectionQuietly(session)
      return false
    }
    if (!sessionAlive(session)) {
      // 迟到句柄：立即释放且最多一次
      releaseHandle(dataUnlisten, 'serial-data')
      await releaseConnectionQuietly(session)
      return false
    }
    session.unlistenData = dataUnlisten

    let errorUnlisten: (() => void) | undefined
    try {
      errorUnlisten = await onSerialError(session.id, (message) => {
        if (!sessionAlive(session)) return
        void failConnection(session, serialErrorMessage('serial.serial-error', message))
      })
    } catch {
      // error 注册失败：即使旧 data 回调已经排队，也立即撤销资格
      session.disposed = true
      stopListening(session)
      await releaseConnectionQuietly(session)
      return false
    }
    if (!sessionAlive(session)) {
      // 迟到句柄：立即释放且最多一次
      releaseHandle(errorUnlisten, 'serial-error')
      stopListening(session)
      await releaseConnectionQuietly(session)
      return false
    }
    session.unlistenError = errorUnlisten
    return true
  }

  /** 单次拉取环形缓冲中的全部数据，返回是否成功（失败说明连接已断开） */
  async function drainOnce(session: ToolSession): Promise<boolean> {
    try {
      const result = await readSerialData(session.id)
      // 关键 await 后核对会话：失效结果不写记录/统计、不 toast
      if (!sessionAlive(session)) return false
      if (result.overflow > 0) {
        const now = Date.now()
        if (now - lastOverflowWarnAt > OVERFLOW_WARN_INTERVAL) {
          lastOverflowWarnAt = now
          ElMessage.warning(
            t('serial.receive-buffer-overflow-dropped-bytes', { overflow: String(result.overflow) })
          )
        }
      }
      if (result.text.length > 0 || result.hex.length > 0) {
        pushRecord({ direction: 'in', time: nowTime(), text: result.text, hex: result.hex })
        // Hex 串为空格分隔大写字节序列（与 Rust to_hex 一致），据此累计接收字节数
        serialStore.addReceivedBytes(countHexBytes(result.hex))
      }
      return true
    } catch (error) {
      // 读取失败通常意味着连接已断开；失效会话不发布错误
      if (!sessionAlive(session)) return false
      await failConnection(session, serialErrorMessage('serial.read-failed', error))
      return false
    }
  }

  /** 拉取环形缓冲中的全部数据（串行化 + 事件合并，避免并发 invoke 乱序与数据滞留） */
  async function drainReceived(session: ToolSession) {
    if (session.draining) {
      session.pendingDrain = true
      return
    }
    session.draining = true
    try {
      do {
        session.pendingDrain = false
      } while ((await drainOnce(session)) && session.pendingDrain && sessionAlive(session))
    } finally {
      session.draining = false
    }
  }

  /** 打开串口 */
  async function connectPort() {
    if (!serialStore.portConfig.port) {
      ElMessage.warning(t('serial.select-a-serial-port'))
      return
    }
    // 单飞：pending 期间拒绝重复 connect（不排多个 open）
    if (isConnecting.value || isConnected.value) return
    const session = currentSession
    isConnecting.value = true
    try {
      const acquired = await acquireSerialConnection(
        session,
        serialStore.portConfig.port,
        serialStore.portConfig.baudRate,
        {
          dataBits: serialStore.portConfig.dataBits,
          stopBits: serialStore.portConfig.stopBits,
          parity: serialStore.portConfig.parity
        }
      )
      if (!sessionAlive(session)) {
        // 卸载/断开后才取得连接：释放本会话连接，不发布结果
        if (acquired) await releaseConnectionQuietly(session)
        return
      }
      if (!acquired) return
      const listening = await startListening(session)
      if (!listening) {
        // startListening 已清理句柄并释放本会话连接
        if (!unmounted && session === currentSession && !isConnected.value) {
          ElMessage.error(t('serial.failed-to-open-port-listener-registration-failed'))
          session.disposed = true
          currentSession = createSerialSession()
          isConnecting.value = false
        }
        return
      }
      if (!sessionAlive(session)) return
      connection.value = 'open'
      ElMessage.success(t('serial.port-opened', { port: String(serialStore.portConfig.port) }))
      await drainReceived(session)
    } catch (error) {
      if (!sessionAlive(session)) return
      ElMessage.error(serialErrorMessage('serial.failed-to-open-port', error))
    } finally {
      if (session === currentSession) isConnecting.value = false
    }
  }

  /** 关闭串口：仅循环发送运行中先弹窗确认，空闲状态直接断开；同时停止循环发送并清理定时器 */
  async function disconnectPort() {
    const session = currentSession
    if (isLoopRunning.value) {
      try {
        await ElMessageBox.confirm(
          t('serial.repeat-send-is-active-stop-and-close-the-port'),
          t('serial.confirm-close'),
          {
            type: 'warning',
            confirmButtonText: t('serial.stop-and-close'),
            cancelButtonText: t('serial.cancel')
          }
        )
      } catch {
        return
      }
    }
    // 确认框期间会话可能已失效（卸载/重挂）：失效确认不得再操作
    // 关闭失败后只允许重试同一连接的释放，不能恢复旧异步结果的发布资格。
    if (unmounted || session !== currentSession || connection.value === 'closing') return
    connection.value = 'closing'
    stopLoopSend()
    session.disposed = true
    stopListening(session)
    try {
      await releaseSerialConnection(session)
    } catch (error) {
      if (unmounted) {
        // eslint-disable-next-line no-console
        console.error('Serial close failed', serialErrorCode(error) ?? 'unknown')
        return
      }
      if (session === currentSession) {
        connection.value = 'retry'
        ElMessage.error(serialErrorMessage('serial.failed-to-close-port', error))
      }
      return
    }
    if (unmounted || session !== currentSession) return
    // 关闭成功：释放监听并保留 config/记录 owner；后续 connect 使用新资格
    stopListening(session)
    currentSession = createSerialSession()
    isConnecting.value = false
    connection.value = 'closed'
    resetSendHistoryCursor()
    ElMessage.info(t('serial.port-disconnected'))
  }

  /** 单步取样：输入、行尾符和模式在 IPC 完成前可能改变。 */
  async function sendOnce(session: ToolSession, manual = false): Promise<boolean> {
    const { sendData, sendMode, sendLineEnding } = serialStore
    if (!sessionAlive(session) || !sendData || !canSend.value) return false
    const hex = sendMode === 'hex'
    const payload = hex ? sendData.trim() : sendData + lineEndings[sendLineEnding]
    const bytes = hex ? hexToBytes(payload) : new TextEncoder().encode(payload)
    if (!bytes) return false
    if (bytes.length > MAX_SEND_BYTES) {
      ElMessage.warning(t('serial.payload-exceeds-bytes', { MAXSENDBYTES: String(MAX_SEND_BYTES) }))
      return false
    }
    try {
      await invokeSendSerialData(session.id, payload, hex)
      // 关键 await 后核对会话：失效会话不写记录/统计、不 toast
      if (!sessionAlive(session)) return false
      serialStore.addSentBytes(bytes.length)
      pushRecord({
        direction: 'out',
        time: nowTime(),
        text: payload,
        hex: formatSentHex(bytes)
      })
      if (manual) {
        serialStore.rememberSuccessfulSend({
          text: sendData,
          mode: sendMode,
          lineEnding: sendLineEnding
        })
        resetSendHistoryCursor()
      }
      return true
    } catch (error) {
      if (!sessionAlive(session)) return false
      ElMessage.error(serialErrorMessage('serial.send-failed', error))
      return false
    }
  }

  /** 发送数据（单次发送；输入框内容保留，便于连续调试） */
  async function sendSerialData() {
    await sendOnce(currentSession, true)
  }

  /** 开始循环发送：逐次调用现有发送逻辑，正确统计字节并记录 TX 记录 */
  async function startLoopSend() {
    if (isLoopRunning.value) return
    if (!isConnected.value) {
      ElMessage.warning(t('serial.open-a-serial-port-first'))
      return
    }
    if (!canSend.value) return
    if (!serialStore.sendData) {
      ElMessage.warning(t('serial.enter-a-payload'))
      return
    }
    const invalid = validateLoopConfig(serialStore.loopCount, serialStore.loopInterval)
    if (invalid) {
      ElMessage.warning(
        invalid === 'loop-count-invalid'
          ? t('serial.repeat-count-must-be-an-integer-from-1-to-9999')
          : t('serial.repeat-interval-must-be-an-integer-from-50-to-10000')
      )
      return
    }
    isLoopRunning.value = true
    loopRemaining = serialStore.loopCount
    loopSentCount = 0
    await runLoopStep(currentSession)
  }

  /** 循环发送单步（setTimeout 链，非固定 setInterval 更利于逐次 await 发送） */
  async function runLoopStep(session: ToolSession) {
    if (!isLoopRunning.value || !sessionAlive(session)) return
    const ok = await sendOnce(session)
    if (!isLoopRunning.value || !sessionAlive(session)) {
      // 等待发送期间被手动停止或会话失效：不再继续调度
      return
    }
    if (!ok || !isConnected.value) {
      // 发送失败或串口关闭：自动停止并提示
      stopLoopSend()
      if (!isConnected.value) {
        ElMessage.warning(t('serial.port-disconnected-repeat-send-stopped'))
      }
      return
    }
    loopSentCount += 1
    loopRemaining -= 1
    if (loopRemaining <= 0) {
      stopLoopSend(true)
      return
    }
    loopTimer = setTimeout(() => {
      loopTimer = null
      void runLoopStep(session)
    }, serialStore.loopInterval)
  }

  /** 停止循环发送并清理定时器（completed=true 表示达到设定次数正常完成） */
  function stopLoopSend(completed = false) {
    if (loopTimer) {
      clearTimeout(loopTimer)
      loopTimer = null
    }
    if (!isLoopRunning.value) return
    isLoopRunning.value = false
    if (completed) {
      ElMessage.success(
        t('serial.repeat-send-complete-sent', { loopSentCount: String(loopSentCount) })
      )
    }
  }

  /** 手动停止循环发送（提示已发送次数） */
  function handleManualStop() {
    const sent = loopSentCount
    stopLoopSend()
    ElMessage.info(t('serial.repeat-send-stopped-sent', { sent: String(sent) }))
  }

  onUnmounted(() => {
    // 仅清理串口连接/监听/定时器；数据保留在 store 中（切页再返回不丢失）。
    // 失效本会话：所有在途 open/listen/read/send/confirm continuation 立即失去发布资格；
    // 监听句柄在当前会话所有权下释放；连接释放经模块级串行协调，仅关闭「本会话持有」的连接。
    const session = currentSession
    unmounted = true
    markUnmounted()
    session.disposed = true
    stopLoopSend()
    stopListening(session)
    // 卸载路径无 UI：关闭失败保留诊断与 owner（可补偿/重试），不伪报已释放
    void releaseSerialConnection(session).catch((error) => {
      // eslint-disable-next-line no-console
      console.error('Serial close failed on unmount', serialErrorCode(error) ?? 'unknown')
    })
  })
  return {
    availablePorts,
    connection,
    isConnected,
    canSend,
    isScanning,
    isConnecting,
    isLoopRunning,
    scanPorts,
    connectPort,
    disconnectPort,
    sendSerialData,
    startLoopSend,
    handleManualStop
  }
}
