<script setup lang="ts">
import { releaseConfig } from '@/infrastructure/desktop/releaseConfig'
import { computed, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import ApplicationInfo from './ApplicationInfo.vue'
import FeedbackDialog from './FeedbackDialog.vue'
import { diagnosticState, exportDiagnostics, refreshDiagnosticsStatus } from '@/infrastructure/desktop/diagnostics'
import { getCatalogApplication } from '@/features/catalog'
defineOptions({ name: 'DiagnosticSettings' })

const diagnosticsAvailable = ref(false)
const exportingDiagnostics = ref(false)
const diagnosticsDropped = ref(0)
const feedbackVisible = ref(false)

const catalogOwner = getCatalogApplication()
const catalogState = computed(() => catalogOwner.state.summary?.state ?? 'unknown')

const feedbackContext = computed(() => ({
  workspace: 'settings',
  catalog_state: catalogState.value
}))

async function checkDiagnostics(): Promise<void> {
  diagnosticsAvailable.value = await refreshDiagnosticsStatus()
  diagnosticsDropped.value = diagnosticState().dropped
}

onMounted(() => {
  void checkDiagnostics()
})

async function exportDiagnosticBundle(): Promise<void> {
  exportingDiagnostics.value = true
  const result = await exportDiagnostics()
  diagnosticsAvailable.value = result !== 'unavailable'
  if (result === 'exported') ElMessage.success({ message: '诊断文件已保存', customClass: 'wb-message' })
  else if (result === 'cancelled') ElMessage.info({ message: '已取消导出', customClass: 'wb-message' })
  else ElMessage.warning({ message: '诊断功能暂不可用', customClass: 'wb-message' })
  exportingDiagnostics.value = false
  diagnosticsDropped.value = diagnosticState().dropped
}
</script>

<template>
  <section class="diagnostic-settings" aria-label="诊断信息" data-testid="diagnostic-settings">
    <h3>诊断信息</h3>
    <ApplicationInfo />

    <div class="diag-block">
      <h4>本机诊断导出与主动反馈</h4>
      <p class="diag-desc">
        <strong>本机诊断导出</strong>仅保存脱敏运行日志到本地，不自动上传；
        <strong>主动反馈</strong>可主动复制或导出为 JSON<span v-if="releaseConfig.feedbackUrl">，也可选择发送到反馈服务</span>。
      </p>
      <div class="diagnostic-actions">
        <el-button :disabled="!diagnosticsAvailable || exportingDiagnostics" @click="exportDiagnosticBundle">
          {{ diagnosticsAvailable ? '导出诊断' : '诊断功能暂不可用' }}
        </el-button>
        <el-button :disabled="exportingDiagnostics" @click="checkDiagnostics">检查诊断状态</el-button>
        <el-button
          type="primary"
          data-testid="open-general-feedback"
          @click="feedbackVisible = true"
        >
          提交反馈
        </el-button>
      </div>
      <p v-if="!diagnosticsAvailable || diagnosticsDropped" class="diag-inline-status" role="status">
        <span v-if="!diagnosticsAvailable">诊断暂不可用，工具功能仍可继续使用。</span>
        <span v-if="diagnosticsDropped">本次会话已丢弃 {{ diagnosticsDropped }} 条诊断事件。</span>
      </p>
    </div>

    <FeedbackDialog
      v-model="feedbackVisible"
      kind="general"
      title="提交反馈"
      :context="feedbackContext"
    />
  </section>
</template>

<style scoped lang="scss">
.diagnostic-settings h3 {
  margin: 0 0 6px;
  font-size: 15.5px;
}

.diagnostic-settings h4 {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--tool-wb-text-primary);
}

.diagnostic-settings p {
  margin: 4px 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--tool-wb-text-secondary);
}

.diag-block {
  padding-top: 10px;
  margin-top: 10px;
  border-top: 1px solid var(--tool-wb-border);
}

.diag-desc {
  margin: 4px 0 8px !important;
}

.diagnostic-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.diag-inline-status {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 6px 0 0 !important;
}

</style>
