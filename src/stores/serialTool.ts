import { defineStore } from 'pinia'
import { store } from '@/app/pinia'

/** 串口配置 */
export interface PortConfig {
  port: string
  baudRate: number
  dataBits: number
  stopBits: number
  parity: 'none' | 'odd' | 'even'
}

/** 收发记录 */
export interface SerialRecordItem {
  direction: 'in' | 'out'
  time: string
  text: string
  hex: string
}

/** 接收区显示模式 */
export type DisplayMode = 'ascii' | 'hex'

/** 发送模式 */
export type SendMode = 'ascii' | 'hex'
export type SerialLineEnding = 'none' | 'lf' | 'cr' | 'crlf'

export interface SerialSendHistoryEntry {
  text: string
  mode: SendMode
  lineEnding: SerialLineEnding
}

/** 记录上限（超出丢弃最旧，防止无限增长） */
export const MAX_RECORDS = 1000
const MAX_SEND_HISTORY = 30

/**
 * 串口工具持久状态（切页保留）
 *
 * 组件卸载时只清理串口连接/监听/定时器，**不销毁本 store 中的数据**；
 * 重新挂载时从 store 恢复显示，实现「切页再返回数据不清空」。
 */
export interface SerialToolState {
  /** 串口配置 */
  portConfig: PortConfig
  /** 收发记录（上限 MAX_RECORDS） */
  receivedData: SerialRecordItem[]
  /** 接收字节统计 */
  receivedBytes: number
  /** 发送字节统计 */
  sentBytes: number
  /** 接收区显示模式 */
  displayMode: DisplayMode
  /** 发送模式 */
  sendMode: SendMode
  /** 发送输入框内容（发送成功后保留） */
  sendData: string
  sendLineEnding: SerialLineEnding
  sendHistory: SerialSendHistoryEntry[]
  /** 循环发送开关 */
  loopEnabled: boolean
  /** 循环次数（1-9999） */
  loopCount: number
  /** 循环间隔 ms（50-10000） */
  loopInterval: number
}

export const useSerialToolStore = defineStore('serial-tool', {
  state: (): SerialToolState => ({
    portConfig: { port: '', baudRate: 9600, dataBits: 8, stopBits: 1, parity: 'none' },
    receivedData: [],
    receivedBytes: 0,
    sentBytes: 0,
    displayMode: 'ascii',
    sendMode: 'ascii',
    sendData: '',
    sendLineEnding: 'none',
    sendHistory: [],
    loopEnabled: false,
    loopCount: 100,
    loopInterval: 500
  }),
  getters: {
    getReceivedData(): SerialRecordItem[] {
      return this.receivedData
    },
    getReceivedBytes(): number {
      return this.receivedBytes
    },
    getSentBytes(): number {
      return this.sentBytes
    }
  },
  actions: {
    rememberSuccessfulSend(entry: SerialSendHistoryEntry) {
      this.sendHistory.unshift(entry)
      if (this.sendHistory.length > MAX_SEND_HISTORY) this.sendHistory.pop()
    },
    /** 追加记录并限制上限（超出丢弃最旧） */
    pushRecord(item: SerialRecordItem) {
      this.receivedData.push(item)
      if (this.receivedData.length > MAX_RECORDS) {
        this.receivedData.splice(0, this.receivedData.length - MAX_RECORDS)
      }
    },
    /** 清空接收区与接收字节统计（仅清数据，不影响串口连接） */
    clearReceived() {
      this.receivedData = []
      this.receivedBytes = 0
    },
    /** 累加接收字节 */
    addReceivedBytes(n: number) {
      this.receivedBytes += n
    },
    /** 累加发送字节 */
    addSentBytes(n: number) {
      this.sentBytes += n
    }
  }
})

/** 在组件外使用 store */
export const useSerialToolStoreWithOut = () => {
  return useSerialToolStore(store)
}
