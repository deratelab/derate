<script setup lang="ts">
import {
  Connection,
  CopyDocument,
  Refresh,
  FolderOpened,
  Monitor,
  Document,
  Files,
  Lock,
  ChatLineRound,
  CircleCheckFilled
} from '@element-plus/icons-vue'
import { t } from '@/composables/useLocale'
import {
  chooseManagedNode,
  disableManagedMcp,
  enableManagedMcp,
  managedMcpStatus,
  recheckManagedNode
} from '@/infrastructure/desktop/managedMcp'
import { useManagedMcpSettings } from './useManagedMcpSettings'
defineOptions({ name: 'ManagedMcpSettings' })
const {
  status,
  busy,
  notice,
  copyNotice,
  format,
  detected,
  detectedChecked,
  confirmingCatalog,
  preview,
  catalogSharingActive,
  guideCopy,
  tryPrompt,
  catalogStatusKey,
  catalogDescKey,
  canChoose,
  canDetect,
  canRecheck,
  canDisable,
  canTemplate,
  runtimeBadgeText,
  stateKeys,
  messageForCode,
  reason,
  act,
  detectNodes,
  useDetected,
  loadTemplate,
  copyTemplate,
  copyTryPrompt,
  onCatalogToggle,
  confirmEnableCatalog,
  selectFormat,
  onFormatKeydown
} = useManagedMcpSettings()
</script>

<template>
  <section class="managed-settings" data-testid="managed-mcp-settings" :aria-busy="busy">
    <header class="service-bar">
      <span class="service-icon"><Connection aria-hidden="true" /></span>
      <div class="grow">
        <h3>{{ t('settings.mcp-title') }}</h3>
        <p data-testid="managed-mcp-value">{{ t(guideCopy.valuePropositionKey) }}</p>
      </div>
      <div class="controls">
        <span
          class="status"
          :class="{ active: status.state === 'enabled' }"
          data-testid="managed-mcp-status"
          aria-live="polite"
          >{{ t(stateKeys[status.state]) }}</span
        >
        <button
          v-if="status.state === 'enabled' && !reason"
          type="button"
          class="refresh"
          :disabled="busy"
          :aria-label="t('settings.mcp-refresh')"
          :title="t('settings.mcp-refresh')"
          data-testid="managed-mcp-refresh"
          @click="act(managedMcpStatus)"
          ><Refresh aria-hidden="true"
        /></button>
        <button
          v-if="status.state === 'stopping'"
          type="button"
          data-testid="managed-mcp-disable"
          :disabled="busy"
          @click="act(disableManagedMcp)"
          >{{ t('settings.mcp-retry-stop') }}</button
        >
        <button
          v-else
          class="switch"
          type="button"
          role="switch"
          :aria-checked="status.state === 'enabled'"
          :aria-label="t('settings.mcp-title')"
          :data-testid="canDisable ? 'managed-mcp-disable' : 'managed-mcp-enable'"
          :disabled="busy || (!canDisable && !status.canEnable)"
          @click="act(canDisable ? disableManagedMcp : enableManagedMcp)"
        ></button>
      </div>
    </header>
    <div
      v-if="reason || status.state === 'stopping' || status.state === 'unavailable'"
      class="feedback warning"
      role="status"
      data-testid="managed-mcp-reason"
    >
      <span>{{
        reason ||
        t(status.state === 'stopping' ? 'settings.mcp-stop-incomplete' : 'settings.mcp-unavailable')
      }}</span>
      <button
        type="button"
        v-if="status.state === 'unavailable' || status.code === 'managed-observation-unavailable'"
        :disabled="busy"
        data-testid="managed-mcp-refresh"
        @click="act(managedMcpStatus)"
        >{{ t('settings.mcp-refresh') }}</button
      >
    </div>
    <p v-else-if="status.state === 'enabled'" class="connection">{{
      status.observedSessions
        ? t('settings.mcp-observed-sessions') + ' · ' + status.observedSessions
        : t('settings.mcp-waiting')
    }}</p>
    <section class="block">
      <div class="row">
        <h4><Monitor aria-hidden="true" />{{ t('settings.mcp-runtime') }}</h4>
        <div class="controls">
          <button
            v-if="canRecheck"
            type="button"
            :disabled="busy"
            data-testid="managed-mcp-recheck"
            @click="act(recheckManagedNode)"
            ><Refresh aria-hidden="true" />{{ t('settings.mcp-recheck') }}</button
          >
          <button
            v-else
            type="button"
            :class="{ primary: canChoose }"
            data-testid="managed-mcp-detect"
            :disabled="busy || !canDetect"
            @click="detectNodes"
            ><Refresh aria-hidden="true" />{{ t('settings.mcp-detect-node') }}</button
          >
          <button
            type="button"
            :disabled="busy || !canChoose"
            data-testid="managed-mcp-choose"
            @click="act(chooseManagedNode)"
            ><FolderOpened aria-hidden="true" />{{ t('settings.mcp-choose-node') }}</button
          >
        </div>
      </div>
      <div class="runtime">
        <div class="runtime-title">
          <strong>Node.js</strong>
          <span :class="{ verified: canTemplate }" :title="t('settings.mcp-last-version')">
            <CircleCheckFilled v-if="canTemplate" aria-hidden="true" />{{ runtimeBadgeText }}
          </span>
        </div>
        <code v-if="status.nodePath" data-testid="managed-mcp-node-path">{{
          status.nodePath
        }}</code>
        <p v-else>{{ t('settings.mcp-node-guide-version') }}</p>
      </div>
      <p v-if="status.canEnable && !reason" class="ready-hint">{{
        t('settings.mcp-ready-hint')
      }}</p>
      <p v-else-if="canChoose">{{ t('settings.mcp-node-notice') }}</p>
      <p v-else-if="canDisable">{{ t('settings.mcp-change-runtime') }}</p>
      <div v-if="detectedChecked" data-testid="managed-mcp-detected-list">
        <p v-if="!detected.length">{{ t('settings.mcp-detect-empty-help') }}</p>
        <div v-for="item in detected" :key="item.path" class="candidate row">
          <div class="grow"
            ><code>{{ item.path }}</code
            ><p>{{
              item.eligible
                ? t('settings.mcp-detected-eligible')
                : messageForCode(item.code) || t('settings.mcp-unsupported')
            }}</p></div
          >
          <button
            type="button"
            class="primary"
            data-testid="managed-mcp-use-detected"
            :disabled="busy || !item.eligible || !canChoose"
            @click="useDetected(item)"
            >{{ t('settings.mcp-use-detected') }}</button
          >
        </div>
      </div>
      <p
        v-if="busy || (notice && !copyNotice)"
        class="feedback"
        role="status"
        data-testid="managed-mcp-notice"
        >{{ busy ? t('settings.mcp-working') : notice ? t(notice) : '' }}</p
      >
    </section>
    <section class="block" data-testid="managed-mcp-catalog-section">
      <div class="row">
        <h4><Files aria-hidden="true" />{{ t('settings.mcp-catalog-title') }}</h4>
        <div class="controls">
          <span
            class="status"
            :class="{ active: catalogSharingActive }"
            data-testid="managed-mcp-catalog-status"
            aria-live="polite"
            >{{ t(catalogStatusKey) }}</span
          >
          <button
            class="switch"
            type="button"
            role="switch"
            :aria-checked="catalogSharingActive"
            :aria-label="t('settings.mcp-catalog-title')"
            data-testid="managed-mcp-catalog-toggle"
            :disabled="busy || (!catalogSharingActive && !status.canEnableCatalog)"
            @click="onCatalogToggle"
          ></button>
        </div>
      </div>
      <p data-testid="managed-mcp-catalog-desc">{{ t(catalogDescKey) }}</p>
      <div
        v-if="confirmingCatalog && status.canEnableCatalog"
        class="catalog-confirm"
        role="region"
        :aria-label="t('settings.mcp-catalog-title')"
        data-testid="managed-mcp-catalog-confirm"
      >
        <p>{{ t('settings.mcp-catalog-confirm-text') }}</p>
        <div class="controls">
          <button
            type="button"
            class="primary"
            :disabled="busy"
            data-testid="managed-mcp-catalog-confirm-enable"
            @click="confirmEnableCatalog"
            >{{ t('settings.mcp-catalog-confirm-enable') }}</button
          >
          <button
            type="button"
            :disabled="busy"
            data-testid="managed-mcp-catalog-confirm-cancel"
            @click="confirmingCatalog = false"
            >{{ t('settings.mcp-catalog-confirm-cancel') }}</button
          >
        </div>
      </div>
    </section>
    <section class="block">
      <div class="row">
        <h4><Document aria-hidden="true" />{{ t('settings.mcp-template') }}</h4>
        <div class="controls">
          <div
            class="segments"
            role="radiogroup"
            :aria-label="t('settings.mcp-template-format')"
            data-testid="managed-mcp-format-cards"
            @keydown="onFormatKeydown"
          >
            <button
              v-for="kind in ['json', 'toml'] as const"
              :key="kind"
              type="button"
              role="radio"
              :aria-checked="format === kind"
              :tabindex="format === kind ? 0 : -1"
              :disabled="busy"
              :data-testid="'managed-mcp-format-' + kind"
              @click="selectFormat(kind)"
              >{{ kind.toUpperCase() }}</button
            >
          </div>
          <button
            v-if="!preview && canTemplate"
            type="button"
            :disabled="busy"
            data-testid="managed-mcp-preview"
            @click="loadTemplate"
            >{{ t('settings.mcp-preview') }}</button
          >
          <button
            type="button"
            :class="{ primary: preview }"
            :disabled="busy || !preview"
            data-testid="managed-mcp-copy"
            @click="copyTemplate"
            ><CopyDocument aria-hidden="true" />{{ t('settings.mcp-copy') }}</button
          >
        </div>
      </div>
      <p
        >{{
          t(
            format === 'json'
              ? 'settings.mcp-format-json-clients'
              : 'settings.mcp-format-toml-clients'
          )
        }}
        · {{ t(preview ? 'settings.mcp-client-help' : 'settings.mcp-template-notice') }}</p
      >
      <textarea
        v-if="preview"
        readonly
        :value="preview"
        :rows="preview.split('\n').length"
        spellcheck="false"
        :aria-label="t('settings.mcp-template')"
        data-testid="managed-mcp-template"
      ></textarea>
      <div class="prompt row" data-testid="managed-mcp-try-section">
        <div class="grow">
          <h5><ChatLineRound aria-hidden="true" />{{ t('settings.mcp-try-title') }}</h5>
          <span data-testid="managed-mcp-try-prompt">{{ tryPrompt }}</span>
        </div>
        <button
          type="button"
          :disabled="busy"
          data-testid="managed-mcp-copy-try"
          @click="copyTryPrompt"
          ><CopyDocument aria-hidden="true" />{{ t('settings.mcp-try-copy') }}</button
        >
      </div>
      <p
        v-if="notice && copyNotice && !busy"
        class="feedback"
        role="status"
        data-testid="managed-mcp-notice"
        >{{ t(notice) }}</p
      >
    </section>
    <details>
      <summary
        ><span><Lock aria-hidden="true" />{{ t('settings.mcp-privacy') }}</span></summary
      >
      <p>{{ t('settings.mcp-provider-warning') }}</p>
      <p>{{ t(guideCopy.tryNoteKey) }}</p>
      <p>{{ t('settings.mcp-scope') }}</p>
      <p v-if="status.source">{{ t('settings.mcp-last-verification') }}</p>
    </details>
  </section>
</template>

<style scoped>
.managed-settings {
  --accent: var(--tool-wb-accent, var(--el-color-primary));
  --line: var(--tool-wb-border);
  --muted: var(--tool-wb-text-secondary);
  --tint: color-mix(in srgb, var(--accent) 6%, var(--tool-wb-surface));

  font-size: 14px;
  line-height: 1.5;
  color: var(--tool-wb-text-primary);
  container-type: inline-size;
  overflow-wrap: anywhere;
}

h3,
h4,
h5,
p {
  margin: 0;
}

h3 {
  font-size: 19px;
  line-height: 1.4;
}

h4,
h5,
summary span,
.runtime-title,
.runtime-title span,
button,
.controls,
.segments {
  display: inline-flex;
  gap: 7px;
  align-items: center;
}

h4 {
  font-size: 15px;
}

h5 {
  display: flex;
  margin-bottom: 4px;
  font-size: 13px;
  color: var(--accent);
}

svg {
  width: 16px;
  height: 16px;
  flex: none;
}

h4 svg {
  width: 18px;
  height: 18px;
  color: var(--accent);
}

p {
  font-size: 13px;
  color: var(--muted);
}

.grow {
  min-width: 0;
  flex: 1;
}

.service-bar,
.row,
.feedback {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}

.service-bar {
  padding: 4px 0 19px;
}

.service-bar p {
  margin-top: 4px;
}

.service-icon {
  display: grid;
  width: 44px;
  height: 44px;
  color: var(--accent);
  background: var(--tint);
  border-radius: var(--tool-radius-card);
  place-items: center;
  flex: none;
}

.service-icon svg {
  width: 25px;
  height: 25px;
}

.controls {
  flex-wrap: wrap;
  gap: 8px;
}

.status {
  font-size: 13px;
  color: var(--muted);
}

.status.active,
.ready-hint,
.verified {
  font-weight: 600;
  color: var(--accent);
}

.block {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 11px;
  padding: 18px 0;
  border-top: 1px solid var(--line);
}

.runtime,
.prompt,
textarea {
  padding: 13px 16px;
  background: var(--tool-wb-canvas);
  border: 1px solid var(--line);
  border-radius: var(--tool-radius-card);
}

.runtime-title {
  gap: 12px;
}

.runtime-title span {
  font-size: 13px;
}

.runtime-title span:not(.verified) {
  color: var(--muted);
}

code {
  display: block;
  margin-top: 3px;
  font-size: 13px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.candidate {
  padding: 10px 0;
  border-top: 1px dashed var(--line);
}

button {
  min-height: 32px;
  padding: 6px 12px;
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  color: inherit;
  cursor: pointer;
  background: var(--tool-wb-surface);
  border: 1px solid var(--line);
  border-radius: var(--tool-radius-control);
  transition: background-color 0.15s;
  justify-content: center;
}

button:not(:disabled):hover {
  color: var(--accent);
  background: var(--tint);
  border-color: var(--accent);
}

button.primary:not(:disabled),
button.primary:not(:disabled):hover {
  color: var(--tool-wb-accent-contrast);
  background: var(--accent);
  border-color: var(--accent);
}

button.primary:not(:disabled):hover {
  filter: brightness(1.12);
}

button:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

button:focus-visible,
summary:focus-visible,
textarea:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 3px;
}

button.refresh {
  min-height: 24px;
  padding: 4px;
  color: var(--muted);
  border: none;
}

button.switch {
  width: 42px;
  height: 24px;
  min-height: 0;
  padding: 3px;
  background: var(--el-text-color-secondary);
  border: none;
  border-radius: var(--tool-radius-card);
  justify-content: flex-start;
}

button.switch::after {
  width: 18px;
  height: 18px;
  background: white;
  border-radius: 50%;
  content: '';
  box-shadow: var(--tool-wb-shadow-raised);
  transition: transform 0.15s;
}

button.switch[aria-checked='true'] {
  background: var(--accent);
}

button.switch[aria-checked='true']::after {
  transform: translateX(18px);
}

button.switch:not(:disabled):hover {
  background: var(--accent);
  filter: brightness(1.15);
}

.segments {
  padding: 2px;
  background: var(--tool-wb-canvas);
  border: 1px solid var(--line);
  border-radius: var(--tool-radius-control);
  gap: 0;
}

.segments button {
  min-height: 26px;
  padding: 4px 11px;
  font-size: 12px;
  color: var(--muted);
  background: transparent;
  border: 0;
}

.segments [aria-checked='true'] {
  font-weight: 600;
  color: var(--accent);
  background: var(--tool-wb-surface);
  box-shadow: var(--tool-wb-shadow-raised);
}

textarea {
  width: 100%;
  font:
    13px/1.5 ui-monospace,
    Consolas,
    monospace;
  color: inherit;
  background: color-mix(in srgb, var(--accent) 3%, var(--tool-wb-surface));
  box-sizing: border-box;
  resize: vertical;
}

.prompt {
  background: var(--tint);
  border-color: transparent;
}

.prompt button {
  color: var(--accent);
  background: transparent;
  border-color: transparent;
}

.feedback,
.connection {
  padding: 9px 12px;
  margin-bottom: 12px;
  font-size: 13px;
  color: var(--accent);
  background: var(--tint);
  border-radius: var(--tool-radius-control);
}

.warning {
  color: var(--tool-wb-text-primary);
  background: var(--el-color-warning-light-9);
}

.catalog-confirm {
  display: grid;
  gap: 10px;
  padding: 12px 14px;
  background: var(--el-color-warning-light-9);
  border: 1px solid var(--line);
  border-radius: var(--tool-radius-card);
}

.catalog-confirm p {
  color: var(--tool-wb-text-primary);
}

details {
  padding-top: 14px;
  color: var(--muted);
  border-top: 1px solid var(--line);
}

summary {
  font-size: 13px;
  cursor: pointer;
}

summary span {
  vertical-align: middle;
}

details p {
  margin: 8px 0;
}

@container (max-width: 560px) {
  .row {
    gap: 8px;
  }

  .row:not(.candidate, .prompt) {
    align-items: flex-start;
    flex-direction: column;
  }

  .service-icon {
    display: none;
  }

  .service-bar .grow {
    flex-basis: 60%;
  }
}
</style>
