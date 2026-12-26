<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Connection, CopyDocument, Setting } from '@element-plus/icons-vue'
import { t, type PlainLocaleMessageKey } from '@/composables/useLocale'
import { writeTextToClipboard } from '@/infrastructure/desktop/clipboard'
import {
  chooseManagedNode,
  detectManagedNodes,
  disableManagedMcp,
  enableManagedMcp,
  formatManagedMcpTemplate,
  managedMcpStatus,
  managedMcpTemplate,
  recheckManagedNode,
  selectDetectedManagedNode,
  unavailableManagedMcp,
  type DetectedManagedNode,
  type ManagedMcpState,
  type ManagedMcpStatus,
  type ManagedMcpTemplate
} from '@/infrastructure/desktop/managedMcp'
import { managedMcpGuideCopy, managedMcpSteps } from './managedMcpGuide'

defineOptions({ name: 'ManagedMcpSettings' })

const status = ref<ManagedMcpStatus>(unavailableManagedMcp())
const busy = ref(false)
const notice = ref<PlainLocaleMessageKey>()
const template = ref<ManagedMcpTemplate | null>(null)
const format = ref<'json' | 'toml'>('json')
const detected = ref<DetectedManagedNode[]>([])
const detectedChecked = ref(false)

const preview = computed(() =>
  template.value ? formatManagedMcpTemplate(template.value, format.value) : ''
)
const guideCopy = computed(() => managedMcpGuideCopy(status.value.catalogAvailable))
const steps = computed(() =>
  managedMcpSteps({
    supported: status.value.supported,
    state: status.value.state,
    nodeSelected: status.value.nodeSelected,
    canEnable: status.value.canEnable,
    templateLoaded: template.value !== null
  })
)
const stepStateById = computed(() => {
  const map = { runtime: 'upcoming', service: 'upcoming', client: 'upcoming' } as Record<
    'runtime' | 'service' | 'client',
    string
  >
  for (const step of steps.value) map[step.id] = step.state
  return map
})
const tryPrompt = computed(() => t(guideCopy.value.tryPromptKey))
const canChoose = computed(
  () => status.value.supported && ['unconfigured', 'disabled'].includes(status.value.state)
)
const canDetect = computed(
  () =>
    status.value.supported &&
    ['unconfigured', 'disabled', 'unavailable'].includes(status.value.state) &&
    status.value.code !== 'managed-platform-unavailable'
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
const runtimeBadgeText = computed(() => {
  if (status.value.version && status.value.architecture) {
    return `v${status.value.version} · ${status.value.architecture}`
  }
  if (status.value.nodeSelected) return t('settings.mcp-node-recheck-badge')
  return t('settings.mcp-node-not-selected')
})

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
function messageForCode(code?: string): string {
  return code ? t(errorKeys[code] ?? 'settings.mcp-unavailable') : ''
}
const reason = computed(() => messageForCode(status.value.code))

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

async function detectNodes(): Promise<void> {
  if (busy.value || !canDetect.value) return
  busy.value = true
  notice.value = undefined
  try {
    const list = await detectManagedNodes()
    if (list === null) {
      notice.value = 'settings.mcp-detect-failed'
      return
    }
    detected.value = list
    detectedChecked.value = true
    notice.value = list.length ? 'settings.mcp-detect-done' : 'settings.mcp-detect-empty'
  } finally {
    busy.value = false
  }
}

async function useDetected(item: DetectedManagedNode): Promise<void> {
  if (!item.eligible || !item.token || !canChoose.value) return
  const token = item.token
  await act(() => selectDetectedManagedNode(token))
}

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

async function copyTryPrompt(): Promise<void> {
  if (busy.value || !tryPrompt.value) return
  busy.value = true
  notice.value = undefined
  try {
    const result = await writeTextToClipboard(tryPrompt.value)
    notice.value = result.ok ? 'settings.mcp-try-copied' : 'settings.mcp-copy-failed'
  } finally {
    busy.value = false
  }
}

function selectFormat(next: 'json' | 'toml'): void {
  if (busy.value) return
  format.value = next
}

function onFormatKeydown(event: KeyboardEvent): void {
  if (busy.value) return
  if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
    event.preventDefault()
    format.value = format.value === 'json' ? 'toml' : 'json'
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
    event.preventDefault()
    format.value = format.value === 'toml' ? 'json' : 'toml'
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
    <header class="mcp-header">
      <h3>{{ t('settings.mcp-title') }}</h3>
      <p class="mcp-value" data-testid="managed-mcp-value">{{
        t(guideCopy.valuePropositionKey)
      }}</p>
    </header>

    <ol
      class="mcp-steps"
      :aria-label="t('settings.mcp-steps-label')"
      data-testid="managed-mcp-steps"
    >
      <li
        v-for="(step, index) in steps"
        :key="step.id"
        class="mcp-step"
        :class="`is-${step.state}`"
        :data-testid="`managed-mcp-step-${step.id}`"
        :data-step-state="step.state"
        :aria-current="step.state === 'current' ? 'step' : undefined"
      >
        <span class="mcp-step-index" aria-hidden="true">{{ index + 1 }}</span>
        <span class="mcp-step-label">{{ t(step.labelKey) }}</span>
      </li>
    </ol>

    <div v-if="reason" class="mcp-callout" role="status" data-testid="managed-mcp-reason">
      {{ reason }}
    </div>

    <!-- Step 1: Local Node.js runtime -->
    <section
      class="mcp-card"
      :class="`is-${stepStateById.runtime}`"
      data-testid="managed-mcp-card-runtime"
    >
      <div class="mcp-card-head">
        <h4>
          <span class="mcp-card-num" aria-hidden="true">1</span>
          {{ t('settings.mcp-step-runtime') }}
        </h4>
        <span
          class="mcp-pill"
          :class="status.version ? 'is-ready' : status.nodeSelected ? 'is-warn' : 'is-neutral'"
        >
          {{ runtimeBadgeText }}
        </span>
      </div>

      <p class="mcp-card-desc">{{ t('settings.mcp-node-notice') }}</p>

      <div v-if="status.nodeSelected" class="mcp-runtime-box">
        <div v-if="status.nodePath" class="mcp-runtime-path-row">
          <span class="mcp-meta-label">{{ t('settings.mcp-node-path-label') }}</span>
          <code class="mcp-mono-path" data-testid="managed-mcp-node-path">{{
            status.nodePath
          }}</code>
        </div>
        <dl class="mcp-meta-grid">
          <template v-if="status.source">
            <dt>{{ t('settings.mcp-source') }}</dt>
            <dd>{{ t('settings.mcp-official-node') }}</dd>
          </template>
          <template v-if="status.version">
            <dt>{{ t('settings.mcp-last-version') }}</dt>
            <dd>{{ status.version }}</dd>
          </template>
          <template v-if="status.architecture">
            <dt>{{ t('settings.mcp-architecture') }}</dt>
            <dd>{{ status.architecture }}</dd>
          </template>
        </dl>
        <p v-if="status.source" class="mcp-subtle">{{ t('settings.mcp-last-verification') }}</p>
      </div>

      <div class="mcp-actions">
        <button
          type="button"
          :class="{ 'is-primary': !status.nodeSelected }"
          data-testid="managed-mcp-detect"
          :disabled="busy || !canDetect"
          @click="detectNodes"
        >
          {{ t('settings.mcp-detect-node') }}
        </button>
        <button
          type="button"
          :class="{ 'is-primary': !status.nodeSelected && detectedChecked && !detected.length }"
          data-testid="managed-mcp-choose"
          :disabled="busy || !canChoose"
          @click="act(chooseManagedNode)"
        >
          {{ t('settings.mcp-choose-node') }}
        </button>
        <button
          type="button"
          data-testid="managed-mcp-recheck"
          :disabled="busy || !canRecheck"
          @click="act(recheckManagedNode)"
        >
          {{ t('settings.mcp-recheck') }}
        </button>
        <button
          type="button"
          data-testid="managed-mcp-refresh"
          :disabled="busy"
          @click="act(managedMcpStatus)"
        >
          {{ t('settings.mcp-refresh') }}
        </button>
      </div>

      <div v-if="detectedChecked" class="mcp-detected" data-testid="managed-mcp-detected-list">
        <p v-if="!detected.length" class="mcp-subtle">{{ t('settings.mcp-detect-empty-help') }}</p>
        <ul v-else class="mcp-detected-items">
          <li
            v-for="item in detected"
            :key="item.path"
            class="mcp-detected-item"
            :class="{ 'is-eligible': item.eligible }"
          >
            <div class="mcp-detected-info">
              <code class="mcp-mono-path">{{ item.path }}</code>
              <span class="mcp-detected-meta">
                <span v-if="item.version" class="mcp-pill is-neutral">
                  v{{ item.version }}{{ item.architecture ? ` · ${item.architecture}` : '' }}
                </span>
                <span v-if="item.eligible" class="mcp-pill is-ready">
                  {{ t('settings.mcp-detected-eligible') }}
                </span>
                <span v-else class="mcp-pill is-warn">
                  {{ messageForCode(item.code) || t('settings.mcp-unsupported') }}
                </span>
              </span>
            </div>
            <button
              type="button"
              class="is-primary"
              data-testid="managed-mcp-use-detected"
              :disabled="busy || !item.eligible || !canChoose"
              @click="useDetected(item)"
            >
              {{ t('settings.mcp-use-detected') }}
            </button>
          </li>
        </ul>
      </div>

      <details class="mcp-help">
        <summary>{{ t('settings.mcp-node-guide-summary') }}</summary>
        <ul>
          <li>{{ t('settings.mcp-node-guide-version') }}</li>
          <li>{{ t('settings.mcp-node-guide-paths') }}</li>
          <li>{{ t('settings.mcp-change-runtime') }}</li>
        </ul>
      </details>
    </section>

    <!-- Step 2: Service enable/disable & local Catalog boundary -->
    <section
      class="mcp-card"
      :class="`is-${stepStateById.service}`"
      data-testid="managed-mcp-card-service"
    >
      <div class="mcp-card-head">
        <h4>
          <span class="mcp-card-num" aria-hidden="true">2</span>
          {{ t('settings.mcp-step-service') }}
        </h4>
        <span
          class="mcp-pill"
          :class="
            status.state === 'enabled'
              ? 'is-ready'
              : status.state === 'stopping' || status.state === 'unavailable'
                ? 'is-warn'
                : 'is-neutral'
          "
          data-testid="managed-mcp-status"
        >
          {{ t(stateKeys[status.state]) }}
        </span>
      </div>

      <dl class="mcp-status" :aria-label="t('settings.mcp-status')" aria-live="polite">
        <dt>{{ t('settings.mcp-node') }}</dt>
        <dd>{{
          status.nodeSelected
            ? t('settings.mcp-node-selected')
            : t('settings.mcp-node-not-selected')
        }}</dd>
        <dt>{{ t('settings.mcp-observed-sessions') }}</dt>
        <dd>{{
          status.code === 'managed-observation-unavailable'
            ? t('settings.unavailable')
            : status.observedSessions
        }}</dd>
      </dl>

      <div class="mcp-actions">
        <button
          type="button"
          :class="{ 'is-primary': status.canEnable }"
          data-testid="managed-mcp-enable"
          :disabled="busy || !status.canEnable"
          @click="act(enableManagedMcp)"
        >
          {{ t('settings.mcp-enable') }}
        </button>
        <button
          type="button"
          data-testid="managed-mcp-disable"
          :disabled="busy || !canDisable"
          @click="act(disableManagedMcp)"
        >
          {{
            status.state === 'stopping' ? t('settings.mcp-retry-stop') : t('settings.mcp-disable')
          }}
        </button>
      </div>

      <p
        v-if="
          status.state === 'enabled' &&
          status.observedSessions === 0 &&
          status.code !== 'managed-observation-unavailable'
        "
        class="mcp-subtle"
      >
        {{ t('settings.mcp-waiting') }}
      </p>
      <p
        v-if="status.state === 'stopping' && status.code !== 'managed-child-stop-incomplete'"
        class="mcp-subtle"
      >
        {{ t('settings.mcp-stop-incomplete') }}
      </p>

      <div class="mcp-catalog" role="group" :aria-label="t('settings.mcp-catalog')">
        <div class="mcp-catalog-title">{{ t('settings.mcp-catalog') }}</div>
        <div class="mcp-catalog-checks">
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
        </div>
        <p class="mcp-subtle">{{ t('settings.mcp-catalog-unavailable') }}</p>
      </div>

      <p class="mcp-subtle">{{ t('settings.mcp-scope') }}</p>
      <p class="mcp-warning">{{ t('settings.mcp-provider-warning') }}</p>
    </section>

    <!-- Step 3: Client template & try a prompt -->
    <section
      class="mcp-card"
      :class="`is-${stepStateById.client}`"
      data-testid="managed-mcp-card-client"
    >
      <div class="mcp-card-head">
        <h4>
          <span class="mcp-card-num" aria-hidden="true">3</span>
          {{ t('settings.mcp-template') }}
        </h4>
      </div>
      <p class="mcp-card-desc">{{ t('settings.mcp-template-notice') }}</p>
      <p class="mcp-subtle">{{ t('settings.mcp-client-help') }}</p>
      <div
        class="mcp-format-cards"
        role="radiogroup"
        :aria-label="t('settings.mcp-template-format')"
        data-testid="managed-mcp-format-cards"
        @keydown="onFormatKeydown"
      >
        <button
          type="button"
          role="radio"
          class="mcp-format-card"
          :class="{ 'is-selected': format === 'json' }"
          :aria-checked="format === 'json'"
          :disabled="busy"
          data-testid="managed-mcp-format-json"
          @click="selectFormat('json')"
        >
          <span class="mcp-format-icon" aria-hidden="true">
            <Connection />
          </span>
          <span class="mcp-format-text">
            <span class="mcp-format-name">JSON</span>
            <span class="mcp-format-clients">{{ t('settings.mcp-format-json-clients') }}</span>
          </span>
        </button>
        <button
          type="button"
          role="radio"
          class="mcp-format-card"
          :class="{ 'is-selected': format === 'toml' }"
          :aria-checked="format === 'toml'"
          :disabled="busy"
          data-testid="managed-mcp-format-toml"
          @click="selectFormat('toml')"
        >
          <span class="mcp-format-icon" aria-hidden="true">
            <Setting />
          </span>
          <span class="mcp-format-text">
            <span class="mcp-format-name">TOML</span>
            <span class="mcp-format-clients">{{ t('settings.mcp-format-toml-clients') }}</span>
          </span>
        </button>
      </div>
      <div class="mcp-actions">
        <button
          type="button"
          :class="{ 'is-primary': status.state === 'enabled' && !preview }"
          :disabled="busy || !canTemplate"
          data-testid="managed-mcp-preview"
          @click="loadTemplate"
        >
          {{ t('settings.mcp-preview') }}
        </button>
        <button
          type="button"
          :class="{ 'is-primary': Boolean(preview) }"
          :disabled="busy || !preview"
          data-testid="managed-mcp-copy"
          @click="copyTemplate"
        >
          {{ t('settings.mcp-copy') }}
        </button>
      </div>
      <textarea
        v-if="preview"
        :value="preview"
        readonly
        rows="7"
        :aria-label="t('settings.mcp-template')"
        data-testid="managed-mcp-template"
      ></textarea>

      <div class="mcp-try" data-testid="managed-mcp-try-section">
        <h5>{{ t('settings.mcp-try-title') }}</h5>
        <p class="mcp-subtle">{{ t(guideCopy.tryNoteKey) }}</p>
        <div class="mcp-try-row">
          <code class="mcp-try-prompt" data-testid="managed-mcp-try-prompt">{{ tryPrompt }}</code>
          <button
            type="button"
            class="mcp-try-copy"
            :disabled="busy"
            data-testid="managed-mcp-copy-try"
            @click="copyTryPrompt"
          >
            <span class="mcp-try-copy-icon" aria-hidden="true"><CopyDocument /></span>
            <span>{{ t('settings.mcp-try-copy') }}</span>
          </button>
        </div>
      </div>
    </section>

    <p v-if="busy" class="mcp-subtle" role="status">{{ t('settings.mcp-working') }}</p>
    <p v-if="notice" class="mcp-notice" role="status" data-testid="managed-mcp-notice">
      {{ t(notice) }}
    </p>
  </section>
</template>

<style scoped lang="scss">
.managed-settings {
  display: grid;
  gap: 12px;
  min-width: 0;
  line-height: 1.5;
}

.mcp-header h3 {
  margin: 0 0 4px;
  font-size: 16px;
  font-weight: 600;
}

.managed-settings p {
  margin: 6px 0;
  font-size: 13px;
  color: var(--tool-wb-text-secondary);
}

.managed-settings .mcp-value {
  margin: 0;
  font-size: 13.5px;
  font-weight: 500;
  color: var(--tool-wb-text-primary);
}

.managed-settings .mcp-subtle {
  font-size: 12.5px;
  color: var(--tool-wb-text-secondary);
}

.managed-settings .mcp-warning {
  font-size: 12.5px;
  color: var(--el-color-warning);
}

.mcp-notice {
  font-weight: 500;
  color: var(--el-color-primary);
}

.mcp-callout {
  padding: 10px 12px;
  font-size: 13px;
  color: var(--el-color-warning);
  background: var(--tool-wb-canvas);
  border: 1px solid var(--el-color-warning);
  border-radius: var(--tool-radius-control, 6px);
}

.mcp-steps {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  padding: 0;
  margin: 0;
  list-style: none;
}

.mcp-step {
  display: flex;
  gap: 8px;
  align-items: center;
  min-width: 0;
  padding: 8px 10px;
  font-size: 12.5px;
  color: var(--tool-wb-text-secondary);
  background: var(--tool-wb-canvas);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-control, 6px);
}

.mcp-step-index {
  display: inline-flex;
  flex: 0 0 20px;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  font-size: 11.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--tool-wb-text-secondary);
  background: var(--tool-wb-surface);
  border: 1px solid var(--tool-wb-border);
  border-radius: 50%;
}

.mcp-step-label {
  min-width: 0;
  overflow-wrap: anywhere;
}

.mcp-step.is-current {
  color: var(--tool-wb-text-primary);
  border-color: var(--el-color-primary);
}

.mcp-step.is-current .mcp-step-index {
  color: var(--tool-wb-accent-contrast, #fff);
  background: var(--el-color-primary);
  border-color: var(--el-color-primary);
}

.mcp-step.is-done {
  color: var(--tool-wb-text-primary);
  border-color: var(--el-color-success);
}

.mcp-step.is-done .mcp-step-index {
  color: var(--tool-wb-accent-contrast, #fff);
  background: var(--el-color-success);
  border-color: var(--el-color-success);
}

.mcp-step.is-blocked {
  color: var(--tool-wb-text-primary);
  border-color: var(--el-color-warning);
}

.mcp-step.is-blocked .mcp-step-index {
  color: var(--el-color-warning);
  border-color: var(--el-color-warning);
}

.mcp-card {
  display: grid;
  gap: 8px;
  min-width: 0;
  padding: 14px;
  background: var(--tool-wb-surface);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-card, 8px);
}

.mcp-card.is-current {
  border-color: var(--el-color-primary);
}

.mcp-card.is-blocked {
  border-color: var(--el-color-warning);
}

.mcp-card-head {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
}

.mcp-card-head h4 {
  display: inline-flex;
  gap: 8px;
  align-items: center;
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--tool-wb-text-primary);
}

.mcp-card-num {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  font-size: 11.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--tool-wb-text-secondary);
  background: var(--tool-wb-canvas);
  border: 1px solid var(--tool-wb-border);
  border-radius: 50%;
}

.mcp-card-desc {
  margin: 0;
}

.mcp-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  border: 1px solid var(--tool-wb-border);
  border-radius: 999px;
}

.mcp-pill.is-neutral {
  color: var(--tool-wb-text-secondary);
  background: var(--tool-wb-canvas);
}

.mcp-pill.is-ready {
  color: var(--el-color-success);
  background: var(--tool-wb-canvas);
  border-color: var(--el-color-success);
}

.mcp-pill.is-warn {
  color: var(--el-color-warning);
  background: var(--tool-wb-canvas);
  border-color: var(--el-color-warning);
}

.mcp-runtime-box {
  display: grid;
  gap: 8px;
  padding: 10px 12px;
  background: var(--tool-wb-canvas);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-control, 6px);
}

.mcp-runtime-path-row {
  display: grid;
  gap: 4px;
  min-width: 0;
}

.mcp-meta-label {
  font-size: 12px;
  color: var(--tool-wb-text-secondary);
}

.mcp-mono-path {
  min-width: 0;
  font-family: var(--tool-font-mono);
  font-size: 12px;
  color: var(--tool-wb-text-primary);
  overflow-wrap: anywhere;
}

.mcp-meta-grid,
.mcp-status {
  display: grid;
  grid-template-columns: minmax(110px, max-content) minmax(0, 1fr);
  gap: 4px 12px;
  margin: 0;
  font-size: 13px;
}

.mcp-meta-grid dt,
.mcp-status dt {
  color: var(--tool-wb-text-secondary);
}

.mcp-meta-grid dd,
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
}

.mcp-actions button,
.mcp-detected-item button,
.mcp-try-copy {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  min-height: 32px;
  padding: 5px 11px;
  font-size: 13px;
  color: var(--tool-wb-text-primary);
  background: var(--tool-wb-surface);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-control, 6px);
}

.mcp-actions button:not(:disabled),
.mcp-detected-item button:not(:disabled),
.mcp-try-copy:not(:disabled) {
  cursor: pointer;
}

.mcp-actions button:hover:not(:disabled),
.mcp-detected-item button:hover:not(:disabled),
.mcp-try-copy:hover:not(:disabled) {
  background: var(--tool-wb-hover);
}

.mcp-actions button.is-primary:not(:disabled),
.mcp-detected-item button.is-primary:not(:disabled) {
  font-weight: 500;
  color: var(--tool-wb-accent-contrast, #fff);
  background: var(--el-color-primary);
  border-color: var(--el-color-primary);
}

.mcp-actions button:disabled,
.mcp-detected-item button:disabled,
.mcp-try-copy:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.mcp-actions button:focus-visible,
.mcp-detected-item button:focus-visible,
.mcp-format-card:focus-visible,
.mcp-try-copy:focus-visible,
.managed-settings textarea:focus-visible {
  outline: 2px solid var(--tool-wb-accent, var(--el-color-primary));
  outline-offset: 2px;
}

.mcp-detected {
  display: grid;
  gap: 6px;
  padding: 10px 12px;
  background: var(--tool-wb-canvas);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-control, 6px);
}

.mcp-detected-items {
  display: grid;
  gap: 8px;
  padding: 0;
  margin: 0;
  list-style: none;
}

.mcp-detected-item {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px;
  background: var(--tool-wb-surface);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-control, 6px);
}

.mcp-detected-item.is-eligible {
  border-color: var(--el-color-success);
}

.mcp-detected-info {
  display: grid;
  flex: 1 1 240px;
  gap: 4px;
  min-width: 0;
}

.mcp-detected-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}

.mcp-help {
  font-size: 12.5px;
  color: var(--tool-wb-text-secondary);
}

.mcp-help summary {
  color: var(--el-color-primary);
  cursor: pointer;
}

.mcp-help ul {
  padding-left: 18px;
  margin: 6px 0 0;
}

.mcp-help li {
  margin: 4px 0;
}

.mcp-catalog {
  display: grid;
  gap: 6px;
  min-width: 0;
  padding: 10px 12px;
  background: var(--tool-wb-canvas);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-control, 6px);
}

.mcp-catalog-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--tool-wb-text-primary);
}

.mcp-catalog-checks {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 16px;
  font-size: 13px;
  color: var(--tool-wb-text-secondary);
}

.mcp-catalog-checks label {
  display: inline-flex;
  gap: 6px;
  align-items: center;
}

.mcp-format-cards {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.mcp-format-card {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  min-width: 0;
  padding: 10px 12px;
  color: var(--tool-wb-text-primary);
  text-align: left;
  cursor: pointer;
  background: var(--tool-wb-surface);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-control, 6px);
}

.mcp-format-card:hover:not(:disabled) {
  background: var(--tool-wb-hover);
}

.mcp-format-card.is-selected {
  background: var(--tool-wb-selected, var(--tool-wb-hover));
  border-color: var(--el-color-primary);
}

.mcp-format-card:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.mcp-format-icon {
  display: inline-flex;
  flex: 0 0 18px;
  width: 18px;
  height: 18px;
  margin-top: 2px;
  color: var(--el-color-primary);
}

.mcp-format-text {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.mcp-format-name {
  font-size: 13px;
  font-weight: 600;
}

.mcp-format-clients {
  font-size: 12px;
  color: var(--tool-wb-text-secondary);
  overflow-wrap: anywhere;
}

.managed-settings textarea {
  width: 100%;
  padding: 8px 10px;
  font-family: var(--tool-font-mono);
  font-size: 12.5px;
  color: var(--tool-wb-text-primary);
  background: var(--tool-wb-canvas);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-control, 6px);
  box-sizing: border-box;
}

.mcp-try {
  padding-top: 10px;
  margin-top: 4px;
  border-top: 1px solid var(--tool-wb-border);
}

.mcp-try h5 {
  margin: 0 0 4px;
  font-size: 13px;
  font-weight: 600;
  color: var(--tool-wb-text-primary);
}

.mcp-try-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  margin-top: 6px;
}

.mcp-try-prompt {
  flex: 1 1 240px;
  min-width: 0;
  padding: 8px 10px;
  font-family: var(--tool-font-mono);
  font-size: 12.5px;
  color: var(--tool-wb-text-primary);
  overflow-wrap: anywhere;
  background: var(--tool-wb-canvas);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-control, 6px);
}

.mcp-try-copy-icon {
  display: inline-flex;
  width: 14px;
  height: 14px;
}

@media (width <= 720px) {
  .mcp-steps,
  .mcp-format-cards {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
