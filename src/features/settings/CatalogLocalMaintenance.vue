<script setup lang="ts">
import { t } from '@/composables/useLocale'
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import {
  catalogMaintenanceIpc,
  type Change,
  type Mount
} from '@/infrastructure/catalog/maintenance'
import { readLocalCatalogSummary } from '@/features/catalog/read'
import {
  decodeLocalCatalogImportPreview,
  decodeLocalCatalogHistoryPreview,
  decodeLocalCatalogLookup,
  LOCAL_CATALOG_PROJECTION_BYTE_LIMIT,
  localCatalogPartKey,
  localCatalogReadRestricted,
  localCatalogPreviewToken,
  type LocalCatalogImportPreview,
  type LocalCatalogLookup,
  type LocalCatalogHistoryPreview,
  type LocalCatalogSummary
} from '@/features/catalog-records/local-catalog'
import {
  LOCAL_CATALOG_CHANGE_EVENT,
  LOCAL_CATALOG_CHANGING_EVENT
} from '@/features/catalog-records/events'
import { catalogErrorCode, formatCatalogUserError } from '@/features/catalog-records/read'
import { formatLocalDateTime } from '@/features/catalog-records/catalog-display'

const summary = shallowRef<LocalCatalogSummary>()
const preview = shallowRef<LocalCatalogImportPreview>()
const recovery = shallowRef<LocalCatalogHistoryPreview>()
const lookup = shallowRef<LocalCatalogLookup | null>()
const busy = ref(false)
const notice = ref('')
const selectedForDisable = ref<string[]>([])
const readRestricted = computed(() => !!summary.value && localCatalogReadRestricted(summary.value))
const error = ref('')
const replaceConfirmed = ref(false)
const olderConfirmed = ref(false)
const selectionReauthorized = ref(false)
const canReauthorize = computed(() => preview.value?.canReauthorizeSelection === true)
const cancelButton = ref<{ $el: HTMLButtonElement }>()
const olderDirectionLabels = computed(
  () =>
    ({
      backward: t('catalog.older-than-the-active-version-switches-backwards'),
      forward: t('catalog.newer-than-the-active-version-but-older-than-the-highest'),
      'same-time': t('catalog.same-time-as-the-active-version-but-older-than-the'),
      unmounted: t('catalog.not-mounted-selected-package-is-older-than-the-highest-accepted')
    }) as const
)
const recoveryConfirmation = ref('')
const selectionConfirmation = shallowRef<Mount>()
const manufacturer = ref('')
const partNumber = ref('')
let active = true

const mounts = computed(() =>
  [...(summary.value?.mounts ?? [])].sort((a, b) => a.priority - b.priority)
)
const unmounted = computed(() => {
  const current = new Set(mounts.value.map(({ packageId }) => packageId))
  return (summary.value?.history ?? []).filter(({ packageId }) => !current.has(packageId))
})

const embedded = (id: string) =>
  id === 'deratereference-seed' || id.startsWith('deratereference-seed-')
const external = (id: string) => !embedded(id)
const canAuthorize = (id: string) => external(id) && id !== 'legacy-lite-file'
const seedEnabled = computed(() =>
  mounts.value.some((item) => embedded(item.packageId) && item.enabled)
)
const canManage = computed(
  () =>
    Boolean(summary.value) &&
    !busy.value &&
    !preview.value &&
    !recovery.value &&
    !selectionConfirmation.value
)
const exactKey = computed(() => {
  try {
    return localCatalogPartKey(manufacturer.value.trim(), partNumber.value)
  } catch {
    return ''
  }
})

function userError(reason: unknown) {
  const code = catalogErrorCode(reason)
  if (code === 'stale-generation' || code === 'generation-conflict')
    return t('catalog.catalog-changed-refresh-and-preview-again')
  if (code === 'catalog-source-conflict')
    return t('catalog.source-conflict-verify-source-and-preview-again')
  if (code === 'catalog-version-conflict')
    return t('catalog.a-different-archive-digest-is-recorded-for-this-version-no')
  if (code === 'catalog-version-rollback')
    return t('catalog.this-package-is-older-than-an-accepted-version-no-changes')
  if (code === 'catalog-history-in-use' || code === 'history-in-use')
    return t('catalog.a-current-run-references-this-package-history-cannot-be-cleared')
  if (code === 'catalog-history-mounted')
    return t('catalog.unmount-this-package-before-clearing-its-history')
  return formatCatalogUserError(reason) || t('catalog.operation-incomplete-refresh-and-retry')
}

async function refresh(minimum?: number) {
  const result = await readLocalCatalogSummary()
  if (minimum !== undefined && result.generation < minimum) throw new Error('generation-conflict')
  if (!active) return
  if (
    summary.value?.generation !== result.generation ||
    summary.value?.snapshotKey !== result.snapshotKey
  ) {
    lookup.value = undefined
    selectedForDisable.value = []
  }
  summary.value = result
}

async function run(work: () => Promise<void>) {
  if (busy.value || !active) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await work()
  } catch (reason) {
    if (!active) return
    error.value = userError(reason)
  } finally {
    busy.value = false
  }
}

const currentGeneration = () => {
  if (!summary.value) throw new Error('catalog-summary-invalid')
  return summary.value.generation
}

function discard(token: string): Promise<void> {
  return catalogMaintenanceIpc.discard({ token })
}

/** Validate before publishing either preview, and always release an actual token
 * on rejection/stale/unmount. A decoder error cannot orphan a native slot. */
async function acceptPreview<T extends { token: string; expectedGeneration: number }>(
  raw: unknown,
  expectedGeneration: number,
  decode: (value: unknown) => T,
  publish: (value: T) => void
) {
  try {
    const item = decode(raw)
    if (
      !active ||
      item.expectedGeneration !== expectedGeneration ||
      currentGeneration() !== expectedGeneration
    )
      throw new Error('stale-generation')
    publish(item)
  } catch (reason) {
    const token = localCatalogPreviewToken(raw)
    if (token) await discard(token)
    if (active) throw reason
  }
}

// Fence in-flight workbench selection before sending a write, not after it returns.
async function commitNative(write: () => Promise<number>): Promise<number> {
  window.dispatchEvent(new CustomEvent(LOCAL_CATALOG_CHANGING_EVENT))
  let generation: number | undefined
  try {
    generation = await write()
    return generation
  } finally {
    window.dispatchEvent(new CustomEvent(LOCAL_CATALOG_CHANGE_EVENT, { detail: generation }))
  }
}

async function afterMutation(generation: number, message: string) {
  if (!active) return
  if (!Number.isSafeInteger(generation) || generation < currentGeneration())
    throw new Error('generation-conflict')
  await refresh(generation)
  notice.value = message
}

function refreshManually() {
  return run(() => refresh())
}

async function choose() {
  if (!canManage.value || readRestricted.value) return
  await run(async () => {
    const expectedGeneration = currentGeneration()
    const result = await catalogMaintenanceIpc.preview({
      expectedGeneration
    })
    if (result === null) return
    await acceptPreview(
      result,
      expectedGeneration,
      (raw) => decodeLocalCatalogImportPreview(raw, summary.value!),
      (item) => {
        replaceConfirmed.value = false
        olderConfirmed.value = false
        selectionReauthorized.value = false
        preview.value = item
      }
    )
  })
  const current = preview.value
  if (current?.olderDirection) {
    // The busy guard disables the buttons until run() completes.
    await nextTick()
    if (active && preview.value === current) cancelButton.value?.$el.focus()
  }
}

function clearUncheckedSelectionGrant() {
  if (!replaceConfirmed.value) selectionReauthorized.value = false
}

function confirmImport() {
  const item = preview.value
  if (
    !item ||
    (item.sourceChanged && !replaceConfirmed.value) ||
    (item.olderDirection && !olderConfirmed.value) ||
    (selectionReauthorized.value && (!item.canReauthorizeSelection || !replaceConfirmed.value))
  )
    return
  return run(async () => {
    // A confirmation is single-use, including an unsuccessful attempt.
    preview.value = undefined
    const result = await commitNative(() =>
      catalogMaintenanceIpc.confirm({
        token: item.token,
        replaceSource: item.sourceChanged && replaceConfirmed.value,
        ...(item.olderDirection ? { useOlderVersion: true } : {}),
        ...(item.canReauthorizeSelection && selectionReauthorized.value && replaceConfirmed.value
          ? { reauthorizeSelection: true }
          : {})
      })
    )
    await afterMutation(
      result,
      item.olderDirection
        ? t('catalog.switched-to-selected-historical-version')
        : t('catalog.import-confirmed')
    )
  })
}

function disableSelected() {
  if (!readRestricted.value || selectedForDisable.value.length === 0) return
  const ids = [...selectedForDisable.value]
  return change({ kind: 'disableBatch', packageIds: ids })
}

function cancelImport() {
  const item = preview.value
  if (!item) return
  return run(async () => {
    preview.value = undefined
    await discard(item.token)
  })
}

function change(value: Change) {
  if (!canManage.value) return
  if (
    readRestricted.value &&
    value.kind !== 'unmount' &&
    value.kind !== 'disableBatch' &&
    !(value.kind === 'enabled' && !value.enabled)
  )
    return
  return run(async () => {
    const generation = await commitNative(() =>
      catalogMaintenanceIpc.change({
        expectedGeneration: currentGeneration(),
        change: value
      })
    )
    await afterMutation(generation, t('catalog.mount-updated'))
  })
}

function restoreSeed() {
  if (!canManage.value || seedEnabled.value || readRestricted.value) return
  return run(async () => {
    const generation = await commitNative(() =>
      catalogMaintenanceIpc.restoreSeed({
        expectedGeneration: currentGeneration()
      })
    )
    await afterMutation(generation, t('catalog.built-in-seed-restored'))
  })
}

function move(index: number, step: number) {
  const target = index + step
  const ids = mounts.value.map(({ packageId }) => packageId)
  if (target < 0 || target >= ids.length) return
  const [id] = ids.splice(index, 1)
  ids.splice(target, 0, id)
  return change({ kind: 'reorder', packageIds: ids })
}

function grantSelection() {
  const item = selectionConfirmation.value
  selectionConfirmation.value = undefined
  if (item?.origin === 'external' && external(item.packageId))
    return change({ kind: 'usage', packageId: item.packageId, usage: 'selection' })
}

function startRecovery(packageId: string) {
  const history = unmounted.value.find((item) => item.packageId === packageId)
  if (!canManage.value || !external(packageId) || !history) return
  return run(async () => {
    const expectedGeneration = currentGeneration()
    const result = await catalogMaintenanceIpc.previewHistory({
      expectedGeneration,
      packageId
    })
    await acceptPreview(
      result,
      expectedGeneration,
      (raw) => decodeLocalCatalogHistoryPreview(raw, history),
      (item) => {
        recoveryConfirmation.value = ''
        recovery.value = item
      }
    )
  })
}

function cancelRecovery() {
  const item = recovery.value
  if (!item) return
  return run(async () => {
    recovery.value = undefined
    await discard(item.token)
  })
}

function confirmRecovery() {
  const item = recovery.value
  if (!item || recoveryConfirmation.value !== item.packageId) return
  return run(async () => {
    recovery.value = undefined
    const generation = await commitNative(() =>
      catalogMaintenanceIpc.confirmHistory({ token: item.token })
    )
    await afterMutation(
      generation,
      t('catalog.package-history-cleared-mounting-again-requires-new-authorization')
    )
  })
}

function search() {
  if (!canManage.value || !exactKey.value) return
  return run(async () => {
    lookup.value = undefined
    const partKey = exactKey.value
    const expectedGeneration = currentGeneration()
    const result = await catalogMaintenanceIpc.lookup({
      expectedGeneration,
      partKey
    })
    if (!active || exactKey.value !== partKey) return
    if (currentGeneration() !== expectedGeneration) throw new Error('stale-generation')
    lookup.value = decodeLocalCatalogLookup(result, partKey, summary.value!)
  })
}

onMounted(() => void run(() => refresh()))
onUnmounted(() => {
  active = false
  for (const item of [preview.value, recovery.value]) {
    if (item) void discard(item.token).catch(() => undefined)
  }
})
</script>

<template>
  <section class="cl-panel" data-testid="catalog-local-maintenance">
    <header>
      <h3>{{ t('catalog.local-catalog-catalog-1-0') }}</h3>
      <p>{{
        t('catalog.the-complete-higher-priority-record-wins-reference-only-packages-cannot')
      }}</p>
    </header>
    <p v-if="notice" role="status">{{ notice }}</p>
    <p v-if="error" class="cl-error" role="alert">{{ error }}</p>

    <div class="cl-actions">
      <el-button
        :disabled="busy || !!preview || !!recovery || !!selectionConfirmation"
        @click="refreshManually"
      >
        {{ t('catalog.refresh-status') }}
      </el-button>
      <el-button
        :disabled="!canManage || readRestricted"
        data-testid="catalog-local-choose"
        @click="choose"
      >
        {{ t('catalog.select-zip-and-preview') }}
      </el-button>
      <el-button :disabled="!canManage || seedEnabled || readRestricted" @click="restoreSeed">{{
        t('catalog.restore-built-in-seed')
      }}</el-button>
    </div>

    <template v-if="summary">
      <p
        v-if="summary.legacyDetected"
        role="status"
        class="cl-notice"
        data-testid="catalog-local-legacy-notice"
      >
        {{ t('catalog.legacy-catalog-backup-detected-but-not-opened-the-separate-catalog') }}
      </p>
      <p
        v-if="readRestricted"
        role="status"
        class="cl-notice"
        data-testid="catalog-local-read-restricted"
        >{{ t('catalog.read-restricted') }}</p
      >
      <p v-if="readRestricted" data-testid="catalog-local-projection-bytes">{{
        t('catalog.projection-bytes', {
          bytes: String(summary.projectionBytes),
          limit: String(LOCAL_CATALOG_PROJECTION_BYTE_LIMIT)
        })
      }}</p>
      <p data-testid="catalog-local-counts">{{
        t('catalog.effective-record-counts', {
          verified: String(summary.counts.verified),
          draft: String(summary.counts.draft),
          tombstone: String(summary.counts.tombstone)
        })
      }}</p>
      <details data-testid="catalog-local-generation" class="cl-technical">
        <summary>{{ t('catalog.technical-details') }}</summary>
        <p>
          {{ t('catalog.snapshot-generation', { generation: String(summary.generation) }) }}
        </p>
      </details>
      <section :aria-label="t('catalog.mount-order')">
        <h4>{{ t('catalog.mount-order-high-to-low') }}</h4>
        <el-button
          v-if="readRestricted"
          :disabled="!canManage || selectedForDisable.length === 0"
          data-testid="catalog-local-disable-batch"
          @click="disableSelected"
          >{{ t('catalog.disable-selected-sources') }}</el-button
        >
        <p v-if="!mounts.length">{{ t('catalog.no-mounted-packages') }}</p>
        <ol v-else class="cl-records">
          <li
            v-for="(item, index) in mounts"
            :key="item.packageId"
            :data-testid="'catalog-local-mount-' + item.packageId"
          >
            <label v-if="readRestricted && item.enabled">
              <input
                v-model="selectedForDisable"
                type="checkbox"
                :value="item.packageId"
                :disabled="!canManage"
              />
              {{ t('catalog.select-source-for-disable', { packageId: item.packageId }) }}
            </label>
            <p>
              <strong>{{ index + 1 }}. {{ item.packageId }} / {{ item.version }}</strong>
              · {{ item.enabled ? t('catalog.enabled') : t('catalog.disabled') }} ·
              {{
                item.usage === 'selection'
                  ? t('catalog.selection-allowed')
                  : t('catalog.reference-only')
              }}
            </p>
            <p>
              {{ t('catalog.source')
              }}{{
                embedded(item.packageId)
                  ? t('catalog.built-in-seed-virtual-reference-not-for-procurement')
                  : item.sourceId
              }}
              ·
              {{
                t('settings.package-records-shadowed', {
                  partCount: String(item.partCount),
                  shadowedCount: String(item.shadowedCount ?? '—')
                })
              }}
              ·
              {{ formatLocalDateTime(item.generatedAt) }}
            </p>
            <details v-if="item.archiveSha256" class="cl-technical"
              ><summary>{{ t('catalog.technical-details') }}</summary
              ><p
                >ZIP SHA-256：<code>{{ item.archiveSha256 }}</code></p
              ></details
            >
            <div class="cl-actions">
              <el-button
                size="small"
                :disabled="!canManage || readRestricted || index === 0"
                @click="move(index, -1)"
                >{{ t('catalog.move-up') }}</el-button
              >
              <el-button
                size="small"
                :disabled="!canManage || readRestricted || index === mounts.length - 1"
                @click="move(index, 1)"
                >{{ t('catalog.move-down') }}</el-button
              >
              <el-button
                size="small"
                :disabled="!canManage || (readRestricted && !item.enabled)"
                @click="
                  change({ kind: 'enabled', packageId: item.packageId, enabled: !item.enabled })
                "
              >
                {{ item.enabled ? t('catalog.disable') : t('catalog.enable') }}
              </el-button>
              <template v-if="item.origin === 'external' && canAuthorize(item.packageId)">
                <el-button
                  v-if="item.usage === 'reference'"
                  size="small"
                  :disabled="!canManage || readRestricted"
                  @click="selectionConfirmation = item"
                >
                  {{ t('catalog.authorize-selection') }}
                </el-button>
                <el-button
                  v-else
                  size="small"
                  :disabled="!canManage || readRestricted"
                  @click="change({ kind: 'usage', packageId: item.packageId, usage: 'reference' })"
                >
                  {{ t('catalog.revoke-selection') }}
                </el-button>
              </template>
              <el-button
                size="small"
                :disabled="!canManage"
                @click="change({ kind: 'unmount', packageId: item.packageId })"
              >
                {{ t('catalog.unmount-keep-history') }}
              </el-button>
            </div>
          </li>
        </ol>
      </section>

      <section v-if="selectionConfirmation" class="cl-card" data-testid="catalog-local-grant">
        <h4>{{
          t('settings.allow-automatic-selection-of', {
            packageId: String(selectionConfirmation.packageId)
          })
        }}</h4>
        <p>{{
          t('catalog.authorization-applies-to-this-source-only-verified-records-must-still')
        }}</p>
        <div class="cl-actions">
          <el-button :disabled="busy" type="warning" @click="grantSelection">{{
            t('catalog.confirm-authorization')
          }}</el-button>
          <el-button :disabled="busy" @click="selectionConfirmation = undefined">{{
            t('catalog.cancel')
          }}</el-button>
        </div>
      </section>

      <section v-if="preview" class="cl-card" data-testid="catalog-local-preview">
        <h4>{{ t('catalog.preview') }} {{ preview.packageId }} / {{ preview.version }}</h4>
        <p
          >{{ t('settings.package-records', { partCount: String(preview.partCount) }) }} ·
          {{ formatLocalDateTime(preview.generatedAt) }}</p
        >
        <details class="cl-technical"
          ><summary>{{ t('catalog.technical-details') }}</summary
          ><p
            >ZIP SHA-256：<code>{{ preview.archiveSha256 }}</code></p
          ></details
        >
        <p data-testid="catalog-local-preview-impact">
          {{
            t('settings.added-overridden-shadowed-draft-tombstones', {
              added: String(preview.impact.added),
              overridden: String(preview.impact.overridden),
              shadowed: String(preview.impact.shadowed),
              draft: String(preview.impact.draft)
            })
          }}
          {{ preview.impact.tombstone }}
        </p>
        <p v-if="preview.impact.retiredWinners">{{
          t('settings.retired-winners', { retiredWinners: String(preview.impact.retiredWinners) })
        }}</p>
        <div v-if="preview.olderDirection" data-testid="catalog-local-older-version">
          <p role="alert"
            >{{ t('catalog.selected-package-is-not-the-highest-accepted-version')
            }}{{ olderDirectionLabels[preview.olderDirection] }}</p
          >
          <p
            >{{ t('catalog.current')
            }}{{
              preview.current
                ? preview.current.version + ' · ' + formatLocalDateTime(preview.current.generatedAt)
                : t('catalog.not-mounted')
            }}</p
          >
          <p v-if="preview.highest"
            >{{ t('catalog.highest-accepted') }}{{ preview.highest.version }} ·
            {{ formatLocalDateTime(preview.highest.generatedAt) }}</p
          >
          <p>{{ t('catalog.this-does-not-clear-history-or-restore-old-authorization') }}</p>
          <label>
            <input v-model="olderConfirmed" type="checkbox" :disabled="busy" />
            {{ t('catalog.confirm-use-of-this-older-zip') }}
          </label>
        </div>
        <label v-if="preview.sourceChanged">
          <input
            v-model="replaceConfirmed"
            type="checkbox"
            :disabled="busy"
            @change="clearUncheckedSelectionGrant"
          />
          {{
            t(
              'catalog.confirm-source-replacement-old-selection-authorization-is-revoked-new-source'
            )
          }}
        </label>
        <div v-if="canReauthorize" data-testid="catalog-local-reauthorize">
          <p v-if="preview.current">
            {{ t('catalog.current-authorized-version') }}{{ preview.current.version }} ·
            <code>{{ preview.current.archiveSha256 }}</code>
          </p>
          <p>{{
            t('catalog.only-evidence-eligible-new-source-records-can-be-used-automatically')
          }}</p>
          <label>
            <input
              v-model="selectionReauthorized"
              type="checkbox"
              :disabled="busy || !replaceConfirmed"
            />
            {{ t('catalog.also-authorize-this-version-for-selection') }}
          </label>
        </div>
        <div class="cl-actions">
          <el-button
            :disabled="
              busy ||
              (preview.sourceChanged && !replaceConfirmed) ||
              (!!preview.olderDirection && !olderConfirmed)
            "
            type="primary"
            @click="confirmImport"
          >
            {{
              preview.olderDirection
                ? t('catalog.confirm-switch-to-selected-version')
                : t('catalog.confirm-import')
            }}
          </el-button>
          <el-button ref="cancelButton" :disabled="busy" @click="cancelImport">{{
            t('catalog.cancel-preview')
          }}</el-button>
        </div>
      </section>

      <section v-if="unmounted.length" :aria-label="t('catalog.unmounted-package-history')">
        <h4>{{ t('catalog.unmounted-package-history') }}</h4>
        <ul class="cl-records">
          <li v-for="item in unmounted" :key="item.packageId">
            {{ item.packageId }} · {{ item.sourceId }} ·
            {{ t('settings.versions', { versions: String(item.versions) }) }}
            <el-button
              v-if="external(item.packageId)"
              size="small"
              :disabled="!canManage"
              @click="startRecovery(item.packageId)"
            >
              {{ t('catalog.review-history-clearing-impact') }}
            </el-button>
          </li>
        </ul>
      </section>

      <section v-if="recovery" class="cl-card" data-testid="catalog-local-recovery">
        <h4>{{
          t('settings.clear-package-history', { packageId: String(recovery.packageId) })
        }}</h4>
        <p
          >{{ t('catalog.source') }}{{ recovery.sourceId }} ·
          {{ t('catalog.highest-generated-time')
          }}{{ formatLocalDateTime(recovery.generatedAt) }}</p
        >
        <p>{{ t('catalog.affected-versions') }}{{ recovery.versions.join('、') }}</p>
        <p>{{
          t('catalog.clearing-removes-rollback-protection-for-these-versions-reimport-requires-new')
        }}</p>
        <label>
          {{ t('catalog.enter-package-id-to-confirm') }}
          <input v-model="recoveryConfirmation" autocomplete="off" :disabled="busy" />
        </label>
        <div class="cl-actions">
          <el-button
            :disabled="busy || recoveryConfirmation !== recovery.packageId"
            type="danger"
            @click="confirmRecovery"
          >
            {{ t('catalog.confirm-clear-history') }}
          </el-button>
          <el-button :disabled="busy" @click="cancelRecovery">{{
            t('catalog.cancel-clearing-history')
          }}</el-button>
        </div>
      </section>

      <section class="cl-card">
        <h4>{{ t('catalog.exact-identity-lookup') }}</h4>
        <form class="cl-actions" @submit.prevent="search">
          <label>
            {{ t('catalog.manufacturer-identifier') }}
            <input
              v-model="manufacturer"
              :disabled="busy"
              autocomplete="off"
              @input="lookup = undefined"
            />
          </label>
          <label>
            {{ t('catalog.complete-part-number') }}
            <input
              v-model="partNumber"
              :disabled="busy"
              autocomplete="off"
              @input="lookup = undefined"
            />
          </label>
          <el-button native-type="submit" :disabled="!canManage || !exactKey">{{
            t('catalog.search')
          }}</el-button>
        </form>
        <p v-if="lookup === null" role="status">{{
          t('catalog.identity-not-found-in-current-snapshot')
        }}</p>
        <div v-else-if="lookup" data-testid="catalog-local-lookup" role="status">
          <p>{{ lookup.partKey }} · {{ lookup.packageId }} / {{ lookup.version }}</p>
          <p v-if="lookup.record.status === 'tombstone'">{{
            t('catalog.shadowed-by-the-source-above-unavailable-for-recommendation-or-new')
          }}</p>
          <p v-else>
            {{ lookup.record.status === 'verified' ? t('catalog.verified') : t('catalog.draft') }} ·
            {{
              lookup.record.seriesName || lookup.record.series || t('catalog.unspecified-series')
            }}
            <template v-if="!lookup.record.series && lookup.record.seriesName">{{
              t('catalog.unspecified-series-group')
            }}</template>
          </p>
        </div>
      </section>
    </template>
  </section>
</template>

<style scoped>
.cl-technical summary {
  cursor: pointer;
  color: var(--tool-wb-text-secondary);
}

.cl-panel input:not([type='checkbox']) {
  padding: 8px;
  border: 1px solid var(--tool-wb-control-border);
  border-radius: var(--tool-radius-sm);
  background: var(--tool-wb-surface);
  color: var(--tool-wb-text-primary);
}

.cl-panel,
.cl-card,
.cl-records li {
  display: grid;
  gap: 8px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.cl-panel h3,
.cl-panel h4,
.cl-panel p {
  margin: 0;
}

.cl-panel p {
  font-size: 13px;
  color: var(--el-text-color-regular);
}

.cl-panel .cl-error {
  color: var(--el-color-danger);
}

.cl-records {
  display: grid;
  padding: 0;
  margin: 8px 0 0;
  list-style: none;
  gap: 10px;
}

.cl-card,
.cl-records li {
  padding: 10px;
  border: 1px solid var(--el-border-color-light);
  border-radius: var(--tool-radius-sm, 4px);
}

.cl-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.cl-actions .el-button + .el-button {
  margin-left: 0;
}
</style>
