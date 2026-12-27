<script setup lang="ts">
import { t } from '@/composables/useLocale'
import { calculatorText } from './calculator-language'
import { computed } from 'vue'
import { copyCalcResult } from './copyCalcResult'
import type { CalcResult, CalcResultGroup } from './presentation/common'
import { Loading } from '@element-plus/icons-vue'

/**
 * 通用计算结果展示面板
 *
 * 接收 CalcResultGroup[] 格式的数据，分组展示计算结果：
 * - 每 group 一个 el-descriptions border；
 * - 关键推荐项（推荐电感/电容/吸收 R/C/总纹波等）以「大号高亮块」呈现；
 * - 结果值点击复制（navigator.clipboard + ElMessage.success）。
 */

defineOptions({ name: 'CalcResultPanel' })

export type ResultItem = CalcResult
export type ResultGroup = CalcResultGroup

const props = defineProps<{
  groups: ResultGroup[]
  loading?: boolean
  basis?: string
  stale?: boolean
  /** 动作回调层防御性复制门禁；返回 false 时拦截复制 */
  canCopy?: () => boolean
}>()

function isHighlightItem(item: ResultItem): boolean {
  return item.highlight === true
}

/** 每个分组的重点项（大号高亮块） */
function highlightItems(group: ResultGroup): ResultItem[] {
  return group.items.filter(isHighlightItem)
}

/** 每个分组的普通项（el-descriptions 展示） */
function normalItems(group: ResultGroup): ResultItem[] {
  return group.items.filter((item) => !isHighlightItem(item))
}

/** 复制结果值 */
async function copyValue(item: ResultItem) {
  if ((props.canCopy && !props.canCopy()) || !hasContent.value) return
  const text = `${item.value}${item.unit ? ' ' + item.unit : ''}`
  await copyCalcResult(text)
}

/** 是否有任何可展示内容 */
const hasContent = computed(() => props.groups.some((g) => g.items.length > 0))
</script>

<template>
  <div class="calc-result-panel">
    <!-- 加载中 -->
    <div v-if="loading" class="result-loading">
      <el-icon class="is-loading"><Loading /></el-icon>
      <span>{{ t('calculator.calculating') }}</span>
    </div>

    <!-- 结果 -->
    <template v-else>
      <div v-if="basis" class="result-basis" data-testid="calculation-basis">
        <strong>{{
          stale
            ? t('calculator.previous-result-inputs-changed-calculate-again')
            : t('calculator.calculation-basis')
        }}</strong>
        <p>{{ basis }}</p>
      </div>
      <div v-for="(group, gi) in groups" :key="gi" class="result-group">
        <div class="result-group-head">
          <h3 class="result-group-title">{{ calculatorText(group.title) }}</h3>
          <slot v-if="gi === 0" name="header-actions"></slot>
        </div>

        <!-- 关键推荐项：大号高亮块 -->
        <div v-if="highlightItems(group).length > 0" class="result-highlight-grid">
          <div
            v-for="(item, hi) in highlightItems(group)"
            :key="hi"
            class="result-highlight-card"
            :title="t('calculator.copy') + item.value + (item.unit ? ' ' + item.unit : '')"
            @click="copyValue(item)"
          >
            <div class="result-highlight-label">{{ calculatorText(item.label) }}</div>
            <div class="result-highlight-value wb-tabular">
              {{ item.value
              }}<span v-if="item.unit" class="result-unit">{{ ' ' + item.unit }}</span>
            </div>
            <div v-if="item.description" class="result-item-desc">{{
              calculatorText(item.description ?? '')
            }}</div>
          </div>
        </div>

        <!-- 普通项：el-descriptions -->
        <el-descriptions
          v-if="normalItems(group).length > 0"
          :column="2"
          border
          size="small"
          class="result-descriptions"
        >
          <el-descriptions-item
            v-for="(item, ii) in normalItems(group)"
            :key="ii"
            :label="calculatorText(item.label)"
          >
            <span
              class="result-value-copy"
              :title="t('calculator.copy') + item.value + (item.unit ? ' ' + item.unit : '')"
              @click="copyValue(item)"
            >
              {{ item.value
              }}<span v-if="item.unit" class="result-unit">{{ ' ' + item.unit }}</span>
            </span>
            <div v-if="item.description" class="result-item-desc">{{
              calculatorText(item.description ?? '')
            }}</div>
          </el-descriptions-item>
        </el-descriptions>
      </div>

      <el-empty
        v-if="!hasContent"
        :description="t('calculator.no-calculation-results')"
        :image-size="80"
      />
    </template>
  </div>
</template>

<style scoped>
.calc-result-panel {
  overflow: hidden;
  background: var(--el-bg-color, #fff);
  border: 1px solid var(--el-border-color-light, #e4e7ed);
  border-radius: var(--tool-radius-card);
}

.result-basis {
  padding: 16px;
  font-size: 12px;
  overflow-wrap: anywhere;
}

.result-basis p {
  margin-bottom: 0;
}

.result-loading {
  display: flex;
  padding: 48px 24px;
  font-size: 14px;
  color: var(--el-text-color-secondary);
  text-align: center;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.result-group {
  padding: var(--tool-card-padding);
}

.result-group + .result-group {
  border-top: 1px solid var(--el-border-color-lighter, #ebeef5);
}

.result-group-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 12px;
}

.result-group-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--el-color-primary);
}

/* 关键推荐项高亮块 */
.result-highlight-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 12px;
  margin-bottom: 14px;
}

.result-highlight-card {
  padding: var(--tool-card-padding-compact);
  cursor: pointer;
  background: var(--tool-wb-raised);
  border: 1px solid var(--el-color-primary-light-7);
  border-radius: var(--tool-radius-card);
  transition:
    border-color 0.15s,
    box-shadow 0.15s;
}

.result-highlight-card:hover {
  border-color: var(--el-color-primary);
  box-shadow: var(--tool-shadow-card);
}

.result-highlight-label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.result-highlight-value {
  margin-top: 6px;
  font-family: var(--tool-font-mono);
  font-size: 24px;
  font-weight: 700;
  color: var(--tool-wb-accent);
  word-break: break-all;
}

/* 普通项 */
.result-value-copy {
  font-family: var(--tool-font-mono);
  font-size: 14px;
  font-weight: 600;
  color: var(--el-text-color-primary);
  word-break: break-all;
  cursor: pointer;
}

.result-value-copy:hover {
  color: var(--el-color-primary);
}

.result-unit {
  margin-left: 4px;
  font-size: 12px;
  font-weight: 500;
  color: var(--el-text-color-secondary);
}

.result-item-desc {
  margin-top: 2px;
  font-size: 11px;
  line-height: 1.4;
  color: var(--el-text-color-placeholder);
}
</style>
