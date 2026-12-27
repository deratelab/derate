<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { t } from '@/composables/useLocale'
import { ElMessage } from 'element-plus'
import ApplicationInfo from './ApplicationInfo.vue'
import FeedbackDialog from './FeedbackDialog.vue'
import {
  diagnosticState,
  exportDiagnostics,
  refreshDiagnosticsStatus
} from '@/infrastructure/desktop/diagnostics'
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
  if (result === 'exported') ElMessage.success(t('settings.diagnostics-saved'))
  else if (result === 'cancelled') ElMessage.info(t('settings.export-cancelled'))
  else ElMessage.warning(t('settings.diagnostics-unavailable'))
  exportingDiagnostics.value = false
  diagnosticsDropped.value = diagnosticState().dropped
}
</script>

<template>
  <section
    class="diagnostic-settings"
    :aria-label="t('settings.diagnostics')"
    data-testid="diagnostic-settings"
  >
    <h3>{{ t('settings.diagnostics') }}</h3>
    <ApplicationInfo />

    <div class="diag-block">
      <h4>{{ t('settings.local-diagnostics-export-and-manual-feedback') }}</h4>
      <p class="diag-desc">
        <strong>{{ t('settings.local-diagnostics-export') }}</strong
        >{{ t('settings.stores-redacted-runtime-logs-locally-no-automatic-uploads') }}
        <strong>{{ t('settings.manual-feedback') }}</strong
        >{{ t('settings.copy-or-export-json-manually') }}
      </p>
      <div class="diagnostic-actions">
        <el-button
          :disabled="!diagnosticsAvailable || exportingDiagnostics"
          @click="exportDiagnosticBundle"
        >
          {{
            diagnosticsAvailable
              ? t('settings.export-diagnostics')
              : t('settings.diagnostics-unavailable')
          }}
        </el-button>
        <el-button :disabled="exportingDiagnostics" @click="checkDiagnostics">{{
          t('settings.check-diagnostics-status')
        }}</el-button>
        <el-button
          type="primary"
          data-testid="open-general-feedback"
          @click="feedbackVisible = true"
        >
          {{ t('settings.give-feedback') }}
        </el-button>
      </div>
      <p
        v-if="!diagnosticsAvailable || diagnosticsDropped"
        class="diag-inline-status"
        role="status"
      >
        <span v-if="!diagnosticsAvailable">{{
          t('settings.diagnostics-are-unavailable-tools-remain-available')
        }}</span>
        <span v-if="diagnosticsDropped">{{
          t('settings.diagnostic-events-dropped', { count: diagnosticsDropped })
        }}</span>
      </p>
    </div>

    <FeedbackDialog
      v-model="feedbackVisible"
      kind="general"
      :title="t('settings.give-feedback')"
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
