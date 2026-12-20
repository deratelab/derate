<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { getVersion } from '@tauri-apps/api/app'
import { releaseConfig } from '@/infrastructure/desktop/releaseConfig'
import { ElMessage } from 'element-plus'
import {
  FEEDBACK_MAX_DESCRIPTION_BYTES,
  FEEDBACK_MAX_DIAGNOSTICS_BYTES,
  FEEDBACK_MAX_TOTAL_BYTES,
  buildFeedbackPayload,
  copyFeedbackJson,
  exportFeedbackJsonFile,
  fetchSanitizedDiagnosticsSnapshot,
  utf8ByteLength,
  submitFeedbackJson,
  type FeedbackContext,
  type FeedbackKind
} from '@/features/settings/feedback'

defineOptions({ name: 'FeedbackDialog' })

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    kind?: FeedbackKind
    title?: string
    context: FeedbackContext
    initialDescription?: string
  }>(),
  {
    kind: 'general',
    title: '提交反馈',
    initialDescription: ''
  }
)

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
}>()

const visible = computed({
  get: () => props.modelValue,
  set: (value) => emit('update:modelValue', value)
})

const description = ref('')
const includeDiagnostics = ref(false)
const diagnosticsLoading = ref(false)
const diagnosticsText = ref<string | null>(null)
const diagnosticsUnavailable = ref(false)
const previewExpanded = ref(false)
const exporting = ref(false)
const copying = ref(false)
const submitting = ref(false)
const submitNotice = ref<{ tone: 'info' | 'warning' | 'success'; text: string } | null>(null)
const appVersion = ref('0.1.0')
const descriptionBytes = computed(() => utf8ByteLength(description.value.trim()))
const diagnosticsBytes = computed(() =>
  includeDiagnostics.value && diagnosticsText.value ? utf8ByteLength(diagnosticsText.value) : 0
)

const builtPreview = computed(() => {
  return buildFeedbackPayload({
    kind: props.kind,
    context: props.context,
    description: description.value,
    includeDiagnostics: includeDiagnostics.value,
    diagnosticsText: diagnosticsText.value,
    appVersion: appVersion.value
  })
})

const previewJson = computed(() => (builtPreview.value.ok ? builtPreview.value.json : ''))
const validationMessage = computed(() =>
  !builtPreview.value.ok && description.value.trim().length > 0 ? builtPreview.value.message : ''
)
const canSubmitOrExport = computed(() => builtPreview.value.ok && !diagnosticsLoading.value)

const contextSummaryChips = computed(() => {
  const chips: string[] = []
  if (props.context.workspace) chips.push(`页面：${props.context.workspace}`)
  if (props.context.category) chips.push(`品类：${props.context.category}`)
  if (props.context.mode) chips.push(`模式：${props.context.mode}`)
  if (typeof props.context.candidate_count === 'number') {
    chips.push(`候选数：${props.context.candidate_count}`)
  }
  if (props.context.catalog_state) chips.push(`库状态：${props.context.catalog_state}`)
  return chips
})

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return
    description.value = props.initialDescription ?? ''
    includeDiagnostics.value = false
    diagnosticsText.value = null
    diagnosticsUnavailable.value = false
    previewExpanded.value = false
    submitNotice.value = null
    void getVersion()
      .then((version) => {
        if (version) appVersion.value = version
      })
      .catch(() => {})
  },
  { immediate: true }
)

watch(includeDiagnostics, async (checked) => {
  if (!checked) {
    diagnosticsUnavailable.value = false
    return
  }
  if (diagnosticsText.value !== null) return
  diagnosticsLoading.value = true
  diagnosticsUnavailable.value = false
  const snapshot = await fetchSanitizedDiagnosticsSnapshot()
  diagnosticsLoading.value = false
  if (!includeDiagnostics.value) return
  if (snapshot === null) {
    diagnosticsText.value = null
    diagnosticsUnavailable.value = true
  } else {
    diagnosticsText.value = snapshot
  }
})

async function handleCopyJson(): Promise<void> {
  const current = builtPreview.value
  if (!current.ok || copying.value) return
  copying.value = true
  const outcome = await copyFeedbackJson(current.json)
  copying.value = false
  if (outcome.ok) {
    submitNotice.value = { tone: 'success', text: '已复制脱敏反馈 JSON 到剪贴板。' }
    ElMessage.success({ message: '已复制脱敏 JSON', customClass: 'wb-message' })
  } else {
    submitNotice.value = { tone: 'warning', text: `复制失败：${outcome.reason ?? '请改用导出反馈文件'}` }
  }
}

async function handleRemoteSubmit(): Promise<void> {
  const current = builtPreview.value
  if (!current.ok || !releaseConfig.feedbackUrl || submitting.value || diagnosticsLoading.value) return
  submitting.value = true
  const ok = await submitFeedbackJson(current.json)
  submitting.value = false
  submitNotice.value = ok
    ? { tone: 'success', text: '反馈已发送。' }
    : { tone: 'warning', text: '未能确认发送成功。可复制 JSON 或导出反馈文件。' }
}

async function handleExportJson(): Promise<void> {
  const current = builtPreview.value
  if (!current.ok || exporting.value) return
  exporting.value = true
  const outcome = await exportFeedbackJsonFile(current.json)
  exporting.value = false
  if (outcome === 'exported') {
    submitNotice.value = { tone: 'success', text: '反馈文件已导出（derate-feedback.json）。' }
    ElMessage.success({ message: '反馈文件已导出', customClass: 'wb-message' })
  } else if (outcome === 'cancelled') {
    submitNotice.value = { tone: 'info', text: '已取消导出反馈文件。' }
  } else {
    submitNotice.value = { tone: 'warning', text: '导出反馈文件失败，可尝试复制脱敏 JSON。' }
  }
}
</script>

<template>
  <el-dialog
    v-model="visible"
    :title="title"
    width="580px"
    class="wb-overlay feedback-dialog"
    :close-on-click-modal="false"
    destroy-on-close
  >
    <div class="fb-body" data-testid="feedback-dialog">
      <p class="fb-lead">
        所见即所传：您可以自由修改或删减以下内容，可预览并主动复制或导出
        <code>partbench.feedback/1.0</code> 脱敏载荷。
      </p>

      <div v-if="contextSummaryChips.length" class="fb-context" data-testid="feedback-context">
        <span v-for="chip in contextSummaryChips" :key="chip" class="fb-chip">{{ chip }}</span>
      </div>

      <div class="fb-field">
        <div class="fb-field-head">
          <label for="fb-description-input">反馈描述（可自由编辑）</label>
          <span
            class="fb-counter"
            :class="{ 'is-over': descriptionBytes > FEEDBACK_MAX_DESCRIPTION_BYTES }"
          >
            {{ descriptionBytes }} / {{ FEEDBACK_MAX_DESCRIPTION_BYTES }} B
          </span>
        </div>
        <el-input
          id="fb-description-input"
          v-model="description"
          type="textarea"
          :rows="5"
          resize="vertical"
          placeholder="请描述缺失的器件规格、期望结果或遇到的问题（可删除不希望提交的信息）"
          data-testid="feedback-description"
        />
        <p v-if="validationMessage" class="fb-error" role="alert">{{ validationMessage }}</p>
      </div>

      <div class="fb-diag-box">
        <el-checkbox v-model="includeDiagnostics" data-testid="feedback-include-diagnostics">
          附带脱敏运行诊断（默认不勾选，上限 {{ FEEDBACK_MAX_DIAGNOSTICS_BYTES / 1024 }} KB）
        </el-checkbox>
        <p class="fb-hint">
          仅附带白名单结构化运行日志，不含搜索原文、完整料号、BOM 内容、凭据或本地路径。
        </p>
        <p v-if="diagnosticsLoading" class="fb-status" role="status">正在读取脱敏运行诊断…</p>
        <p v-else-if="includeDiagnostics && diagnosticsUnavailable" class="fb-status" role="status">
          当前环境未读取到本机诊断日志，载荷中 <code>diagnostics</code> 将保持为 <code>null</code>。
        </p>
        <p v-else-if="includeDiagnostics && diagnosticsText !== null" class="fb-status" role="status">
          已准备脱敏诊断：{{ diagnosticsBytes }} B（总载荷上限 {{ FEEDBACK_MAX_TOTAL_BYTES / 1024 }} KB）。
        </p>
      </div>

      <div class="fb-preview-toggle">
        <el-button
          link
          type="primary"
          size="small"
          data-testid="feedback-toggle-preview"
          @click="previewExpanded = !previewExpanded"
        >
          {{ previewExpanded ? '收起脱敏 JSON 预览' : '预览用于复制或导出的脱敏 JSON' }}
        </el-button>
        <pre v-if="previewExpanded" class="fb-preview-code" data-testid="feedback-json-preview">{{
          previewJson || '请先填写反馈描述以生成预览'
        }}</pre>
      </div>

      <p v-if="releaseConfig.feedbackUrl" class="fb-offline-note">只有点击「发送到反馈服务」才会上传当前预览 JSON；也可仅复制或导出。</p>
      <p v-else class="fb-offline-note" data-testid="feedback-offline-note">
        反馈仅保存在本地，不会发起任何网络请求；您可以复制脱敏 JSON 或导出反馈文件后手动提交。
      </p>

      <p
        v-if="submitNotice"
        class="fb-notice"
        :class="`is-${submitNotice.tone}`"
        role="status"
        data-testid="feedback-submit-notice"
      >
        {{ submitNotice.text }}
      </p>
    </div>

    <template #footer>
      <el-button
        v-if="releaseConfig.feedbackUrl"
        data-testid="feedback-submit-remote"
        :disabled="!canSubmitOrExport"
        :loading="submitting"
        @click="handleRemoteSubmit"
      >发送到反馈服务</el-button>
      <div class="fb-footer">
        <el-button @click="visible = false">关闭</el-button>
        <div class="fb-footer-actions">
          <el-button
            :disabled="!canSubmitOrExport || copying"
            data-testid="feedback-copy-json"
            @click="handleCopyJson"
          >
            复制脱敏 JSON
          </el-button>
          <el-button
            type="primary"
            :disabled="!canSubmitOrExport || exporting"
            data-testid="feedback-export-json"
            @click="handleExportJson"
          >
            导出反馈文件
          </el-button>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped lang="scss">
.fb-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  color: var(--tool-wb-text-primary);
}

.fb-lead {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--tool-wb-text-secondary);
}

.fb-lead code,
.fb-status code {
  padding: 1px 4px;
  font-size: 12px;
  background: var(--tool-wb-hover);
  border-radius: 4px;
}

.fb-context {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.fb-chip {
  padding: 2px 8px;
  font-size: 12px;
  color: var(--tool-wb-text-secondary);
  background: var(--tool-wb-hover);
  border: 1px solid var(--tool-wb-border);
  border-radius: 999px;
}

.fb-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.fb-field-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 13px;
  font-weight: 500;
}

.fb-counter {
  font-size: 12px;
  font-weight: 400;
  color: var(--tool-wb-text-secondary);
}

.fb-counter.is-over {
  color: var(--tool-wb-danger);
}

.fb-error {
  margin: 0;
  font-size: 12px;
  color: var(--tool-wb-danger);
}

.fb-diag-box {
  padding: 10px 12px;
  background: var(--tool-wb-navigation);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-control, 6px);
}

.fb-hint,
.fb-status {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--tool-wb-text-secondary);
}

.fb-preview-toggle {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
}

.fb-preview-code {
  width: 100%;
  max-height: 180px;
  padding: 10px;
  margin: 0;
  overflow: auto;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--tool-wb-text-primary);
  word-break: break-word;
  white-space: pre-wrap;
  background: var(--tool-wb-navigation);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-control, 6px);
  box-sizing: border-box;
}

.fb-offline-note {
  padding: 8px 10px;
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--tool-wb-text-secondary);
  background: var(--tool-wb-hover);
  border-radius: var(--tool-radius-control, 6px);
}

.fb-notice {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
}

.fb-notice.is-success {
  color: var(--tool-wb-success);
}

.fb-notice.is-warning {
  color: var(--tool-wb-warning);
}

.fb-notice.is-info {
  color: var(--tool-wb-text-secondary);
}

.fb-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
}

.fb-footer-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
</style>
