<script setup lang="ts">
import {
  quickToolShortcutLabel,
  TOOL_SEARCH_KEY,
  useQuickTools
} from '@/composables/useGlobalShortcuts'

const quickTools = useQuickTools()
const searchKey = TOOL_SEARCH_KEY.toUpperCase()
</script>

<template>
  <h3 class="shortcut-title">快捷键</h3>
  <div class="shortcut-groups">
    <section aria-label="全局导航">
      <h4>全局导航</h4>
      <dl>
        <dt><kbd>Ctrl+{{ searchKey }}</kbd> / <kbd>⌘+{{ searchKey }}</kbd></dt>
        <dd>打开或关闭工具搜索</dd>
        <dt><kbd>↑</kbd> <kbd>↓</kbd> <kbd>Enter</kbd> <kbd>Esc</kbd></dt>
        <dd>在工具搜索中选择、打开或关闭</dd>
        <template v-for="(tool, index) in quickTools" :key="tool.id">
          <dt><kbd>{{ quickToolShortcutLabel(index) }}</kbd></dt>
          <dd>打开{{ tool.name }}</dd>
        </template>
      </dl>
    </section>
    <section aria-label="物料选型">
      <h4>物料选型</h4>
      <dl>
        <dt><kbd>Ctrl+Enter</kbd> / <kbd>⌘+Enter</kbd></dt>
        <dd>在智能选型或 BOM 多行输入框中提交</dd>
        <dt><kbd>Enter</kbd></dt>
        <dd>提交品类页的单行模糊查询或料号解析</dd>
      </dl>
    </section>
    <section aria-label="电路计算">
      <h4>电路计算</h4>
      <dl>
        <dt><kbd>Ctrl+Enter</kbd></dt>
        <dd>在 RC 吸收电路或纹波估算的参数区执行计算</dd>
        <dt><kbd>↑</kbd> <kbd>↓</kbd></dt>
        <dd>在 Buck 或 Boost 的工作负载输入框中调整负载</dd>
      </dl>
    </section>
    <section aria-label="串口调试">
      <h4>串口调试</h4>
      <dl>
        <dt><kbd>Enter</kbd></dt>
        <dd>在发送输入框中单次发送</dd>
        <dt><kbd>↑</kbd> <kbd>↓</kbd></dt>
        <dd>在发送输入框中回溯最近手动发送历史</dd>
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
