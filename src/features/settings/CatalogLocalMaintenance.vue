<script setup lang="ts">
import { tr } from '@/composables/useLocale'
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import { catalogMaintenanceIpc, type Change, type ImportPreview, type Lookup, type Mount, type RecoveryPreview, type Summary } from '@/infrastructure/catalog/maintenance'
import { LOCAL_CATALOG_CHANGE_EVENT, LOCAL_CATALOG_CHANGING_EVENT } from '@/features/catalog-records/events'
import { catalogErrorCode, formatCatalogUserError } from '@/features/catalog-records/read'
import { formatLocalDateTime } from '@/features/catalog-records/catalog-display'

const summary = shallowRef<Summary>()
const preview = shallowRef<ImportPreview>()
const recovery = shallowRef<RecoveryPreview>()
const lookup = shallowRef<Lookup | null>()
const busy = ref(false)
const notice = ref('')
const error = ref('')
const replaceConfirmed = ref(false)
const olderConfirmed = ref(false)
const selectionReauthorized = ref(false)
const canReauthorize = computed(() => preview.value?.canReauthorizeSelection === true)
const cancelButton = ref<{ $el: HTMLButtonElement }>()
const olderDirectionLabels = computed(() => ({
  backward: tr('比当前版本更旧，将向后切换。', 'Older than the active version; switches backwards.'),
  forward: tr('比当前版本更新，但仍早于历史最高版本。', 'Newer than the active version, but older than the highest accepted version.'),
  'same-time': tr('与当前版本同一时刻，但仍早于历史最高版本。', 'Same time as the active version, but older than the highest accepted version.'),
  unmounted: tr('当前未挂载；所选包早于历史最高版本。', 'Not mounted. Selected package is older than the highest accepted version.')
} as const))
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
  const mfr = manufacturer.value.trim()
  const mpn = partNumber.value.trim()
  return /^[a-z0-9][a-z0-9._-]{0,63}$/.test(mfr) &&
    mpn &&
    [...mpn].length <= 255 &&
    !/\p{Cc}/u.test(mpn)
    ? mfr + ':' + mpn
    : ''
})

function userError(reason: unknown) {
  const code = catalogErrorCode(reason)
  if (code === 'stale-generation' || code === 'generation-conflict')
    return tr('器件库已经更新，请刷新并重新预览。', 'Catalog changed. Refresh and preview again.')
  if (code === 'catalog-source-conflict') return tr('来源冲突。请核对来源后重新预览。', 'Source conflict. Verify source and preview again.')
  if (code === 'catalog-version-conflict') return tr('此版本已有不同的归档摘要，未应用变更。', 'A different archive digest is recorded for this version. No changes applied.')
  if (code === 'catalog-version-rollback') return tr('此包早于已接受的版本，未应用变更。', 'This package is older than an accepted version. No changes applied.')
  if (code === 'catalog-history-in-use' || code === 'history-in-use')
    return tr('当前有运行仍引用这个包，不能清除历史。', 'A current run references this package; history cannot be cleared.')
  if (code === 'catalog-history-mounted') return tr('请先卸载此包，再清除历史。', 'Unmount this package before clearing its history.')
  return formatCatalogUserError(reason) || tr('操作未完成，请刷新状态后重试。', 'Operation incomplete. Refresh and retry.')
}

async function refresh(minimum?: number) {
  const result = await catalogMaintenanceIpc.summary()
  if (
    result?.protocolVersion !== 'derate.catalog/1.0' ||
    !Number.isSafeInteger(result.generation) ||
    result.generation < 0 ||
    (minimum !== undefined && result.generation < minimum) ||
    !Array.isArray(result.mounts) ||
    !Array.isArray(result.history) ||
    typeof result.snapshotKey !== 'string' ||
    !result.counts ||
    !['draft', 'verified', 'tombstone'].every((status) => {
      const count = result.counts[status as keyof Summary['counts']]
      return Number.isSafeInteger(count) && count >= 0
    })
  )
    throw new Error('catalog-summary-invalid')
  if (!active) return
  if (
    summary.value?.generation !== result.generation ||
    summary.value?.snapshotKey !== result.snapshotKey
  ) {
    lookup.value = undefined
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
  if (!canManage.value) return
  await run(async () => {
    const expectedGeneration = currentGeneration()
    const result = await catalogMaintenanceIpc.preview({
      expectedGeneration
    })
    if (!result) return
    if (
      !active ||
      result.expectedGeneration !== expectedGeneration ||
      currentGeneration() !== expectedGeneration
    ) {
      await discard(result.token)
      if (active) throw new Error('stale-generation')
      return
    }
    replaceConfirmed.value = false
    olderConfirmed.value = false
    selectionReauthorized.value = false
    preview.value = result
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
    await afterMutation(result, item.olderDirection ? tr('已切换到所选历史版本。', 'Switched to selected historical version.') : tr('已确认导入。', 'Import confirmed.'))
  })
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
  return run(async () => {
    const generation = await commitNative(() =>
      catalogMaintenanceIpc.change({
        expectedGeneration: currentGeneration(),
        change: value
      })
    )
    await afterMutation(generation, tr('已更新挂载。', 'Mount updated.'))
  })
}

function restoreSeed() {
  if (!canManage.value || seedEnabled.value) return
  return run(async () => {
    const generation = await commitNative(() =>
      catalogMaintenanceIpc.restoreSeed({
        expectedGeneration: currentGeneration()
      })
    )
    await afterMutation(generation, tr('已恢复内置 Seed。', 'Built-in Seed restored.'))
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
  if (!canManage.value || !external(packageId)) return
  return run(async () => {
    const expectedGeneration = currentGeneration()
    const result = await catalogMaintenanceIpc.previewHistory({
      expectedGeneration,
      packageId
    })
    if (
      !active ||
      result.packageId !== packageId ||
      result.expectedGeneration !== expectedGeneration ||
      currentGeneration() !== expectedGeneration
    ) {
      await discard(result.token)
      if (active) throw new Error('stale-generation')
      return
    }
    recoveryConfirmation.value = ''
    recovery.value = result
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
    await afterMutation(generation, tr('包历史已清除；重新挂载后需要重新授权。', 'Package history cleared; mounting again requires new authorization.'))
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
    if (result && result.partKey !== partKey) throw new Error('catalog-identity-conflict')
    if (active && exactKey.value === partKey) lookup.value = result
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
      <h3>{{ tr('本地器件库 · Catalog 1.0', 'Local Catalog · Catalog 1.0') }}</h3>
      <p>{{ tr('高优先级的整条记录胜出。仅供参考的包不会用于自动选用。', 'The complete higher-priority record wins. Reference-only packages cannot authorize automatic selection.') }}</p>
    </header>
    <p v-if="notice" role="status">{{ notice }}</p>
    <p v-if="error" class="cl-error" role="alert">{{ error }}</p>

    <div class="cl-actions">
      <el-button
        :disabled="busy || !!preview || !!recovery || !!selectionConfirmation"
        @click="refreshManually"
      >
        {{ tr('刷新状态', 'Refresh status') }}
      </el-button>
      <el-button :disabled="!canManage" data-testid="catalog-local-choose" @click="choose">
        {{ tr('选择 ZIP 并预览', 'Select ZIP and preview') }}
      </el-button>
      <el-button :disabled="!canManage || seedEnabled" @click="restoreSeed"
        >{{ tr('恢复内置 Seed', 'Restore built-in Seed') }}</el-button
      >
    </div>

    <template v-if="summary">
      <p v-if="summary.legacyDetected" role="status" class="cl-notice" data-testid="catalog-local-legacy-notice">
        {{ tr('检测到旧版元器件库备份，未自动接入；当前仅使用独立 Catalog 1.0 本地库，原旧库文件保持不变。', 'Legacy Catalog backup detected but not opened. The separate Catalog 1.0 library is active; legacy files are unchanged.') }}
      </p>
      <p data-testid="catalog-local-counts">
        {{ tr(`代数 ${summary.generation} · 有效记录：已核验 ${summary.counts.verified}、草稿 ${summary.counts.draft}、屏蔽 ${summary.counts.tombstone}`, `Generation ${summary.generation} · Effective records: ${summary.counts.verified} verified, ${summary.counts.draft} draft, ${summary.counts.tombstone} tombstones`) }}
      </p>
      <section :aria-label="tr('挂载顺序', 'Mount order')">
        <h4>{{ tr('挂载顺序（由高到低）', 'Mount order (high to low)') }}</h4>
        <p v-if="!mounts.length">{{ tr('当前没有挂载包。', 'No mounted packages.') }}</p>
        <ol v-else class="cl-records">
          <li
            v-for="(item, index) in mounts"
            :key="item.packageId"
            :data-testid="'catalog-local-mount-' + item.packageId"
          >
            <p>
              <strong>{{ index + 1 }}. {{ item.packageId }} / {{ item.version }}</strong>
              · {{ item.enabled ? tr('启用', 'Enabled') : tr('停用', 'Disabled') }} ·
              {{ item.usage === 'selection' ? tr('允许选用', 'Selection allowed') : tr('仅供参考', 'Reference only') }}
            </p>
            <p>
              {{ tr('来源：', 'Source:') }}{{
                embedded(item.packageId) ? tr('内置 Seed（虚拟参考，不可采购）', 'Built-in Seed (virtual reference, not for procurement)') : item.sourceId
              }}
              · {{ tr(`包内 ${item.partCount} 条 · 被遮蔽 ${item.shadowedCount} 条`, `${item.partCount} package records · ${item.shadowedCount} shadowed`) }} ·
              {{ formatLocalDateTime(item.generatedAt) }}
            </p>
            <p v-if="item.archiveSha256"
              >ZIP SHA-256：<code>{{ item.archiveSha256 }}</code></p
            >
            <div class="cl-actions">
              <el-button size="small" :disabled="!canManage || index === 0" @click="move(index, -1)"
                >{{ tr('上移', 'Move up') }}</el-button
              >
              <el-button
                size="small"
                :disabled="!canManage || index === mounts.length - 1"
                @click="move(index, 1)"
                >{{ tr('下移', 'Move down') }}</el-button
              >
              <el-button
                size="small"
                :disabled="!canManage"
                @click="
                  change({ kind: 'enabled', packageId: item.packageId, enabled: !item.enabled })
                "
              >
                {{ item.enabled ? tr('停用', 'Disabled') : tr('启用', 'Enabled') }}
              </el-button>
              <template v-if="item.origin === 'external' && canAuthorize(item.packageId)">
                <el-button
                  v-if="item.usage === 'reference'"
                  size="small"
                  :disabled="!canManage"
                  @click="selectionConfirmation = item"
                >
                  {{ tr('授权选用', 'Authorize selection') }}
                </el-button>
                <el-button
                  v-else
                  size="small"
                  :disabled="!canManage"
                  @click="change({ kind: 'usage', packageId: item.packageId, usage: 'reference' })"
                >
                  {{ tr('撤销选用', 'Revoke selection') }}
                </el-button>
              </template>
              <el-button
                size="small"
                :disabled="!canManage"
                @click="change({ kind: 'unmount', packageId: item.packageId })"
              >
                {{ tr('卸载（保留历史）', 'Unmount (keep history)') }}
              </el-button>
            </div>
          </li>
        </ol>
      </section>

      <section v-if="selectionConfirmation" class="cl-card" data-testid="catalog-local-grant">
        <h4>{{ tr(`允许自动选用 ${selectionConfirmation.packageId}？`, `Allow automatic selection of ${selectionConfirmation.packageId}?`) }}</h4>
        <p>{{ tr('授权仅适用于当前来源。已核验记录仍须满足偏好、生命周期与证据要求。换源时撤销本授权。', 'Authorization applies to this source only. Verified records must still meet preference, lifecycle and evidence requirements. A source change revokes authorization.') }}</p>
        <div class="cl-actions">
          <el-button :disabled="busy" type="warning" @click="grantSelection">{{ tr('确认授权', 'Confirm authorization') }}</el-button>
          <el-button :disabled="busy" @click="selectionConfirmation = undefined">{{ tr('取消', 'Cancel') }}</el-button>
        </div>
      </section>

      <section v-if="preview" class="cl-card" data-testid="catalog-local-preview">
        <h4>{{ tr('预览：', 'Preview:') }} {{ preview.packageId }} / {{ preview.version }}</h4>
        <p>{{ tr(`包内 ${preview.partCount} 条`, `${preview.partCount} package records`) }} · {{ formatLocalDateTime(preview.generatedAt) }}</p>
        <p
          >ZIP SHA-256：<code>{{ preview.archiveSha256 }}</code></p
        >
        <p data-testid="catalog-local-preview-impact">
          {{ tr(`新增 ${preview.impact.added} · 覆盖 ${preview.impact.overridden} · 被遮蔽 ${preview.impact.shadowed} · 草稿 ${preview.impact.draft} · 屏蔽`, `Added ${preview.impact.added} · Overridden ${preview.impact.overridden} · Shadowed ${preview.impact.shadowed} · Draft ${preview.impact.draft} · Tombstones`) }}
          {{ preview.impact.tombstone }}
        </p>
        <p v-if="preview.impact.retiredWinners">{{ tr(`不再胜出 ${preview.impact.retiredWinners} 条`, `${preview.impact.retiredWinners} retired winners`) }}</p>
        <div v-if="preview.olderDirection" data-testid="catalog-local-older-version">
          <p role="alert"
            >{{ tr('所选数据包不是历史最高版本。', 'Selected package is not the highest accepted version.') }}{{ olderDirectionLabels[preview.olderDirection] }}</p
          >
          <p
            >{{ tr('当前：', 'Current:') }}{{
              preview.current
                ? preview.current.version + ' · ' + formatLocalDateTime(preview.current.generatedAt)
                : tr('未挂载', 'Not mounted')
            }}</p
          >
          <p v-if="preview.highest"
            >{{ tr('历史最高：', 'Highest accepted:') }}{{ preview.highest.version }} ·
            {{ formatLocalDateTime(preview.highest.generatedAt) }}</p
          >
          <p>{{ tr('不会清除历史或恢复旧授权。', 'This does not clear history or restore old authorization.') }}</p>
          <label>
            <input v-model="olderConfirmed" type="checkbox" :disabled="busy" />
            {{ tr('确认使用这份旧版 ZIP', 'Confirm use of this older ZIP') }}
          </label>
        </div>
        <label v-if="preview.sourceChanged">
          <input v-model="replaceConfirmed" type="checkbox" :disabled="busy" @change="clearUncheckedSelectionGrant" />
          {{ tr('确认更换来源。撤销旧来源的选用授权，新来源默认仅供参考。', 'Confirm source replacement. Old selection authorization is revoked; new source is reference-only by default.') }}
        </label>
        <div v-if="canReauthorize" data-testid="catalog-local-reauthorize">
          <p v-if="preview.current">
            {{ tr('当前授权版本：', 'Current authorized version:') }}{{ preview.current.version }} · <code>{{ preview.current.archiveSha256 }}</code>
          </p>
          <p>{{ tr('只有新来源中满足证据要求的记录能参与自动选用；不会恢复历史授权。', 'Only evidence-eligible new-source records can be used automatically; prior authorizations are not restored.') }}</p>
          <label>
            <input v-model="selectionReauthorized" type="checkbox" :disabled="busy || !replaceConfirmed" />
            {{ tr('同时授权此新版本选用', 'Also authorize this version for selection') }}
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
            {{ preview.olderDirection ? tr('确认切换至所选版本', 'Confirm switch to selected version') : tr('确认导入', 'Confirm import') }}
          </el-button>
          <el-button ref="cancelButton" :disabled="busy" @click="cancelImport">{{ tr('取消预览', 'Cancel preview') }}</el-button>
        </div>
      </section>

      <section v-if="unmounted.length" :aria-label="tr('已卸载包历史', 'Unmounted package history')">
        <h4>{{ tr('已卸载包历史', 'Unmounted package history') }}</h4>
        <ul class="cl-records">
          <li v-for="item in unmounted" :key="item.packageId">
            {{ item.packageId }} · {{ item.sourceId }} · {{ tr(`${item.versions} 个版本`, `${item.versions} versions`) }}
            <el-button
              v-if="external(item.packageId)"
              size="small"
              :disabled="!canManage"
              @click="startRecovery(item.packageId)"
            >
              {{ tr('查看清除历史影响', 'Review history-clearing impact') }}
            </el-button>
          </li>
        </ul>
      </section>

      <section v-if="recovery" class="cl-card" data-testid="catalog-local-recovery">
        <h4>{{ tr(`清除 ${recovery.packageId} 的包历史`, `Clear package history: ${recovery.packageId}`) }}</h4>
        <p
          >{{ tr('来源：', 'Source:') }}{{ recovery.sourceId }} · {{ tr('最高生成时间：', 'Highest generated time:') }}{{
            formatLocalDateTime(recovery.generatedAt)
          }}</p
        >
        <p>{{ tr('受影响版本：', 'Affected versions:') }}{{ recovery.versions.join('、') }}</p>
        <p>{{ tr('清除后失去这些版本的回滚保护，重新导入须重新授权。不删除原包或已有选型历史。', 'Clearing removes rollback protection for these versions. Reimport requires new authorization; original package and existing selection history are not deleted.') }}</p>
        <label>
          {{ tr('输入包 ID 确认', 'Enter package ID to confirm') }}
          <input v-model="recoveryConfirmation" autocomplete="off" :disabled="busy" />
        </label>
        <div class="cl-actions">
          <el-button
            :disabled="busy || recoveryConfirmation !== recovery.packageId"
            type="danger"
            @click="confirmRecovery"
          >
            {{ tr('确认清除历史', 'Confirm clear history') }}
          </el-button>
          <el-button :disabled="busy" @click="cancelRecovery">{{ tr('取消清除历史', 'Cancel clearing history') }}</el-button>
        </div>
      </section>

      <section class="cl-card">
        <h4>{{ tr('按身份精确查询', 'Exact identity lookup') }}</h4>
        <form class="cl-actions" @submit.prevent="search">
          <label>
            {{ tr('厂家标识', 'Manufacturer identifier') }}
            <input
              v-model="manufacturer"
              :disabled="busy"
              autocomplete="off"
              @input="lookup = undefined"
            />
          </label>
          <label>
            {{ tr('完整料号', 'Complete part number') }}
            <input
              v-model="partNumber"
              :disabled="busy"
              autocomplete="off"
              @input="lookup = undefined"
            />
          </label>
          <el-button native-type="submit" :disabled="!canManage || !exactKey">{{ tr('查询', 'Search') }}</el-button>
        </form>
        <p v-if="lookup === null" role="status">{{ tr('当前快照没有该身份。', 'Identity not found in current snapshot.') }}</p>
        <div v-else-if="lookup" data-testid="catalog-local-lookup" role="status">
          <p>{{ lookup.partKey }} · {{ lookup.packageId }} / {{ lookup.version }}</p>
          <p v-if="lookup.record.status === 'tombstone'"
            >{{ tr('已被上述来源屏蔽，不可用于推荐或新选用。', 'Shadowed by the source above; unavailable for recommendation or new selection.') }}</p
          >
          <p v-else>
            {{ lookup.record.status === 'verified' ? tr('已核验', 'Verified') : tr('草稿', 'Draft') }} ·
            {{ lookup.record.seriesName || lookup.record.series || tr('未标注系列', 'Unspecified series') }}
            <template v-if="!lookup.record.series && lookup.record.seriesName"
              >{{ tr('（未标注系列组）', '(Unspecified series group)') }}</template
            >
          </p>
        </div>
      </section>
    </template>
  </section>
</template>

<style scoped>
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
