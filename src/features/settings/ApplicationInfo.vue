<script setup lang="ts">
import { ref, computed, shallowRef, onMounted, onUnmounted } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { DERATE_RELEASES_URL, releaseConfig } from '@/infrastructure/desktop/releaseConfig'
import { getVersion } from '@tauri-apps/api/app'
import { getCatalogApplication } from '@/features/catalog'
import { formatCatalogUserError } from '@/features/catalog-records/read'
import { updaterState, checkForUpdate, relaunchToUpdate } from '@/composables/useUpdater'

const isNative = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
const releasesError = ref(false)
async function openReleases(event: MouseEvent): Promise<void> {
  if (!isNative) return
  event.preventDefault()
  releasesError.value = false
  try {
    await invoke('open_derate_releases')
  } catch {
    releasesError.value = true
  }
}

const appVersion = ref('')
const owner = getCatalogApplication()
const catalog = shallowRef(owner.state)
const mounts = computed(() => catalog.value.native?.mounts.filter(mount => mount.enabled) ?? [])
const summary = computed(() => catalog.value.summary)
const summaryDetail = computed(() => {
  const current = summary.value
  if (!current) return ''
  if (
    current.state === 'recovery-required' ||
    current.state === 'read-failed' ||
    current.state === 'unavailable'
  ) {
    return formatCatalogUserError(current.detail)
  }
  return current.detail
})
const unsubscribe = owner.subscribe(state => { catalog.value = state })
onUnmounted(unsubscribe)
onMounted(() => {
  void owner.refreshStatus()
  void getVersion().then(version => { appVersion.value = version }).catch(() => {})
})

const updaterText = computed(() => {
  switch (updaterState.status) {
    case 'checking':
      return '检查更新中…'
    case 'downloading':
      return `更新下载中 ${updaterState.progress}%`
    case 'ready':
      return '重启完成更新'
    default:
      return '检查更新'
  }
})
</script>

<template>
  <div class="app-info">
    <div class="version-row">
      <span class="application-version" data-testid="about-version">
        应用版本 {{ appVersion ? 'v' + appVersion : '暂不可用' }}
      </span>
      <el-button
        v-if="releaseConfig.updaterEnabled"
        link
        type="primary"
        :disabled="updaterState.status === 'checking' || updaterState.status === 'downloading'"
        @click="updaterState.status === 'ready' ? relaunchToUpdate() : checkForUpdate()"
      >{{ updaterText }}</el-button>
      <a v-else :href="DERATE_RELEASES_URL" target="_blank" rel="noopener noreferrer" @click="openReleases">前往 GitHub Releases 检查更新</a>
    </div>
    <p v-if="releasesError" role="status">无法打开浏览器，请手动访问 {{ DERATE_RELEASES_URL }}</p>
    <div class="status-catalog" :title="summaryDetail">
      <strong>{{ summary?.label ?? '元器件库读取中…' }}</strong>
      <div v-if="mounts.length">
        {{ mounts.length }} 个已启用数据包 · {{ catalog.native?.counts.verified ?? 0 }} 条已核验
      </div>
      <div v-else-if="summary?.state === 'no-active'">未启用元器件库 · 0 条已核验</div>
      <div v-if="summary?.state !== 'no-active' && summaryDetail">{{ summaryDetail }}</div>
      <div v-if="catalog.error && mounts.length" role="status">读取异常，以上为上次有效信息。</div>
    </div>
  </div>
</template>

<style scoped>
.app-info {
  margin-bottom: 10px;
  line-height: 1.5;
}

.version-row {
  display: flex;
  margin-bottom: 6px;
  align-items: center;
  gap: 16px;
}

.application-version { padding: 4px 0; }

.status-catalog {
  font-size: 13px;
  color: var(--tool-wb-text-secondary);
}

.status-catalog strong {
  font-size: 14px;
  color: var(--tool-wb-text-primary);
}
</style>
