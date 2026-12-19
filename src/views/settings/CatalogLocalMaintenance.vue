<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { catalogErrorCode, formatCatalogUserError } from '@/data/catalog/read'
import { formatLocalDateTime } from '@/utils/catalog-display'

interface Mount {
  packageId: string
  version: string
  archiveSha256: string
  sourceId: string
  usage: 'reference' | 'selection'
  enabled: boolean
  priority: number
  generatedAt: string
  partCount: number
  origin: 'external' | 'embedded'
  shadowedCount: number
}

interface History {
  packageId: string
  sourceId: string
  generatedAt: string
  versions: number
  versionIds: string[]
}

interface Summary {
  protocolVersion: 'derate.catalog/1.0'
  generation: number
  mounts: Mount[]
  history: History[]
  counts: Record<'draft' | 'verified' | 'tombstone', number>
  snapshotKey: string
  legacyDetected?: boolean
}

interface VersionPoint {
  version: string
  generatedAt: string
  archiveSha256: string
}

interface ImportPreview {
  token: string
  expectedGeneration: number
  packageId: string
  version: string
  archiveSha256: string
  generatedAt: string
  partCount: number
  sourceChanged: boolean
  current?: VersionPoint | null
  highest?: VersionPoint | null
  olderDirection?: 'backward' | 'forward' | 'same-time' | 'unmounted' | null
  impact: Record<'added' | 'overridden' | 'shadowed' | 'draft' | 'tombstone', number> & {
    retiredWinners?: number
  }
}

interface RecoveryPreview extends Omit<History, 'versions' | 'versionIds'> {
  versions: string[]
  token: string
  expectedGeneration: number
}

interface Lookup {
  partKey: string
  packageId: string
  version: string
  record: {
    status: 'draft' | 'verified' | 'tombstone'
    series?: string | null
    seriesName?: string | null
  }
}

type Change =
  | { kind: 'usage'; packageId: string; usage: Mount['usage'] }
  | { kind: 'enabled'; packageId: string; enabled: boolean }
  | { kind: 'unmount'; packageId: string }
  | { kind: 'reorder'; packageIds: string[] }

const summary = shallowRef<Summary>()
const preview = shallowRef<ImportPreview>()
const recovery = shallowRef<RecoveryPreview>()
const lookup = shallowRef<Lookup | null>()
const busy = ref(false)
const notice = ref('')
const error = ref('')
const replaceConfirmed = ref(false)
const olderConfirmed = ref(false)
const cancelButton = ref<{ $el: HTMLButtonElement }>()
const olderDirectionLabels = {
  backward: '比当前版本更旧，将向后切换。',
  forward: '比当前版本更新，但仍早于历史最高版本。',
  'same-time': '与当前版本同一时刻，但仍早于历史最高版本。',
  unmounted: '当前未挂载；所选包早于历史最高版本。'
} as const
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
    return '器件库已经更新，请刷新并重新预览。'
  if (code === 'catalog-source-conflict') return '来源冲突。请核对来源后重新预览。'
  if (code === 'catalog-version-conflict') return '此版本已有不同的归档摘要，未应用变更。'
  if (code === 'catalog-version-rollback') return '此包早于已接受的版本，未应用变更。'
  if (code === 'catalog-history-in-use' || code === 'history-in-use')
    return '当前有运行仍引用这个包，不能清除历史。'
  if (code === 'catalog-history-mounted') return '请先卸载此包，再清除历史。'
  return formatCatalogUserError(reason) || '操作未完成，请刷新状态后重试。'
}

async function refresh(minimum?: number) {
  const result = await invoke<Summary>('catalog_local_summary')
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
  return invoke('catalog_local_discard', { token })
}

// Fence in-flight workbench selection before sending a write, not after it returns.
async function commitNative(write: () => Promise<number>): Promise<number> {
  window.dispatchEvent(new CustomEvent('derate-local-catalog-changing'))
  let generation: number | undefined
  try {
    generation = await write()
    return generation
  } finally {
    window.dispatchEvent(new CustomEvent('derate-local-catalog-changed', { detail: generation }))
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
    const result = await invoke<ImportPreview | null>('catalog_local_preview', {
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
    preview.value = result
  })
  const current = preview.value
  if (current?.olderDirection) {
    // The busy guard disables the buttons until run() completes.
    await nextTick()
    if (active && preview.value === current) cancelButton.value?.$el.focus()
  }
}

function confirmImport() {
  const item = preview.value
  if (
    !item ||
    (item.sourceChanged && !replaceConfirmed.value) ||
    (item.olderDirection && !olderConfirmed.value)
  )
    return
  return run(async () => {
    // A confirmation is single-use, including an unsuccessful attempt.
    preview.value = undefined
    const result = await commitNative(() =>
      invoke<number>('catalog_local_confirm', {
        token: item.token,
        replaceSource: item.sourceChanged && replaceConfirmed.value,
        ...(item.olderDirection ? { useOlderVersion: true } : {})
      })
    )
    await afterMutation(result, item.olderDirection ? '已切换到所选历史版本。' : '已确认导入。')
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
      invoke<number>('catalog_local_change', {
        expectedGeneration: currentGeneration(),
        change: value
      })
    )
    await afterMutation(generation, '已更新挂载。')
  })
}

function restoreSeed() {
  if (!canManage.value || seedEnabled.value) return
  return run(async () => {
    const generation = await commitNative(() =>
      invoke<number>('catalog_local_seed_restore', {
        expectedGeneration: currentGeneration()
      })
    )
    await afterMutation(generation, '已恢复内置 Seed。')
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
    const result = await invoke<RecoveryPreview>('catalog_local_history_preview', {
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
      invoke<number>('catalog_local_history_confirm', { token: item.token })
    )
    await afterMutation(generation, '包历史已清除；重新挂载后需要重新授权。')
  })
}

function search() {
  if (!canManage.value || !exactKey.value) return
  return run(async () => {
    lookup.value = undefined
    const partKey = exactKey.value
    const expectedGeneration = currentGeneration()
    const result = await invoke<Lookup | null>('catalog_local_lookup', {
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
      <h3>本地器件库 · Catalog 1.0</h3>
      <p>高优先级的整条记录胜出。仅供参考的包不会用于自动选用。</p>
    </header>
    <p v-if="notice" role="status">{{ notice }}</p>
    <p v-if="error" class="cl-error" role="alert">{{ error }}</p>

    <div class="cl-actions">
      <el-button
        :disabled="busy || !!preview || !!recovery || !!selectionConfirmation"
        @click="refreshManually"
      >
        刷新状态
      </el-button>
      <el-button :disabled="!canManage" data-testid="catalog-local-choose" @click="choose">
        选择 ZIP 并预览
      </el-button>
      <el-button :disabled="!canManage || seedEnabled" @click="restoreSeed"
        >恢复内置 Seed</el-button
      >
    </div>

    <template v-if="summary">
      <p v-if="summary.legacyDetected" role="status" class="cl-notice" data-testid="catalog-local-legacy-notice">
        检测到旧版元器件库备份，未自动接入；当前仅使用独立 Catalog 1.0 本地库，原旧库文件保持不变。
      </p>
      <p data-testid="catalog-local-counts">
        代数 {{ summary.generation }} · 有效记录：已核验 {{ summary.counts.verified }}、草稿
        {{ summary.counts.draft }}、屏蔽 {{ summary.counts.tombstone }}
      </p>
      <section aria-label="挂载顺序">
        <h4>挂载顺序（由高到低）</h4>
        <p v-if="!mounts.length">当前没有挂载包。</p>
        <ol v-else class="cl-records">
          <li
            v-for="(item, index) in mounts"
            :key="item.packageId"
            :data-testid="'catalog-local-mount-' + item.packageId"
          >
            <p>
              <strong>{{ index + 1 }}. {{ item.packageId }} / {{ item.version }}</strong>
              · {{ item.enabled ? '启用' : '停用' }} ·
              {{ item.usage === 'selection' ? '允许选用' : '仅供参考' }}
            </p>
            <p>
              来源：{{
                embedded(item.packageId) ? '内置 Seed（虚拟参考，不可采购）' : item.sourceId
              }}
              · 包内 {{ item.partCount }} 条 · 被遮蔽 {{ item.shadowedCount }} 条 ·
              {{ formatLocalDateTime(item.generatedAt) }}
            </p>
            <p v-if="item.archiveSha256"
              >ZIP SHA-256：<code>{{ item.archiveSha256 }}</code></p
            >
            <div class="cl-actions">
              <el-button size="small" :disabled="!canManage || index === 0" @click="move(index, -1)"
                >上移</el-button
              >
              <el-button
                size="small"
                :disabled="!canManage || index === mounts.length - 1"
                @click="move(index, 1)"
                >下移</el-button
              >
              <el-button
                size="small"
                :disabled="!canManage"
                @click="
                  change({ kind: 'enabled', packageId: item.packageId, enabled: !item.enabled })
                "
              >
                {{ item.enabled ? '停用' : '启用' }}
              </el-button>
              <template v-if="item.origin === 'external' && canAuthorize(item.packageId)">
                <el-button
                  v-if="item.usage === 'reference'"
                  size="small"
                  :disabled="!canManage"
                  @click="selectionConfirmation = item"
                >
                  授权选用
                </el-button>
                <el-button
                  v-else
                  size="small"
                  :disabled="!canManage"
                  @click="change({ kind: 'usage', packageId: item.packageId, usage: 'reference' })"
                >
                  撤销选用
                </el-button>
              </template>
              <el-button
                size="small"
                :disabled="!canManage"
                @click="change({ kind: 'unmount', packageId: item.packageId })"
              >
                卸载（保留历史）
              </el-button>
            </div>
          </li>
        </ol>
      </section>

      <section v-if="selectionConfirmation" class="cl-card" data-testid="catalog-local-grant">
        <h4>允许自动选用 {{ selectionConfirmation.packageId }}？</h4>
        <p>授权仅适用于当前来源。已核验记录仍须满足偏好、生命周期与证据要求。换源时撤销本授权。</p>
        <div class="cl-actions">
          <el-button :disabled="busy" type="warning" @click="grantSelection">确认授权</el-button>
          <el-button :disabled="busy" @click="selectionConfirmation = undefined">取消</el-button>
        </div>
      </section>

      <section v-if="preview" class="cl-card" data-testid="catalog-local-preview">
        <h4>预览：{{ preview.packageId }} / {{ preview.version }}</h4>
        <p>包内 {{ preview.partCount }} 条 · {{ formatLocalDateTime(preview.generatedAt) }}</p>
        <p
          >ZIP SHA-256：<code>{{ preview.archiveSha256 }}</code></p
        >
        <p data-testid="catalog-local-preview-impact">
          新增 {{ preview.impact.added }} · 覆盖 {{ preview.impact.overridden }} · 被遮蔽
          {{ preview.impact.shadowed }} · 草稿 {{ preview.impact.draft }} · 屏蔽
          {{ preview.impact.tombstone }}
        </p>
        <p v-if="preview.impact.retiredWinners">不再胜出 {{ preview.impact.retiredWinners }} 条</p>
        <div v-if="preview.olderDirection" data-testid="catalog-local-older-version">
          <p role="alert"
            >所选数据包不是历史最高版本。{{ olderDirectionLabels[preview.olderDirection] }}</p
          >
          <p
            >当前：{{
              preview.current
                ? preview.current.version + ' · ' + formatLocalDateTime(preview.current.generatedAt)
                : '未挂载'
            }}</p
          >
          <p v-if="preview.highest"
            >历史最高：{{ preview.highest.version }} ·
            {{ formatLocalDateTime(preview.highest.generatedAt) }}</p
          >
          <p>不会清除历史或恢复旧授权。</p>
          <label>
            <input v-model="olderConfirmed" type="checkbox" :disabled="busy" />
            确认使用这份旧版 ZIP
          </label>
        </div>
        <label v-if="preview.sourceChanged">
          <input v-model="replaceConfirmed" type="checkbox" :disabled="busy" />
          确认更换来源。撤销旧来源的选用授权，新来源仅供参考。
        </label>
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
            {{ preview.olderDirection ? '确认切换至所选版本' : '确认导入' }}
          </el-button>
          <el-button ref="cancelButton" :disabled="busy" @click="cancelImport">取消预览</el-button>
        </div>
      </section>

      <section v-if="unmounted.length" aria-label="已卸载包历史">
        <h4>已卸载包历史</h4>
        <ul class="cl-records">
          <li v-for="item in unmounted" :key="item.packageId">
            {{ item.packageId }} · {{ item.sourceId }} · {{ item.versions }} 个版本
            <el-button
              v-if="external(item.packageId)"
              size="small"
              :disabled="!canManage"
              @click="startRecovery(item.packageId)"
            >
              查看清除历史影响
            </el-button>
          </li>
        </ul>
      </section>

      <section v-if="recovery" class="cl-card" data-testid="catalog-local-recovery">
        <h4>清除 {{ recovery.packageId }} 的包历史</h4>
        <p
          >来源：{{ recovery.sourceId }} · 最高生成时间：{{
            formatLocalDateTime(recovery.generatedAt)
          }}</p
        >
        <p>受影响版本：{{ recovery.versions.join('、') }}</p>
        <p>清除后失去这些版本的回滚保护，重新导入须重新授权。不删除原包或已有选型历史。</p>
        <label>
          输入包 ID 确认
          <input v-model="recoveryConfirmation" autocomplete="off" :disabled="busy" />
        </label>
        <div class="cl-actions">
          <el-button
            :disabled="busy || recoveryConfirmation !== recovery.packageId"
            type="danger"
            @click="confirmRecovery"
          >
            确认清除历史
          </el-button>
          <el-button :disabled="busy" @click="cancelRecovery">取消清除历史</el-button>
        </div>
      </section>

      <section class="cl-card">
        <h4>按身份精确查询</h4>
        <form class="cl-actions" @submit.prevent="search">
          <label>
            厂家标识
            <input
              v-model="manufacturer"
              :disabled="busy"
              autocomplete="off"
              @input="lookup = undefined"
            />
          </label>
          <label>
            完整料号
            <input
              v-model="partNumber"
              :disabled="busy"
              autocomplete="off"
              @input="lookup = undefined"
            />
          </label>
          <el-button native-type="submit" :disabled="!canManage || !exactKey">查询</el-button>
        </form>
        <p v-if="lookup === null" role="status">当前快照没有该身份。</p>
        <div v-else-if="lookup" data-testid="catalog-local-lookup" role="status">
          <p>{{ lookup.partKey }} · {{ lookup.packageId }} / {{ lookup.version }}</p>
          <p v-if="lookup.record.status === 'tombstone'"
            >已被上述来源屏蔽，不可用于推荐或新选用。</p
          >
          <p v-else>
            {{ lookup.record.status === 'verified' ? '已核验' : '草稿' }} ·
            {{ lookup.record.seriesName || lookup.record.series || '未标注系列' }}
            <template v-if="!lookup.record.series && lookup.record.seriesName"
              >（未标注系列组）</template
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
