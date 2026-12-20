<script setup lang="ts">
/**
 * 只读展示规则解析或 Catalog 已核验身份的投影，不持有业务状态。
 */
import { ElMessage } from 'element-plus'
import { CopyDocument } from '@element-plus/icons-vue'
import { writeTextToClipboard } from '@/infrastructure/desktop/clipboard'
import { compactResistanceText } from '@/features/materials/part-number/part-summary'
import type { ParsedIdentityView } from './businessCandidateDisplay'

defineOptions({ name: 'ParsedParameters' })

const props = withDefaults(
  defineProps<{
    identity: ParsedIdentityView | null
    summary?: string
    packingText?: string
    actions?: 'full' | 'none'
  }>(),
  { summary: '', packingText: '', actions: 'full' }
)

const emit = defineEmits<{
  (e: 'add'): void
  (e: 'copy-summary'): void
  (e: 'clear-summary'): void
}>()

function paramsOf(params: { name: string; value: string; description?: string }[]) {
  return params.map((param) =>
    param.name === '阻值' ? { ...param, value: compactResistanceText(param.value) } : param
  )
}

async function copyDescription(): Promise<void> {
  const text = props.summary
  if (!text) return
  const outcome = await writeTextToClipboard(text)
  if (outcome.ok) {
    ElMessage.success({ message: '已复制料号描述', customClass: 'wb-message' })
    return
  }
  ElMessage.error({ message: '复制失败，请重试或手动复制', customClass: 'wb-message' })
}
</script>

<template>
  <div v-if="identity" class="parse-result">
    <div class="result-header">
      <span class="result-pn">{{ identity.partNumber }}</span>
      <el-tag v-if="identity.manufacturer" size="small" type="primary">{{
        identity.manufacturer
      }}</el-tag>
      <el-tag v-if="identity.category" size="small">{{ identity.category }}</el-tag>
      <el-tag v-if="identity.series" size="small" type="info">{{ identity.series }}</el-tag>
      <el-tag size="small" type="info">{{ identity.provenance }}</el-tag>
    </div>

    <div v-if="summary" class="summary-row">
      <span
        class="summary-text"
        data-testid="resistor-parse-description"
        title="双击复制完整描述"
        @dblclick.stop="copyDescription"
        >{{ summary }}</span
      >
      <el-button
        size="small"
        text
        class="summary-copy-btn"
        aria-label="复制标准描述"
        title="复制完整描述"
        @click="copyDescription"
      >
        <el-icon aria-hidden="true"><CopyDocument /></el-icon>
      </el-button>
      <template v-if="actions === 'full'">
        <el-button size="small" @click="emit('copy-summary')">复制</el-button>
        <el-button size="small" @click="emit('clear-summary')">清空</el-button>
      </template>
    </div>

    <p v-if="identity.resistorDescription?.missing.length" data-testid="resistor-parse-missing">
      未提供：{{ identity.resistorDescription.missing.join('、') }}
    </p>
    <el-descriptions
      v-if="paramsOf(identity.params).length > 0"
      :column="2"
      border
      size="small"
      class="result-params-desc"
    >
      <el-descriptions-item
        v-for="(param, index) in paramsOf(identity.params)"
        :key="index"
        :label="param.name"
      >
        <span class="param-value">{{ param.value }}</span>
        <span v-if="param.description" class="param-desc">{{ param.description }}</span>
      </el-descriptions-item>
      <el-descriptions-item v-if="packingText" label="编带">
        <span class="param-value">{{ packingText }}</span>
      </el-descriptions-item>
    </el-descriptions>
    <p v-else class="identity-empty">该身份未提供参数字段</p>

    <div v-if="actions === 'full'" class="actions">
      <el-button type="primary" @click="emit('add')">加入选型结果</el-button>
    </div>
  </div>
</template>

<style scoped>
.parse-result {
  margin-top: 16px;
}

.result-header {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}

.result-pn {
  font-family: Consolas, monospace;
  font-size: 16px;
  font-weight: 700;
  color: var(--el-text-color-primary);
}

.result-params-desc {
  margin-top: 12px;
}

.result-params-desc .param-value {
  font-family: Consolas, Monaco, monospace;
  font-size: 14px;
  font-weight: 600;
  color: var(--tool-wb-text-primary, var(--el-text-color-primary));
}

.result-params-desc .param-desc {
  margin-left: 8px;
  font-size: 11px;
  color: var(--el-text-color-placeholder);
}

.actions {
  margin-top: 14px;
}

.summary-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}

.summary-text {
  font-family: Consolas, Monaco, monospace;
  font-size: 15px;
  font-weight: 600;
  color: var(--el-color-primary);
  word-break: break-all;
}

.summary-copy-btn {
  flex-shrink: 0;
  min-width: 24px;
  min-height: 24px;
  padding: 4px;
}

.identity-empty {
  margin: 8px 0 0;
  font-size: 12.5px;
  color: var(--el-text-color-secondary);
}
</style>
