<script setup lang="ts">
import { t } from '@/composables/useLocale'
import { ref, computed, shallowRef, onMounted, onUnmounted } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { DERATE_RELEASES_URL } from '@/infrastructure/desktop/releaseConfig'
import { getVersion } from '@tauri-apps/api/app'
import { getCatalogApplication } from '@/features/catalog'
import { formatCatalogUserError } from '@/features/catalog-records/read'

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
const mounts = computed(() => catalog.value.native?.mounts.filter((mount) => mount.enabled) ?? [])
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
  if (catalog.value.native)
    return t('settings.catalog-draft-generation', {
      generation: String(catalog.value.native.generation),
      draft: String(catalog.value.native.counts.draft)
    })
  return current.state === 'no-active' ? t('settings.desktop-catalog-only') : current.detail
})
const summaryLabel = computed(() => {
  const current = summary.value
  if (!current) return t('settings.reading-catalog')
  switch (current.state) {
    case 'read-failed':
      return t('settings.catalog-read-failed')
    case 'recovery-required':
      return t('settings.catalog-recovery-required')
    case 'unavailable':
      return t('settings.catalog-unavailable')
    case 'no-active':
      return current.label === '浏览器模式' ? t('settings.browser-mode') : current.label
    default:
      return current.label
  }
})
const unsubscribe = owner.subscribe((state) => {
  catalog.value = state
})
onUnmounted(unsubscribe)
onMounted(() => {
  void owner.refreshStatus()
  void getVersion()
    .then((version) => {
      appVersion.value = version
    })
    .catch(() => {})
})
</script>

<template>
  <div class="app-info">
    <div class="version-row">
      <span class="application-version" data-testid="about-version">
        {{ t('settings.version') }} {{ appVersion ? 'v' + appVersion : t('settings.unavailable') }}
      </span>
      <a
        :href="DERATE_RELEASES_URL"
        target="_blank"
        rel="noopener noreferrer"
        @click="openReleases"
        >{{ t('settings.check-updates-on-github-releases') }}</a
      >
    </div>
    <p v-if="releasesError" role="status"
      >{{ t('settings.could-not-open-browser-visit-manually') }} {{ DERATE_RELEASES_URL }}</p
    >
    <div class="status-catalog" :title="summaryDetail">
      <strong>{{ summaryLabel }}</strong>
      <div v-if="mounts.length">
        {{
          t('settings.enabled-packages-verified', {
            length: String(mounts.length),
            value: String(catalog.native?.counts.verified ?? 0)
          })
        }}
      </div>
      <div v-else-if="summary?.state === 'no-active'">{{
        t('settings.no-active-catalog-0-verified')
      }}</div>
      <div v-if="summary?.state !== 'no-active' && summaryDetail">{{ summaryDetail }}</div>
      <div
        v-if="catalog.error && catalog.error !== 'catalog-local-projection-limit' && mounts.length"
        role="status"
        >{{ t('settings.read-failed-showing-last-valid-information') }}</div
      >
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

.application-version {
  padding: 4px 0;
}

.status-catalog {
  font-size: 13px;
  color: var(--tool-wb-text-secondary);
}

.status-catalog strong {
  font-size: 14px;
  color: var(--tool-wb-text-primary);
}
</style>
