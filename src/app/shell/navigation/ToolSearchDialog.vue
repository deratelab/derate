<script setup lang="ts">
import { tr, t } from '@/composables/useLocale'
/**
 * 全局工具搜索弹窗
 *
 * 纯展示组件：搜索框 + 候选列表 + 键盘高亮。
 * 数据与键盘导航由 useGlobalShortcuts 持有（Ctrl+K 唤起、↑/↓/Enter/Esc）。
 */
import { ref, watch } from 'vue'
import type { ScrollbarInstance } from 'element-plus'
import { Search } from '@element-plus/icons-vue'
import { TOOL_CATEGORY_LABELS, type ToolModule } from '@/types/tool'
import { quickToolShortcutLabel, type ToolSearchEntry } from '@/app/shell/useGlobalShortcuts'
import ToolIcon from '@/components/ui/ToolIcon.vue'

defineOptions({ name: 'ToolSearchDialog' })

const props = defineProps<{
  /** 弹窗可见性（v-model） */
  modelValue: boolean
  /** 搜索关键词（v-model:keyword） */
  keyword: string
  /** 搜索候选工具列表（已过滤，由父级计算） */
  tools: ToolSearchEntry[]
  quickTools: ToolModule[]
  /** 当前选中下标 */
  activeIndex: number
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void
  (e: 'update:keyword', v: string): void
  (e: 'update:activeIndex', v: number): void
  (e: 'select', tool: ToolSearchEntry): void
}>()

/** 输入框宿主元素（@opened 后聚焦内部 input） */
const searchBox = ref<HTMLElement | null>(null)
const resultsScrollbar = ref<ScrollbarInstance>()

function onDialogOpened() {
  searchBox.value?.querySelector('input')?.focus()
}

function shortcutText(toolId: string): string {
  const slot = props.quickTools.findIndex((tool) => tool.id === toolId)
  return quickToolShortcutLabel(slot)
}

watch(
  [() => props.activeIndex, () => props.tools],
  () => {
    const active = resultsScrollbar.value?.wrapRef?.querySelector('.search-item.is-active')
    active?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  },
  { flush: 'post' }
)
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="t('app.tool-search')"
    width="560px"
    class="tool-search-dialog"
    :close-on-click-modal="true"
    @update:model-value="emit('update:modelValue', $event)"
    @opened="onDialogOpened"
  >
    <div class="search-box" ref="searchBox">
      <el-input
        :model-value="keyword"
        :prefix-icon="Search"
        :placeholder="t('app.search-tools-by-name-or-description-ctrl-k')"
        clearable
        @input="(v: string) => emit('update:keyword', v)"
      />
    </div>

    <el-scrollbar ref="resultsScrollbar" class="search-list" max-height="360px">
      <el-empty
        v-if="tools.length === 0"
        :description="t('app.no-matching-tools-or-settings')"
        :image-size="72"
      />
      <div
        v-for="(tool, index) in tools"
        v-else
        :key="tool.id"
        class="search-item"
        :class="{ 'is-active': index === activeIndex }"
        @mousemove="emit('update:activeIndex', index)"
        @click="emit('select', tool)"
      >
        <span class="search-item-icon">
          <ToolIcon :icon="tool.icon" :name="tool.name" />
        </span>
        <span class="search-item-body">
          <span class="search-item-name">{{ tool.name }}</span>
          <span class="search-item-desc">{{ tool.description }}</span>
        </span>
        <span class="search-item-meta">
          <el-tag size="small" type="info" effect="plain">
            {{
              tool.category
                ? tr(
                    TOOL_CATEGORY_LABELS[tool.category],
                    {
                      'part-number': 'Part selection',
                      'circuit-calc': 'Circuits',
                      communication: 'Communication'
                    }[tool.category]
                  )
                : t('app.settings-2')
            }}
          </el-tag>
          <kbd v-if="shortcutText(tool.id)" class="search-item-kbd">{{
            shortcutText(tool.id)
          }}</kbd>
        </span>
      </div>
    </el-scrollbar>

    <div class="search-footer">
      <span><kbd>↑</kbd><kbd>↓</kbd> {{ t('app.select') }}</span>
      <span><kbd>Enter</kbd> {{ t('app.open') }}</span>
      <span><kbd>Esc</kbd> {{ t('app.close') }}</span>
    </div>
  </el-dialog>
</template>

<style scoped>
.search-box {
  margin-bottom: 10px;
}

.search-list {
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-control);
}

.search-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: var(--tool-card-padding-compact);
  cursor: pointer;
  border-bottom: 1px solid var(--tool-wb-border);
  transition: background-color 0.15s;
}

.search-item:last-child {
  border-bottom: none;
}

.search-item:hover {
  background: var(--tool-wb-hover);
}

.search-item.is-active {
  background: var(--tool-wb-selected);
  box-shadow: inset 3px 0 0 var(--tool-wb-accent);
}

.search-item.is-active .search-item-icon {
  color: var(--tool-wb-accent-contrast);
  background: var(--tool-wb-accent);
}

.search-item.is-active .search-item-name {
  color: var(--tool-wb-accent);
}

.search-item.is-active .search-item-desc {
  color: var(--tool-wb-text-secondary);
}

.search-item-icon {
  display: inline-flex;
  width: 32px;
  height: 32px;
  font-size: 16px;
  color: var(--tool-wb-accent);
  background: var(--tool-wb-selected);
  border-radius: var(--tool-radius-control);
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.search-item-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.search-item-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--tool-wb-text-primary);
}

.search-item-desc {
  overflow: hidden;
  font-size: 12px;
  color: var(--tool-wb-text-secondary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.search-item-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.search-item-kbd {
  padding: 1px 5px;
  font-size: 11px;
  color: var(--tool-wb-text-secondary);
  background: var(--tool-wb-surface);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-sm);
}

.search-footer {
  display: flex;
  gap: 14px;
  margin-top: 10px;
  font-size: 12px;
  color: var(--tool-wb-text-secondary);
}

.search-footer kbd {
  padding: 0 4px;
  margin: 0 2px;
  font-size: 11px;
  color: var(--tool-wb-text-primary);
  background: var(--tool-wb-surface);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-sm);
}
</style>
