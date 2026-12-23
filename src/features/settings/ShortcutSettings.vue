<script setup lang="ts">
import { translatedTool } from '@/app/router/tool-display'
import { tr } from '@/composables/useLocale'
import {
  quickToolShortcutLabel,
  TOOL_SEARCH_KEY,
  useQuickTools
} from '@/app/shell/useGlobalShortcuts'

const quickTools = useQuickTools()
const searchKey = TOOL_SEARCH_KEY.toUpperCase()
</script>

<template>
  <h3 class="shortcut-title">{{ tr('快捷键', 'Shortcuts') }}</h3>
  <div class="shortcut-groups">
    <section :aria-label="tr('全局导航', 'Global navigation')">
      <h4>{{ tr('全局导航', 'Global navigation') }}</h4>
      <dl>
        <dt><kbd>Ctrl+{{ searchKey }}</kbd> / <kbd>⌘+{{ searchKey }}</kbd></dt>
        <dd>{{ tr('打开或关闭工具搜索', 'Open or close tool search') }}</dd>
        <dt><kbd>↑</kbd> <kbd>↓</kbd> <kbd>Enter</kbd> <kbd>Esc</kbd></dt>
        <dd>{{ tr('在工具搜索中选择、打开或关闭', 'Select, open, or close in tool search') }}</dd>
        <template v-for="(tool, index) in quickTools" :key="tool.id">
          <dt><kbd>{{ quickToolShortcutLabel(index) }}</kbd></dt>
          <dd>{{ tr(`打开${tool.name}`, `Open ${translatedTool(tool).name}`) }}</dd>
        </template>
      </dl>
    </section>
    <section :aria-label="tr('物料选型', 'Part selection')">
      <h4>{{ tr('物料选型', 'Part selection') }}</h4>
      <dl>
        <dt><kbd>Ctrl+Enter</kbd> / <kbd>⌘+Enter</kbd></dt>
        <dd>{{ tr('在智能选型或 BOM 多行输入框中提交', 'Submit smart selection or BOM multiline input') }}</dd>
        <dt><kbd>Enter</kbd></dt>
        <dd>{{ tr('提交品类页的单行模糊查询或料号解析', 'Submit category query or part number parsing') }}</dd>
      </dl>
    </section>
    <section :aria-label="tr('电路计算', 'Circuit calculation')">
      <h4>{{ tr('电路计算', 'Circuit calculation') }}</h4>
      <dl>
        <dt><kbd>Ctrl+Enter</kbd></dt>
        <dd>{{ tr('在 RC 吸收电路或纹波估算的参数区执行计算', 'Calculate in RC snubber or ripple estimation parameters') }}</dd>
        <dt><kbd>↑</kbd> <kbd>↓</kbd></dt>
        <dd>{{ tr('在 Buck 或 Boost 的工作负载输入框中调整负载', 'Adjust load in Buck or Boost load input') }}</dd>
      </dl>
    </section>
    <section :aria-label="tr('串口调试', 'Serial communication')">
      <h4>{{ tr('串口调试', 'Serial communication') }}</h4>
      <dl>
        <dt><kbd>Enter</kbd></dt>
        <dd>{{ tr('在发送输入框中单次发送', 'Send once from the send input') }}</dd>
        <dt><kbd>↑</kbd> <kbd>↓</kbd></dt>
        <dd>{{ tr('在发送输入框中回溯最近手动发送历史', 'Recall recent manual send history') }}</dd>
      </dl>
    </section>
  </div>
</template>

<style scoped>
.shortcut-title,
.shortcut-groups h4 {
  margin: 0 0 8px;
}

.shortcut-groups {
  display: grid;
  gap: 16px;
}

.shortcut-groups dl {
  display: grid;
  grid-template-columns: minmax(112px, max-content) minmax(0, 1fr);
  gap: 8px 14px;
  margin: 0;
}

.shortcut-groups dd {
  margin: 0;
  color: var(--tool-wb-text-secondary);
}

.shortcut-groups kbd {
  padding: 1px 4px;
  border: 1px solid var(--tool-wb-border);
  border-radius: 3px;
}
</style>
