<script setup lang="ts">
import { translatedTool } from '@/app/router/tool-display'
import { t } from '@/composables/useLocale'
import {
  quickToolShortcutLabel,
  TOOL_SEARCH_KEY,
  useQuickTools
} from '@/app/shell/useGlobalShortcuts'

const quickTools = useQuickTools()
const searchKey = TOOL_SEARCH_KEY.toUpperCase()
</script>

<template>
  <h3 class="shortcut-title">{{ t('settings.shortcuts') }}</h3>
  <div class="shortcut-groups">
    <section :aria-label="t('settings.global-navigation')">
      <h4>{{ t('settings.global-navigation') }}</h4>
      <dl>
        <dt
          ><kbd>Ctrl+{{ searchKey }}</kbd> / <kbd>⌘+{{ searchKey }}</kbd></dt
        >
        <dd>{{ t('settings.open-or-close-tool-search') }}</dd>
        <dt><kbd>↑</kbd> <kbd>↓</kbd> <kbd>Enter</kbd> <kbd>Esc</kbd></dt>
        <dd>{{ t('settings.select-open-or-close-in-tool-search') }}</dd>
        <template v-for="(tool, index) in quickTools" :key="tool.id">
          <dt
            ><kbd>{{ quickToolShortcutLabel(index) }}</kbd></dt
          >
          <dd>{{
            t('settings.open-tool-shortcut', { tool: String(translatedTool(tool).name) })
          }}</dd>
        </template>
      </dl>
    </section>
    <section :aria-label="t('settings.part-selection')">
      <h4>{{ t('settings.part-selection') }}</h4>
      <dl>
        <dt><kbd>Ctrl+Enter</kbd> / <kbd>⌘+Enter</kbd></dt>
        <dd>{{ t('settings.submit-smart-selection-or-bom-multiline-input') }}</dd>
        <dt><kbd>Enter</kbd></dt>
        <dd>{{ t('settings.submit-category-query-or-part-number-parsing') }}</dd>
        <dt><kbd>Shift+Enter</kbd></dt>
        <dd>{{ t('settings.smart-new-line') }}</dd>
      </dl>
    </section>
    <section :aria-label="t('settings.circuit-calculation')">
      <h4>{{ t('settings.circuit-calculation') }}</h4>
      <dl>
        <dt><kbd>↑</kbd> <kbd>↓</kbd></dt>
        <dd>{{ t('settings.adjust-load-in-buck-or-boost-load-input') }}</dd>
      </dl>
    </section>
    <section :aria-label="t('settings.serial-communication')">
      <h4>{{ t('settings.serial-communication') }}</h4>
      <dl>
        <dt><kbd>Enter</kbd></dt>
        <dd>{{ t('settings.send-once-from-the-send-input') }}</dd>
        <dt><kbd>↑</kbd> <kbd>↓</kbd></dt>
        <dd>{{ t('settings.recall-recent-manual-send-history') }}</dd>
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
  border-radius: var(--tool-radius-sm);
}
</style>
