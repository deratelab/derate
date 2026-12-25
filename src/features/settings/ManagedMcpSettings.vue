<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { t, type PlainLocaleMessageKey } from '@/composables/useLocale'
import { writeTextToClipboard } from '@/infrastructure/desktop/clipboard'
import {
  chooseManagedNode,
  disableManagedMcp,
  enableManagedMcp,
  formatManagedMcpTemplate,
  managedMcpStatus,
  managedMcpTemplate,
  recheckManagedNode,
  unavailableManagedMcp,
  type ManagedMcpState,
  type ManagedMcpStatus,
  type ManagedMcpTemplate
} from '@/infrastructure/desktop/managedMcp'

defineOptions({ name: 'ManagedMcpSettings' })

const status = ref<ManagedMcpStatus>(unavailableManagedMcp())
const busy = ref(false)
const notice = ref<PlainLocaleMessageKey>()
const template = ref<ManagedMcpTemplate | null>(null)
const format = ref<'json' | 'toml'>('json')
const preview = computed(() =>
  template.value ? formatManagedMcpTemplate(template.value, format.value) : ''
)
const canChoose = computed(
  () => status.value.supported && ['unconfigured', 'disabled'].includes(status.value.state)
)
const canRecheck = computed(
  () =>
    status.value.supported &&
    status.value.nodeSelected &&
    ['disabled', 'enabled'].includes(status.value.state)
)
const canDisable = computed(
  () => status.value.supported && ['enabled', 'stopping'].includes(status.value.state)
)
const canTemplate = computed(
  () => status.value.supported && (status.value.state === 'enabled' || status.value.canEnable)
)
const stateKeys: Record<ManagedMcpState, PlainLocaleMessageKey> = {
  unconfigured: 'settings.mcp-unconfigured',
  disabled: 'settings.mcp-disabled',
  enabled: 'settings.mcp-enabled',
  stopping: 'settings.mcp-stopping',
  unavailable: 'settings.mcp-unavailable'
}
const errorKeys: Readonly<Record<string, PlainLocaleMessageKey>> = {
  'managed-unavailable': 'settings.mcp-unavailable',
  'managed-platform-unavailable': 'settings.mcp-platform-unavailable',
  'managed-dialog-busy': 'settings.mcp-dialog-busy',
  'managed-observation-unavailable': 'settings.mcp-observation-unavailable',
  'runtime-node-not-selected': 'settings.mcp-node-not-selected',
  'runtime-recheck-required': 'settings.mcp-recheck-required',
  'managed-disabled': 'settings.mcp-disabled',
  'managed-child-stop-incomplete': 'settings.mcp-stop-incomplete',
  'managed-materials-unavailable': 'settings.mcp-materials',
  'managed-materials-integrity-invalid': 'settings.mcp-materials',
  'runtime-file-unavailable': 'settings.mcp-node-missing',
  'runtime-acl-untrusted': 'settings.mcp-permission',
  'runtime-path-invalid': 'settings.mcp-permission',
  'runtime-architecture-invalid': 'settings.mcp-unsupported',
  'runtime-version-invalid': 'settings.mcp-unsupported',
  'runtime-integrity-invalid': 'settings.mcp-integrity',
  'runtime-signature-invalid': 'settings.mcp-integrity',
  'runtime-self-check-timeout': 'settings.mcp-timeout',
  'runtime-self-check-failed': 'settings.mcp-check-failed',
  'runtime-start-failed': 'settings.mcp-check-failed',
  'runtime-environment-invalid': 'settings.mcp-check-failed'
}
const reason = computed(() =>
  status.value.code ? t(errorKeys[status.value.code] ?? 'settings.mcp-unavailable') : ''
)

async function act(action: () => Promise<ManagedMcpStatus>): Promise<void> {
  if (busy.value) return
  busy.value = true
  notice.value = undefined
  try {
    const result = await action()
    if (result.cancelled) {
      const next = { ...result }
      delete next.cancelled
      status.value = next
      if (!next.canEnable && next.state !== 'enabled') template.value = null
      notice.value = 'settings.mcp-choose-cancelled'
      return
    }
    status.value = result
    template.value = null
  } finally {
    busy.value = false
  }
}
onMounted(() => {
  void act(managedMcpStatus)
})

async function loadTemplate(): Promise<void> {
  if (busy.value || !canTemplate.value) return
  busy.value = true
  notice.value = undefined
  try {
    template.value = await managedMcpTemplate()
    if (!template.value) notice.value = 'settings.mcp-template-unavailable'
  } finally {
    busy.value = false
  }
}
async function copyTemplate(): Promise<void> {
  if (busy.value || !preview.value) return
  busy.value = true
  notice.value = undefined
  try {
    const result = await writeTextToClipboard(preview.value)
    notice.value = result.ok ? 'settings.mcp-template-copied' : 'settings.mcp-copy-failed'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section
    class="managed-settings"
    :aria-label="t('settings.mcp-title')"
    :aria-busy="busy"
    data-testid="managed-mcp-settings"
  >
    <h3>{{ t('settings.mcp-title') }}</h3>
    <p>{{ t('settings.mcp-scope') }}</p>
    <p class="mcp-warning">{{ t('settings.mcp-provider-warning') }}</p>
    <dl class="mcp-status" aria-live="polite">
      <dt>{{ t('settings.mcp-status') }}</dt>
      <dd data-testid="managed-mcp-status">{{ t(stateKeys[status.state]) }}</dd>
      <dt>{{ t('settings.mcp-node') }}</dt>
      <dd>{{
        status.nodeSelected ? t('settings.mcp-node-selected') : t('settings.mcp-node-not-selected')
      }}</dd>
      <template v-if="status.source">
        <dt>{{ t('settings.mcp-source') }}</dt
        ><dd>{{ t('settings.mcp-official-node') }}</dd>
      </template>
      <template v-if="status.version">
        <dt>{{ t('settings.mcp-last-version') }}</dt
        ><dd>{{ status.version }}</dd>
      </template>
      <template v-if="status.architecture">
        <dt>{{ t('settings.mcp-architecture') }}</dt
        ><dd>{{ status.architecture }}</dd>
      </template>
      <dt>{{ t('settings.mcp-observed-sessions') }}</dt
      ><dd>{{
        status.code === 'managed-observation-unavailable'
          ? t('settings.unavailable')
          : status.observedSessions
      }}</dd>
    </dl>
    <p v-if="status.source">{{ t('settings.mcp-last-verification') }}</p>
    <p v-if="reason" role="status" data-testid="managed-mcp-reason">{{ reason }}</p>
    <p>{{ t('settings.mcp-node-notice') }}</p>
    <div class="mcp-actions">
      <button
        type="button"
        data-testid="managed-mcp-choose"
        :disabled="busy || !canChoose"
        @click="act(chooseManagedNode)"
        >{{ t('settings.mcp-choose-node') }}</button
      >
      <button
        type="button"
        data-testid="managed-mcp-recheck"
        :disabled="busy || !canRecheck"
        @click="act(recheckManagedNode)"
        >{{ t('settings.mcp-recheck') }}</button
      >
      <button
        type="button"
        data-testid="managed-mcp-refresh"
        :disabled="busy"
        @click="act(managedMcpStatus)"
        >{{ t('settings.mcp-refresh') }}</button
      >
    </div>
    <div class="mcp-actions">
      <button
        type="button"
        data-testid="managed-mcp-enable"
        :disabled="busy || !status.canEnable"
        @click="act(enableManagedMcp)"
        >{{ t('settings.mcp-enable') }}</button
      >
      <button
        type="button"
        data-testid="managed-mcp-disable"
        :disabled="busy || !canDisable"
        @click="act(disableManagedMcp)"
        >{{
          status.state === 'stopping' ? t('settings.mcp-retry-stop') : t('settings.mcp-disable')
        }}</button
      >
    </div>
    <p
      v-if="
        status.state === 'enabled' &&
        status.observedSessions === 0 &&
        status.code !== 'managed-observation-unavailable'
      "
      >{{ t('settings.mcp-waiting') }}</p
    >
    <p v-if="status.state === 'stopping' && status.code !== 'managed-child-stop-incomplete'">{{
      t('settings.mcp-stop-incomplete')
    }}</p>
    <p>{{ t('settings.mcp-change-runtime') }}</p>
    <fieldset class="mcp-catalog">
      <legend>{{ t('settings.mcp-catalog') }}</legend>
      <label
        ><input type="checkbox" disabled :checked="false" />{{
          t('settings.mcp-closed-catalog')
        }}</label
      >
      <label
        ><input type="checkbox" disabled :checked="false" />{{
          t('settings.mcp-active-catalog')
        }}</label
      >
      <p>{{ t('settings.mcp-catalog-unavailable') }}</p>
    </fieldset>
    <h4>{{ t('settings.mcp-template') }}</h4>
    <p>{{ t('settings.mcp-template-notice') }}</p>
    <p>{{ t('settings.mcp-client-help') }}</p>
    <div class="mcp-actions">
      <label for="mcp-template-format">{{ t('settings.mcp-template-format') }}</label>
      <select id="mcp-template-format" v-model="format" :disabled="busy">
        <option value="json">JSON</option>
        <option value="toml">TOML (Codex)</option>
      </select>
      <button
        type="button"
        :disabled="busy || !canTemplate"
        data-testid="managed-mcp-preview"
        @click="loadTemplate"
        >{{ t('settings.mcp-preview') }}</button
      >
      <button
        type="button"
        :disabled="busy || !preview"
        data-testid="managed-mcp-copy"
        @click="copyTemplate"
        >{{ t('settings.mcp-copy') }}</button
      >
    </div>
    <textarea
      v-if="preview"
      :value="preview"
      readonly
      rows="8"
      :aria-label="t('settings.mcp-template')"
      data-testid="managed-mcp-template"
    ></textarea>
    <p v-if="busy" role="status">{{ t('settings.mcp-working') }}</p>
    <p v-if="notice" role="status" data-testid="managed-mcp-notice">{{ t(notice) }}</p>
  </section>
</template>

<style scoped lang="scss">
.managed-settings {
  min-width: 0;
  line-height: 1.5;
}

.managed-settings h3,
.managed-settings h4 {
  margin: 0 0 8px;
}

.managed-settings h4 {
  margin-top: 16px;
}

.managed-settings p {
  margin: 8px 0;
  font-size: 13px;
  color: var(--tool-wb-text-secondary);
}

.managed-settings .mcp-warning {
  color: var(--el-color-warning);
}

.mcp-status {
  display: grid;
  grid-template-columns: minmax(100px, 1fr) minmax(100px, 2fr);
  gap: 6px 12px;
  font-size: 13px;
}

.mcp-status dt {
  color: var(--tool-wb-text-secondary);
}

.mcp-status dd {
  margin: 0;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.mcp-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  margin: 8px 0;
}

.mcp-actions button,
.mcp-actions select {
  min-height: 32px;
  padding: 5px 9px;
  color: var(--tool-wb-text-primary);
  background: var(--tool-wb-surface);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-control, 6px);
}

.mcp-actions button:not(:disabled) {
  cursor: pointer;
}

.mcp-actions button:disabled,
.mcp-actions select:disabled {
  opacity: 0.55;
}

.mcp-actions button:focus-visible,
.mcp-actions select:focus-visible,
.managed-settings textarea:focus-visible {
  outline: 2px solid var(--tool-wb-accent, var(--el-color-primary));
  outline-offset: 2px;
}

.mcp-catalog {
  display: grid;
  gap: 4px;
  min-width: 0;
  padding: 8px 12px;
  margin: 12px 0;
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-control, 6px);
}

.managed-settings textarea {
  width: 100%;
  padding: 8px 10px;
  font-family: var(--tool-font-mono);
  font-size: 12.5px;
  color: var(--tool-wb-text-primary);
  background: var(--tool-wb-surface);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-control, 6px);
  box-sizing: border-box;
}
</style>
