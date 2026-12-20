<script setup lang="ts">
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
