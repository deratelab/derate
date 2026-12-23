<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { tr } from '@/composables/useLocale'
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
  if (result === 'exported') ElMessage.success({ message: tr("诊断文件已保存", "Diagnostics saved"), customClass: 'wb-message' })
  else if (result === 'cancelled') ElMessage.info({ message: tr("已取消导出", "Export cancelled"), customClass: 'wb-message' })
  else ElMessage.warning({ message: tr("诊断功能暂不可用", "Diagnostics unavailable"), customClass: 'wb-message' })
  exportingDiagnostics.value = false
  diagnosticsDropped.value = diagnosticState().dropped
}
</script>

<template>
  <section class="diagnostic-settings" :aria-label="tr('诊断信息', 'Diagnostics')" data-testid="diagnostic-settings">
    <h3>{{ tr("诊断信息", "Diagnostics") }}</h3>
    <ApplicationInfo />

    <div class="diag-block">
      <h4>{{ tr("本机诊断导出与主动反馈", "Local diagnostics export and manual feedback") }}</h4>
      <p class="diag-desc">
        <strong>{{ tr("本机诊断导出", "Local diagnostics export") }}</strong>{{ tr('仅保存脱敏运行日志到本地，不自动上传；', ': Stores redacted runtime logs locally; no automatic uploads.') }}
        <strong>{{ tr("主动反馈", "Manual feedback") }}</strong>{{ tr('可主动复制或导出为 JSON。', ': Copy or export JSON manually.') }}
      </p>
      <div class="diagnostic-actions">
        <el-button :disabled="!diagnosticsAvailable || exportingDiagnostics" @click="exportDiagnosticBundle">
          {{ diagnosticsAvailable ? tr("导出诊断", "Export diagnostics") : tr("诊断功能暂不可用", "Diagnostics unavailable") }}
        </el-button>
        <el-button :disabled="exportingDiagnostics" @click="checkDiagnostics">{{ tr("检查诊断状态", "Check diagnostics status") }}</el-button>
        <el-button
          type="primary"
          data-testid="open-general-feedback"
          @click="feedbackVisible = true"
        >
          {{ tr('提交反馈', 'Give feedback') }}
        </el-button>
      </div>
      <p v-if="!diagnosticsAvailable || diagnosticsDropped" class="diag-inline-status" role="status">
        <span v-if="!diagnosticsAvailable">{{ tr("诊断暂不可用，工具功能仍可继续使用。", "Diagnostics are unavailable. Tools remain available.") }}</span>
        <span v-if="diagnosticsDropped">{{ tr('本次会话已丢弃', 'Diagnostic events dropped this session:') }} {{ diagnosticsDropped }} {{ tr('条诊断事件。', '') }}</span>
      </p>
    </div>

    <FeedbackDialog
      v-model="feedbackVisible"
      kind="general"
      :title="tr('提交反馈', 'Give feedback')"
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
