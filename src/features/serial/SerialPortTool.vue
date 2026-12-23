<script setup lang="ts">
import { tr } from '@/composables/useLocale'
import { computed, onMounted } from 'vue'
import { useSerialToolStoreWithOut } from './serialTool'
import { useSerialLog } from './useSerialLog'
import { useSerialSendHistory } from './useSerialSendHistory'
import { MAX_SEND_BYTES, useSerialToolSession } from './useSerialToolSession'

defineOptions({ name: 'SerialPortTool' })

const serialStore = useSerialToolStoreWithOut()
const { historyLabel, resetSendHistoryCursor, restoreSendHistory, handleSendInputKeydown } =
  useSerialSendHistory(serialStore)
const {
  autoScroll, receiveScrollbarRef, logFilter, filterText, visibleRecords, recordText, copyRecord,
  scrollToBottom, pushRecord, clearReceived, exportLog, markUnmounted
} = useSerialLog(serialStore)
const {
  availablePorts, isConnected, isScanning, isLoopRunning, scanPorts, connectPort,
  disconnectPort, sendSerialData, startLoopSend, handleManualStop
} = useSerialToolSession(serialStore, pushRecord, resetSendHistoryCursor, markUnmounted)

/** 发送模式选项 */
const sendModeOptions = [
  { label: 'ASCII', value: 'ascii' },
  { label: 'Hex', value: 'hex' }
]

/** 发送输入框占位文案（按模式切换） */
const sendPlaceholder = computed(() =>
  serialStore.sendMode === 'hex'
    ? tr('输入 Hex，如 01 A0 FF（可含空格 / 0x 前缀）', 'Enter Hex, e.g. 01 A0 FF (spaces / 0x prefix allowed)')
    : tr('输入要发送的数据（UTF-8 文本）', 'Enter payload (UTF-8 text)')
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

onMounted(() => {
  scanPorts()
  // 重新挂载时从 store 恢复数据后滚动到底部（若开启自动滚动）
  if (serialStore.receivedData.length > 0) {
    scrollToBottom()
  }
})

</script>

<template>
  <div class="serial-tool">
    <el-card shadow="never" class="config-card">
      <template #header>
        <div class="card-header">
          <div class="card-header-left">
            <span>{{ tr('串口配置', 'Serial configuration') }}</span>
            <el-tag :type="isConnected ? 'success' : 'info'" size="small" effect="light">
              {{
                isConnected
                  ? serialStore.portConfig.port
                    ? tr(`已连接 · ${serialStore.portConfig.port}`, `Connected · ${serialStore.portConfig.port}`)
                    : tr('已连接', 'Connected')
                  : tr('未连接', 'Disconnected')
              }}
            </el-tag>
          </div>
          <el-button size="small" :loading="isScanning" @click="scanPorts">{{ tr('刷新串口', 'Refresh ports') }}</el-button>
        </div>
      </template>

      <el-form inline :label-width="tr('68px', '78px')" class="config-form">
        <el-form-item :label="tr('串口', 'Port')">
          <el-select
            v-model="serialStore.portConfig.port"
            :placeholder="tr('请选择串口', 'Select port')"
            style="width: 200px"
            :disabled="isConnected"
          >
            <el-option v-for="p in availablePorts" :key="p" :label="p" :value="p" />
          </el-select>
        </el-form-item>
        <el-form-item :label="tr('波特率', 'Baud rate')">
          <el-select v-model="serialStore.portConfig.baudRate" style="width: 120px" :disabled="isConnected">
            <el-option
              v-for="rate in [9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600]"
              :key="rate"
              :label="String(rate)"
              :value="rate"
            />
          </el-select>
        </el-form-item>
        <el-form-item :label="tr('数据位', 'Data bits')">
          <el-select v-model="serialStore.portConfig.dataBits" style="width: 90px" :disabled="isConnected">
            <el-option v-for="bits in [5, 6, 7, 8]" :key="bits" :label="String(bits)" :value="bits" />
          </el-select>
        </el-form-item>
        <el-form-item :label="tr('停止位', 'Stop bits')">
          <el-select v-model="serialStore.portConfig.stopBits" style="width: 90px" :disabled="isConnected">
            <el-option v-for="stop in [1, 2]" :key="stop" :label="String(stop)" :value="stop" />
          </el-select>
        </el-form-item>
        <el-form-item :label="tr('校验位', 'Parity')">
          <el-select v-model="serialStore.portConfig.parity" style="width: 100px" :disabled="isConnected">
            <el-option :label="tr('无', 'None')" value="none" />
            <el-option :label="tr('奇校验', 'Odd')" value="odd" />
            <el-option :label="tr('偶校验', 'Even')" value="even" />
          </el-select>
        </el-form-item>
        <el-form-item>
          <el-button v-if="!isConnected" type="primary" @click="connectPort">{{ tr('打开串口', 'Open port') }}</el-button>
          <el-button v-else type="danger" @click="disconnectPort">{{ tr('关闭串口', 'Close port') }}</el-button>
        </el-form-item>
      </el-form>
    </el-card>

    <el-card shadow="never" class="io-card">
      <template #header>
        <div class="card-header">
          <span>{{ tr('收发数据', 'Serial traffic') }}</span>
          <div class="header-actions">
            <div class="io-stats">
              <el-statistic class="io-stat" :title="tr('接收', 'Received')" :value="serialStore.receivedBytes" suffix="B" />
              <el-statistic class="io-stat" :title="tr('发送', 'Send')" :value="serialStore.sentBytes" suffix="B" />
              <el-statistic class="io-stat" :title="tr('记录', 'Records')" :value="serialStore.receivedData.length" />
            </div>
            <div class="auto-scroll-toggle">
              <span class="auto-scroll-label">{{ tr('自动滚动', 'Auto scroll') }}</span>
              <el-switch v-model="autoScroll" size="small" />
            </div>
            <el-radio-group v-model="serialStore.displayMode" size="small">
              <el-radio-button label="ascii">ASCII</el-radio-button>
              <el-radio-button label="hex">Hex</el-radio-button>
            </el-radio-group>
            <el-button size="small" :disabled="serialStore.receivedData.length === 0" @click="exportLog">
              {{ tr('导出日志', 'Export log') }}
            </el-button>
            <el-button size="small" @click="clearReceived">{{ tr('清空', 'Clear') }}</el-button>
          </div>
        </div>
      </template>

      <div class="log-filter">
        <el-input v-model="logFilter" size="small" clearable :aria-label="tr('筛选收发记录', 'Filter serial records')" :placeholder="tr('按显示内容筛选', 'Filter displayed text')" />
        <span v-if="filterText" role="status">{{ tr('显示', 'Showing') }} {{ visibleRecords.length }} / {{ serialStore.receivedData.length }} {{ tr('条', 'records') }}</span>
      </div>
      <el-scrollbar ref="receiveScrollbarRef" class="receive-area">
        <div v-if="visibleRecords.length === 0" class="receive-empty">
          <el-empty :description="filterText ? tr('没有匹配的收发记录', 'No matching records') : tr('暂无收发数据', 'No serial traffic yet')" :image-size="64" />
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
            <el-button link size="small" :aria-label="tr('复制此条记录', 'Copy record')" @click="copyRecord(item)">{{ tr('复制', 'Copy') }}</el-button>
          </div>
        </div>
      </el-scrollbar>

      <div class="send-row">
        <el-segmented v-model="serialStore.sendMode" :options="sendModeOptions" size="small" class="send-mode" />
        <el-input
          v-model="serialStore.sendData"
          class="send-input"
          :aria-label="tr('发送内容', 'Send payload')"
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
          :aria-label="tr('行尾符', 'Line ending')"
        >
          <el-option :label="tr('无行尾符', 'No line ending')" value="none" />
          <el-option label="LF" value="lf" />
          <el-option label="CR" value="cr" />
          <el-option label="CRLF" value="crlf" />
        </el-select>
        <el-select
          :model-value="undefined"
          class="send-history"
          size="small"
          :aria-label="tr('发送历史', 'Send history')"
          :placeholder="tr('发送历史', 'Send history')"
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
          {{ tr('发送', 'Send') }}
        </el-button>
      </div>

      <div class="loop-row">
        <el-switch v-model="serialStore.loopEnabled" size="small" />
        <span class="loop-label">{{ tr('循环发送', 'Repeat send') }}</span>
        <template v-if="serialStore.loopEnabled">
          <el-input-number
            v-model="loopCountModel"
            :min="1"
            :max="9999"
            size="small"
            class="loop-input"
          />
          <span class="loop-label">{{ tr('次 · 间隔', 'times · interval') }}</span>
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
            {{ tr('循环发送', 'Repeat send') }}
          </el-button>
          <el-button v-else type="danger" size="small" @click="handleManualStop">{{ tr('停止', 'Stop') }}</el-button>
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
  font-family: var(--tool-font-mono);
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
