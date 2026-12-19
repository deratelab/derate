<script setup lang="ts">
import { ref, computed, nextTick, onMounted, onUnmounted } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { ScrollbarInstance } from 'element-plus'
import { serialRecordsToText } from '@/utils/serial-log'
import { writeTextToClipboard } from '@/utils/clipboard'
import { countHexBytes, validateLoopConfig } from '@/utils/serial-helper'
import {
  useSerialToolStoreWithOut,
  type SerialLineEnding,
  type SerialRecordItem,
  type SerialSendHistoryEntry
} from '@/stores/serialTool'
import {
  scanSerialPorts,
  sendSerialData as invokeSendSerialData,
  readSerialData,
  saveSerialLog,
  onSerialData,
  onSerialError,
  createSerialSession,
  acquireSerialConnection,
  releaseSerialConnection,
  type SerialPortInfo,
  type SerialSession
} from '@/composables/useSerialPort'

defineOptions({ name: 'SerialPortTool' })

/** 与 Rust 侧 MAX_SEND_BYTES 对齐的单次发送上限（字节数） */
const MAX_SEND_BYTES = 4096
/** 溢出提示节流间隔（避免高频溢出时弹窗刷屏） */
const OVERFLOW_WARN_INTERVAL = 5000

/** 持久状态（切页保留）：配置 / 收发记录 / 统计 / 显示与发送模式 / 输入框 / 循环发送配置 */
const serialStore = useSerialToolStoreWithOut()

/** 会话态（不持久化）：端口列表 / 连接状态 / 扫描状态 */
const availablePorts = ref<string[]>([])
const isConnected = ref(false)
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
}
let currentSession: ToolSession = createSerialSession()

/** 会话是否仍为当前活动会话且未失效（异步 continuation 的发布资格）。 */
function sessionAlive(session: ToolSession): boolean {
  return !session.disposed && session === currentSession
}

/** 组件是否已卸载（卸载后抑制 UI 发布；卸载同时失效会话）。 */
let unmounted = false

/** 自动滚动到底部开关（默认开；关闭后保持手动滚动位置） */
const autoScroll = ref(true)
/** 接收区 el-scrollbar 实例 */
const receiveScrollbarRef = ref<ScrollbarInstance | null>(null)

/** 发送模式选项 */
const sendModeOptions = [
  { label: 'ASCII', value: 'ascii' },
  { label: 'Hex', value: 'hex' }
]

const lineEndings: Record<SerialLineEnding, string> = {
  none: '',
  lf: '\n',
  cr: '\r',
  crlf: '\r\n'
}
const logFilter = ref('')
const filterText = computed(() => logFilter.value.trim().toLowerCase())
const visibleRecords = computed(() =>
  filterText.value
    ? serialStore.receivedData.filter((item) => recordText(item).toLowerCase().includes(filterText.value))
    : serialStore.receivedData
)

function recordText(item: SerialRecordItem): string {
  return serialStore.displayMode === 'ascii' ? item.text : item.hex
}

async function copyRecord(item: SerialRecordItem): Promise<void> {
  const result = await writeTextToClipboard(recordText(item))
  if (unmounted) return
  if (result.ok) ElMessage.success('已复制该条记录')
  else ElMessage.error('复制失败：' + result.reason)
}

function historyLabel(entry: SerialSendHistoryEntry): string {
  const command = entry.text.replace(/[\r\n]+/g, ' ').slice(0, 44)
  if (entry.mode === 'hex') return 'Hex · ' + command
  const suffix = entry.lineEnding === 'none' ? '无行尾符' : entry.lineEnding.toUpperCase()
  return suffix + ' · ' + command
}

let sendHistoryIndex = -1
let sendDraftBeforeHistory: SerialSendHistoryEntry | null = null

function resetSendHistoryCursor(): void {
  sendHistoryIndex = -1
  sendDraftBeforeHistory = null
}

function applySendEntry(entry: SerialSendHistoryEntry, restoreLineEnding = entry.mode === 'ascii'): void {
  serialStore.sendMode = entry.mode
  serialStore.sendData = entry.text
  if (restoreLineEnding) serialStore.sendLineEnding = entry.lineEnding
}

function restoreSendHistory(index: number): void {
  const entry = serialStore.sendHistory[index]
  if (!entry) return
  resetSendHistoryCursor()
  applySendEntry(entry)
}

function handleSendInputKeydown(event: Event | KeyboardEvent): void {
  if (!(event instanceof KeyboardEvent)) return
  if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
  const history = serialStore.sendHistory
  if (!history.length) return
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    if (sendHistoryIndex === -1) {
      sendDraftBeforeHistory = {
        text: serialStore.sendData,
        mode: serialStore.sendMode,
        lineEnding: serialStore.sendLineEnding
      }
      sendHistoryIndex = 0
    } else if (sendHistoryIndex < history.length - 1) {
      sendHistoryIndex += 1
    }
    applySendEntry(history[sendHistoryIndex])
    return
  }
  if (sendHistoryIndex === -1) return
  event.preventDefault()
  if (sendHistoryIndex > 0) {
    sendHistoryIndex -= 1
    applySendEntry(history[sendHistoryIndex])
    return
  }
  const draft = sendDraftBeforeHistory
  resetSendHistoryCursor()
  if (draft) applySendEntry(draft, true)
}

/** drain 串行化标志：避免多个 serial-data 事件并发 invoke 导致 pushRecord 乱序 */
let draining = false
/** 合并标志：drain 进行中又有新事件时置位，当前 drain 结束后补一次拉取，避免数据滞留 */
let pendingDrain = false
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

/** 发送输入框占位文案（按模式切换） */
const sendPlaceholder = computed(() =>
  serialStore.sendMode === 'hex'
    ? '输入 Hex，如 01 A0 FF（可含空格 / 0x 前缀）'
    : '输入要发送的数据（UTF-8 文本）'
)

// 输入框清空时分别回退到 1 次和 500 ms，保留 0 等显式输入供校验。
function loopNumberModel(key: 'loopCount' | 'loopInterval', fallback: number) {
  return computed<number>({
    get: () => serialStore[key],
    set: (value: number | undefined) => {
      serialStore[key] = value ?? fallback
    }
  })
}

const loopCountModel = loopNumberModel('loopCount', 1)
const loopIntervalModel = loopNumberModel('loopInterval', 500)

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
    ElMessage.warning('Hex 内容不能为空')
    return null
  }
  if (cleaned.length % 2 !== 0) {
    ElMessage.warning('Hex 字符串必须为偶数个十六进制字符（如 01 A0 FF）')
    return null
  }
  if (!/^[0-9a-fA-F]+$/.test(cleaned)) {
    ElMessage.warning('Hex 字符串包含非法字符（仅允许 0-9 A-F）')
    return null
  }
  const bytes: number[] = []
  for (let i = 0; i < cleaned.length; i += 2) {
    bytes.push(parseInt(cleaned.slice(i, i + 2), 16))
  }
  return bytes
}

/** 自动滚动到底部（仅在开关开启时生效） */
function scrollToBottom() {
  if (!autoScroll.value) return
  nextTick(() => {
    const scrollbar = receiveScrollbarRef.value
    if (!scrollbar) return
    // EP 运行时暴露的 wrapRef 已解包为 DOM 元素（类型标注为 Ref，需断言）
    const wrap = scrollbar.wrapRef as unknown as HTMLDivElement | undefined
    if (wrap) scrollbar.setScrollTop(wrap.scrollHeight)
  })
}

/** 追加记录（写入 store 持久化）并触发自动滚动 */
function pushRecord(item: SerialRecordItem) {
  serialStore.pushRecord(item)
  scrollToBottom()
}

/** 扫描可用串口 */
async function scanPorts() {
  isScanning.value = true
  try {
    const ports: SerialPortInfo[] = await scanSerialPorts()
    availablePorts.value = ports.map((p) => p.port_name)
  } catch (error) {
    ElMessage.warning('串口扫描失败: ' + (error as Error).message)
    availablePorts.value = []
  } finally {
    isScanning.value = false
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
        console.error(`串口监听取消失败(${label})`, error)
      })
    }
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error(`串口监听取消失败(${label})`, error)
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
    console.error('串口关闭失败', error)
    // 活着的实例补偿释放失败：保留真实连接的关闭入口，但旧回调不再有发布资格。
    if (!unmounted && session === currentSession) {
      session.disposed = true
      stopListening(session)
      stopLoopSend()
      isConnected.value = true
      ElMessage.error('关闭串口失败: ' + (error as Error).message)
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
  isConnected.value = false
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
    dataUnlisten = await onSerialData(() => {
      if (!sessionAlive(session)) return
      void drainReceived(session)
    })
  } catch {
    // data 注册失败：释放本会话连接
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
    errorUnlisten = await onSerialError((message) => {
      if (!sessionAlive(session)) return
      void failConnection(session, '串口异常: ' + message)
    })
  } catch {
    // error 注册失败：清理已取得的 data 句柄并释放本会话连接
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
    const result = await readSerialData()
    // 关键 await 后核对会话：失效结果不写记录/统计、不 toast
    if (!sessionAlive(session)) return false
    if (result.overflow > 0) {
      const now = Date.now()
      if (now - lastOverflowWarnAt > OVERFLOW_WARN_INTERVAL) {
        lastOverflowWarnAt = now
        ElMessage.warning(`串口接收缓冲溢出，已丢弃 ${result.overflow} 字节`)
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
    await failConnection(session, '读取串口数据失败，连接已断开: ' + (error as Error).message)
    return false
  }
}

/** 拉取环形缓冲中的全部数据（串行化 + 事件合并，避免并发 invoke 乱序与数据滞留） */
async function drainReceived(session: ToolSession) {
  if (draining) {
    pendingDrain = true
    return
  }
  draining = true
  try {
    do {
      pendingDrain = false
    } while ((await drainOnce(session)) && pendingDrain && sessionAlive(session))
  } finally {
    draining = false
  }
}

/** 打开串口 */
async function connectPort() {
  if (!serialStore.portConfig.port) {
    ElMessage.warning('请选择串口')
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
      if (sessionAlive(session)) {
        isConnected.value = false
        ElMessage.error('打开串口失败: 监听注册失败')
      }
      return
    }
    if (!sessionAlive(session)) return
    isConnected.value = true
    ElMessage.success(`串口 ${serialStore.portConfig.port} 已打开`)
    await drainReceived(session)
  } catch (error) {
    if (!sessionAlive(session)) return
    ElMessage.error('打开串口失败: ' + (error as Error).message)
  } finally {
    isConnecting.value = false
  }
}

/** 关闭串口：仅循环发送运行中先弹窗确认，空闲状态直接断开；同时停止循环发送并清理定时器 */
async function disconnectPort() {
  const session = currentSession
  if (isLoopRunning.value) {
    try {
      await ElMessageBox.confirm('循环发送正在运行，确定停止并关闭串口？', '关闭确认', {
        type: 'warning',
        confirmButtonText: '停止并关闭',
        cancelButtonText: '取消'
      })
    } catch {
      return
    }
  }
  // 确认框期间会话可能已失效（卸载/重挂）：失效确认不得再操作
  // 关闭失败后只允许重试同一连接的释放，不能恢复旧异步结果的发布资格。
  if (unmounted || session !== currentSession) return
  stopLoopSend()
  session.disposed = true
  stopListening(session)
  try {
    await releaseSerialConnection(session)
  } catch (error) {
    if (unmounted) {
      // eslint-disable-next-line no-console
      console.error('串口关闭失败', error)
      return
    }
    ElMessage.error('关闭串口失败: ' + (error as Error).message)
    return
  }
  if (unmounted) return
  // 关闭成功：释放监听并保留 config/记录 owner；后续 connect 使用新资格
  stopListening(session)
  currentSession = createSerialSession()
  isConnected.value = false
  resetSendHistoryCursor()
  ElMessage.info('串口已断开')
}

/** 单步取样：输入、行尾符和模式在 IPC 完成前可能改变。 */
async function sendOnce(session: ToolSession, manual = false): Promise<boolean> {
  const { sendData, sendMode, sendLineEnding } = serialStore
  if (!sessionAlive(session) || !sendData || !isConnected.value) return false
  const hex = sendMode === 'hex'
  const payload = hex ? sendData.trim() : sendData + lineEndings[sendLineEnding]
  const bytes = hex ? hexToBytes(payload) : new TextEncoder().encode(payload)
  if (!bytes) return false
  if (bytes.length > MAX_SEND_BYTES) {
    ElMessage.warning(`发送内容超过 ${MAX_SEND_BYTES} 字节上限`)
    return false
  }
  try {
    await invokeSendSerialData(payload, hex)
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
      serialStore.rememberSuccessfulSend({ text: sendData, mode: sendMode, lineEnding: sendLineEnding })
      resetSendHistoryCursor()
    }
    return true
  } catch (error) {
    if (!sessionAlive(session)) return false
    ElMessage.error('发送失败: ' + (error as Error).message)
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
    ElMessage.warning('请先打开串口')
    return
  }
  if (!serialStore.sendData) {
    ElMessage.warning('请输入发送内容')
    return
  }
  const invalid = validateLoopConfig(serialStore.loopCount, serialStore.loopInterval)
  if (invalid) {
    ElMessage.warning(invalid)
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
      ElMessage.warning('串口已断开，循环发送已停止')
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
    ElMessage.success(`循环发送完成，共发送 ${loopSentCount} 次`)
  }
}

/** 手动停止循环发送（提示已发送次数） */
function handleManualStop() {
  const sent = loopSentCount
  stopLoopSend()
  ElMessage.info(`循环发送已停止（已发送 ${sent} 次）`)
}

/** 清空接收区（仅清数据，不影响串口连接） */
function clearReceived() {
  serialStore.clearReceived()
  nextTick(() => {
    receiveScrollbarRef.value?.setScrollTop(0)
  })
}

/** 文件名时间戳（YYYYMMDD_HHmmss） */
function fileTimestamp(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return (
    `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
    `_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  )
}

/** 导出收发日志：系统原生「另存为」对话框（Rust save_serial_log），自定义路径与文件名 */
async function exportLog() {
  if (serialStore.receivedData.length === 0) return
  const text = serialRecordsToText(serialStore.receivedData)
  const defaultName = `串口日志_${fileTimestamp()}.txt`
  try {
    const savedPath = await saveSerialLog(text, defaultName)
    if (savedPath === null) {
      ElMessage.info('已取消导出')
      return
    }
    ElMessage.success(`日志已导出至: ${savedPath}`)
  } catch (error) {
    ElMessage.error('导出日志失败: ' + (error as Error).message)
  }
}

onMounted(() => {
  scanPorts()
  // 重新挂载时从 store 恢复数据后滚动到底部（若开启自动滚动）
  if (serialStore.receivedData.length > 0) {
    scrollToBottom()
  }
})

onUnmounted(() => {
  // 仅清理串口连接/监听/定时器；数据保留在 store 中（切页再返回不丢失）。
  // 失效本会话：所有在途 open/listen/read/send/confirm continuation 立即失去发布资格；
  // 监听句柄在当前会话所有权下释放；连接释放经模块级串行协调，仅关闭「本会话持有」的连接。
  const session = currentSession
  unmounted = true
  session.disposed = true
  stopLoopSend()
  stopListening(session)
  // 卸载路径无 UI：关闭失败保留诊断与 owner（可补偿/重试），不伪报已释放
  void releaseSerialConnection(session).catch((error) => {
    // eslint-disable-next-line no-console
    console.error('串口关闭失败（组件卸载）', error)
  })
})
</script>

<template>
  <div class="serial-tool">
    <el-card shadow="never" class="config-card">
      <template #header>
        <div class="card-header">
          <div class="card-header-left">
            <span>串口配置</span>
            <el-tag :type="isConnected ? 'success' : 'info'" size="small" effect="light">
              {{
                isConnected
                  ? serialStore.portConfig.port
                    ? `已连接 · ${serialStore.portConfig.port}`
                    : '已连接'
                  : '未连接'
              }}
            </el-tag>
          </div>
          <el-button size="small" :loading="isScanning" @click="scanPorts">刷新串口</el-button>
        </div>
      </template>

      <el-form inline label-width="68px" class="config-form">
        <el-form-item label="串口">
          <el-select
            v-model="serialStore.portConfig.port"
            placeholder="请选择串口"
            style="width: 200px"
            :disabled="isConnected"
          >
            <el-option v-for="p in availablePorts" :key="p" :label="p" :value="p" />
          </el-select>
        </el-form-item>
        <el-form-item label="波特率">
          <el-select v-model="serialStore.portConfig.baudRate" style="width: 120px" :disabled="isConnected">
            <el-option
              v-for="rate in [9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600]"
              :key="rate"
              :label="String(rate)"
              :value="rate"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="数据位">
          <el-select v-model="serialStore.portConfig.dataBits" style="width: 90px" :disabled="isConnected">
            <el-option v-for="bits in [5, 6, 7, 8]" :key="bits" :label="String(bits)" :value="bits" />
          </el-select>
        </el-form-item>
        <el-form-item label="停止位">
          <el-select v-model="serialStore.portConfig.stopBits" style="width: 90px" :disabled="isConnected">
            <el-option v-for="stop in [1, 2]" :key="stop" :label="String(stop)" :value="stop" />
          </el-select>
        </el-form-item>
        <el-form-item label="校验位">
          <el-select v-model="serialStore.portConfig.parity" style="width: 100px" :disabled="isConnected">
            <el-option label="无" value="none" />
            <el-option label="奇校验" value="odd" />
            <el-option label="偶校验" value="even" />
          </el-select>
        </el-form-item>
        <el-form-item>
          <el-button v-if="!isConnected" type="primary" @click="connectPort">打开串口</el-button>
          <el-button v-else type="danger" @click="disconnectPort">关闭串口</el-button>
        </el-form-item>
      </el-form>
    </el-card>

    <el-card shadow="never" class="io-card">
      <template #header>
        <div class="card-header">
          <span>收发数据</span>
          <div class="header-actions">
            <div class="io-stats">
              <el-statistic class="io-stat" title="接收" :value="serialStore.receivedBytes" suffix="B" />
              <el-statistic class="io-stat" title="发送" :value="serialStore.sentBytes" suffix="B" />
              <el-statistic class="io-stat" title="记录" :value="serialStore.receivedData.length" />
            </div>
            <div class="auto-scroll-toggle">
              <span class="auto-scroll-label">自动滚动</span>
              <el-switch v-model="autoScroll" size="small" />
            </div>
            <el-radio-group v-model="serialStore.displayMode" size="small">
              <el-radio-button label="ascii">ASCII</el-radio-button>
              <el-radio-button label="hex">Hex</el-radio-button>
            </el-radio-group>
            <el-button size="small" :disabled="serialStore.receivedData.length === 0" @click="exportLog">
              导出日志
            </el-button>
            <el-button size="small" @click="clearReceived">清空</el-button>
          </div>
        </div>
      </template>

      <div class="log-filter">
        <el-input v-model="logFilter" size="small" clearable aria-label="筛选收发记录" placeholder="按显示内容筛选" />
        <span v-if="filterText" role="status">显示 {{ visibleRecords.length }} / {{ serialStore.receivedData.length }} 条</span>
      </div>
      <el-scrollbar ref="receiveScrollbarRef" class="receive-area">
        <div v-if="visibleRecords.length === 0" class="receive-empty">
          <el-empty :description="filterText ? '没有匹配的收发记录' : '暂无收发数据'" :image-size="64" />
        </div>
        <div v-else>
          <div
            v-for="(item, index) in visibleRecords"
            :key="index"
            class="record"
            :class="item.direction"
          >
            <span class="record-time">{{ item.time }}</span>
            <span class="record-arrow">{{ item.direction === 'in' ? '←' : '→' }}</span>
            <span class="record-body">{{ recordText(item) }}</span>
            <el-button link size="small" aria-label="复制此条记录" @click="copyRecord(item)">复制</el-button>
          </div>
        </div>
      </el-scrollbar>

      <div class="send-row">
        <el-segmented v-model="serialStore.sendMode" :options="sendModeOptions" size="small" class="send-mode" />
        <el-input
          v-model="serialStore.sendData"
          class="send-input"
          aria-label="发送内容"
          :placeholder="sendPlaceholder"
          :disabled="!isConnected"
          clearable
          :maxlength="serialStore.sendMode === 'ascii' ? MAX_SEND_BYTES : undefined"
          :show-word-limit="serialStore.sendMode === 'ascii'"
          @input="resetSendHistoryCursor"
          @clear="resetSendHistoryCursor"
          @keydown="handleSendInputKeydown"
          @keyup.enter="sendSerialData"
        />
        <el-select
          v-if="serialStore.sendMode === 'ascii'"
          v-model="serialStore.sendLineEnding"
          class="send-line-ending"
          size="small"
          aria-label="行尾符"
        >
          <el-option label="无行尾符" value="none" />
          <el-option label="LF" value="lf" />
          <el-option label="CR" value="cr" />
          <el-option label="CRLF" value="crlf" />
        </el-select>
        <el-select
          :model-value="undefined"
          class="send-history"
          size="small"
          aria-label="发送历史"
          placeholder="发送历史"
          :disabled="!serialStore.sendHistory.length"
          @change="restoreSendHistory"
        >
          <el-option
            v-for="(entry, index) in serialStore.sendHistory"
            :key="index"
            :value="index"
            :label="historyLabel(entry)"
          />
        </el-select>
        <el-button type="primary" :disabled="!isConnected || !serialStore.sendData" @click="sendSerialData">
          发送
        </el-button>
      </div>

      <div class="loop-row">
        <el-switch v-model="serialStore.loopEnabled" size="small" />
        <span class="loop-label">循环发送</span>
        <template v-if="serialStore.loopEnabled">
          <el-input-number
            v-model="loopCountModel"
            :min="1"
            :max="9999"
            size="small"
            class="loop-input"
          />
          <span class="loop-label">次 · 间隔</span>
          <el-input-number
            v-model="loopIntervalModel"
            :min="50"
            :max="10000"
            :step="50"
            size="small"
            class="loop-input"
          />
          <span class="loop-label">ms</span>
          <el-button
            v-if="!isLoopRunning"
            type="primary"
            plain
            size="small"
            :disabled="!isConnected || !serialStore.sendData"
            @click="startLoopSend"
          >
            循环发送
          </el-button>
          <el-button v-else type="danger" size="small" @click="handleManualStop">停止</el-button>
        </template>
      </div>
    </el-card>
  </div>
</template>

<style scoped lang="scss">

@media (max-width: $bp-compact) {
  .config-form :deep(.el-form-item) {
    margin-right: 12px;
  }
}

.serial-tool {
  display: flex;
  height: calc(100vh - var(--tool-titlebar-height));
  padding: var(--tool-page-padding);
  overflow: hidden;
  box-sizing: border-box;
  flex-direction: column;
  gap: 12px;
}

.config-card {
  flex: none;
}

.io-card {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;

  :deep(.el-card__body) {
    flex: 1;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
}

.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.card-header-left {
  display: flex;
  align-items: center;
  gap: 8px;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

/* 收发统计（el-statistic 紧凑化） */
.io-stats {
  display: flex;
  align-items: center;
  gap: 14px;
}

.io-stat :deep(.el-statistic__head) {
  margin-bottom: 0;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.io-stat :deep(.el-statistic__content) {
  font-size: 14px;
  color: var(--el-text-color-primary);
}

/* 自动滚动开关（紧凑化） */
.auto-scroll-toggle {
  display: flex;
  align-items: center;
  gap: 4px;
}

.auto-scroll-label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  white-space: nowrap;
}

.receive-area {
  min-height: 240px;
  padding: 8px;
  font-family: Consolas, Monaco, monospace;
  font-size: 12px;
  background: var(--el-fill-color-light, #f5f7fa);
  border-radius: var(--tool-radius-sm);
  flex: 1;
}

/* 配置区 inline 表单：换行后行距一致、标签列对齐（UI-LAYOUT-23） */
.config-form :deep(.el-form-item) {
  margin-right: 16px;
  margin-bottom: 8px;
}

.log-filter {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.log-filter :deep(.el-input) {
  width: min(230px, 58%);
}

.receive-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 240px;
}

.record {
  padding: 2px 0;
  word-break: break-all;
  white-space: pre-wrap;
}

.record-time {
  margin-right: 6px;
  color: var(--el-text-color-secondary, #909399);
}

.record-arrow {
  margin-right: 6px;
  font-weight: 700;
}

.record.in .record-arrow {
  color: var(--el-color-primary, #409eff);
}

.record.out .record-arrow {
  color: var(--el-color-success, #67c23a);
}

.send-row {
  display: flex;
  gap: 8px;
  margin-top: 10px;
  align-items: center;
  flex-wrap: wrap;
}

.send-input {
  flex: 1 1 180px;
}

.send-line-ending {
  width: 98px;
}

.send-history {
  width: 116px;
}

.send-mode {
  flex-shrink: 0;
}

/* 循环发送行（开关 + 次数 + 间隔 + 启停按钮） */
.loop-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  flex-wrap: wrap;
}

.loop-label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  white-space: nowrap;
}

.loop-input {
  width: 120px;
}
</style>
