<script setup lang="ts">
/**
 * 全局设置页。
 *
 * - 系统页面（同一 router 的 `/tools/settings`），首模块为「厂家管理」；页面只消费唯一
 *   `useDesktopSettingsStoreWithOut`，不创建第二份配置；
 * - 本地编辑 draft；「保存并应用」原子替换整份配置；「取消」仅丢弃 draft；「恢复默认」
 *   同样须保存应用，不逐开关隐式刷新匹配；
 * - 允许某类别全部关闭（明确当前范围为空，不自动重新开启）；
 * - 显示持久化成功 / 仅本次会话 / 错误与重试；不向用户展示技术 revision / Pinia / 内部别名；
 * - 通过静态 typed sections 组织设置分区，不创建插件框架。
 */
import { computed, reactive, ref, watch } from 'vue'
import { locale, setLocale, t } from '@/composables/useLocale'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  PART_CATEGORIES,
  PART_CATEGORY_LABELS,
  defaultManufacturerConfig,
  manufacturersForCategory,
  type ManufacturerId
} from '@/domain/part-number'
import { useDesktopSettingsStoreWithOut } from './desktopSettings'
import { SETTINGS_ENTRY, SETTINGS_SECTIONS } from '@/app/router/settings-navigation'
import ManufacturerPreferences from './ManufacturerPreferences.vue'
import DiagnosticSettings from './DiagnosticSettings.vue'
import ShortcutSettings from './ShortcutSettings.vue'

import { themes, themeMode, setTheme } from '@/composables/useDesktopTheme'
import CatalogMaintenance from './CatalogMaintenance.vue'
import ManagedMcpSettings from './ManagedMcpSettings.vue'

defineOptions({ name: 'DesktopSettings' })
type SettingsSection = (typeof SETTINGS_SECTIONS)[number]['id']

function changeTheme(event: Event) {
  const mode = (event.target as HTMLSelectElement).value
  if (mode === 'light' || mode === 'dark' || mode === 'system') setTheme(mode)
}

const settingsStore = useDesktopSettingsStoreWithOut()
const route = useRoute()
const router = useRouter()

function resolveRouteSection(raw: unknown): SettingsSection {
  return SETTINGS_SECTIONS.find((item) => item.id === raw)?.id ?? SETTINGS_ENTRY.defaultModule
}

const activeSection = ref<SettingsSection>(resolveRouteSection(route.query.section))
function sectionLabel(id: SettingsSection): string {
  return {
    manufacturers: t('settings.section-manufacturers'),
    'manufacturer-preferences': t('settings.section-manufacturer-preferences'),
    'catalog-maintenance': t('settings.section-local-catalog'),
    'managed-mcp': t('settings.section-mcp'),
    diagnostics: t('settings.section-diagnostics'),
    shortcuts: t('settings.shortcuts')
  }[id]
}

// 首次打开偏好时才加载事实，切换分区保留尚未保存的编辑。
const preferencesVisited = ref(false)
watch(
  activeSection,
  (section) => {
    if (section === 'manufacturer-preferences') preferencesVisited.value = true
  },
  { immediate: true }
)

function selectSection(section: SettingsSection): void {
  activeSection.value = section
  void router.replace({
    path: route.path,
    query: {
      ...route.query,
      section: section === SETTINGS_ENTRY.defaultModule ? undefined : section
    }
  })
}

watch(
  () => route.query.section,
  (section) => {
    activeSection.value = resolveRouteSection(section)
  }
)

const draftRevision = ref(settingsStore.revision)

/** 本地编辑草稿（保存应用前的临时状态；不直接影响业务快照） */
const draft = reactive<Record<'resistor' | 'mlcc' | 'inductor', ManufacturerId[]>>({
  resistor: [],
  mlcc: [],
  inductor: []
})

function resetDraft(): void {
  draft.resistor = [...settingsStore.config.resistor]
  draft.mlcc = [...settingsStore.config.mlcc]
  draft.inductor = [...settingsStore.config.inductor]
  draftRevision.value = settingsStore.revision
}
resetDraft()

/** 草稿是否与当前有效配置不同。 */
const dirty = computed(
  () =>
    draft.resistor.slice().sort().join(',') !==
      settingsStore.config.resistor.slice().sort().join(',') ||
    draft.mlcc.slice().sort().join(',') !== settingsStore.config.mlcc.slice().sort().join(',') ||
    draft.inductor.slice().sort().join(',') !==
      settingsStore.config.inductor.slice().sort().join(',')
)
const manufacturerPreferences = ref<InstanceType<typeof ManufacturerPreferences>>()
let pendingLeave: Promise<boolean> | null = null
onBeforeRouteLeave(() => {
  if (!dirty.value && !manufacturerPreferences.value?.hasUnsavedChanges()) return true
  pendingLeave ??= ElMessageBox.confirm(
    t('settings.unsaved-manufacturer-settings-will-be-discarded-if-you-leave'),
    t('settings.leave-settings'),
    {
      confirmButtonText: t('settings.discard-and-leave'),
      cancelButtonText: t('settings.keep-editing'),
      type: 'warning',
      closeOnClickModal: false
    }
  )
    .then(
      () => true,
      () => false
    )
    .finally(() => {
      pendingLeave = null
    })
  return pendingLeave
})

/** 外部生效的配置不能被旧草稿无提示覆盖。 */
const conflict = computed(() => draftRevision.value !== settingsStore.revision)

/** 存储状态提示文本（不暴露技术细节） */
const storageHint = computed(() => {
  switch (settingsStore.storageStatus) {
    case 'session-only':
      return t('settings.applies-to-this-session-only-local-storage-is-unavailable')
    case 'read-unavailable':
      return t('settings.cannot-read-local-settings-the-active-configuration-is-retained-for')
    case 'recovered-invalid':
      return t(
        'settings.unrecognized-saved-settings-active-settings-retained-original-data-not-overwritten'
      )
    default:
      return ''
  }
})

const canRetryPersist = computed(() => settingsStore.isSessionOnly)

function save(): void {
  const result = settingsStore.applyConfig({
    resistor: draft.resistor,
    mlcc: draft.mlcc,
    inductor: draft.inductor
  })
  resetDraft()
  if (result.persisted) {
    ElMessage.success({ message: t('settings.saved-and-applied'), showClose: true, duration: 3500 })
  } else {
    ElMessage.warning({
      message: t('settings.applied-for-this-session-but-not-saved-to-local-storage'),
      showClose: true,
      duration: 3500
    })
  }
}

function cancel(): void {
  resetDraft()
}

function restoreDefault(): void {
  const defaults = defaultManufacturerConfig()
  draft.resistor = [...defaults.resistor]
  draft.mlcc = [...defaults.mlcc]
  draft.inductor = [...defaults.inductor]
}

function retryPersist(): void {
  if (settingsStore.retryPersist()) {
    ElMessage.success({
      message: t('settings.saved-to-local-storage'),
      showClose: true,
      duration: 3500
    })
  } else {
    ElMessage.warning({
      message: t('settings.still-unable-to-write-local-storage'),
      showClose: true,
      duration: 3500
    })
  }
}
</script>

<template>
  <div class="desktop-settings" data-testid="desktop-settings">
    <header class="ds-header">
      <h2>{{ t('app.settings') }}</h2>
      <p class="ds-subtitle">{{ t('settings.settings-are-stored-locally-and-work-offline') }}</p>
    </header>

    <div class="ds-layout">
      <nav class="ds-nav" :aria-label="t('settings.settings-sections')">
        <button
          v-for="section in SETTINGS_SECTIONS"
          :key="section.id"
          type="button"
          class="ds-nav-item"
          :class="{ 'is-active': section.id === activeSection }"
          :data-testid="`settings-nav-${section.id}`"
          :aria-current="section.id === activeSection ? 'page' : undefined"
          @click="selectSection(section.id)"
        >
          {{ sectionLabel(section.id) }}
        </button>
        <div class="ds-theme" role="group" :aria-label="t('settings.appearance-theme')">
          <div class="ds-pref-field">
            <label for="desktop-theme">{{ t('settings.appearance') }}</label>
            <select id="desktop-theme" :value="themeMode" @change="changeTheme">
              <option v-for="(_, mode) in themes" :key="mode" :value="mode">{{
                mode === 'system'
                  ? t('settings.theme-system')
                  : mode === 'dark'
                    ? t('settings.theme-dark')
                    : t('settings.theme-light')
              }}</option>
            </select>
          </div>
          <div class="ds-pref-field">
            <label for="desktop-locale">{{ t('settings.language') }}</label>
            <select
              id="desktop-locale"
              :value="locale"
              @change="setLocale(($event.target as HTMLSelectElement).value)"
            >
              <option value="zh-CN">简体中文</option>
              <option value="en-US">English</option>
            </select>
          </div>
        </div>
      </nav>

      <section
        v-show="activeSection === 'manufacturers'"
        class="ds-section"
        :aria-label="t('settings.manufacturers')"
      >
        <h3 class="ds-section-title">{{ t('settings.manufacturers') }}</h3>
        <p class="ds-section-desc">
          {{
            t('settings.only-affects-matching-and-new-entries-disabled-manufacturers-are-excluded')
          }}
        </p>

        <div v-for="category in PART_CATEGORIES" :key="category" class="ds-category">
          <div class="ds-category-head">
            <span class="ds-category-label">{{
              category === 'resistor'
                ? t('materials.resistor')
                : category === 'mlcc'
                  ? t('materials.capacitor')
                  : category === 'inductor'
                    ? t('materials.inductor')
                    : PART_CATEGORY_LABELS[category]
            }}</span>
            <span v-if="draft[category].length === 0" class="ds-empty-hint">{{
              t('settings.no-manufacturers-selected')
            }}</span>
          </div>
          <el-checkbox-group v-model="draft[category]" class="ds-checkbox-group">
            <el-checkbox
              v-for="identity in manufacturersForCategory(category)"
              :key="identity.id"
              :value="identity.id"
            >
              {{ identity.label }}
            </el-checkbox>
          </el-checkbox-group>
        </div>

        <footer class="ds-actions">
          <el-button type="primary" :disabled="!dirty" @click="save">{{
            conflict ? t('settings.save-my-changes-anyway') : t('settings.save-and-apply')
          }}</el-button>
          <el-button :disabled="!dirty" @click="cancel">{{ t('settings.cancel') }}</el-button>
          <el-button text @click="restoreDefault">{{ t('settings.restore-defaults') }}</el-button>
        </footer>

        <p v-if="conflict" data-testid="settings-conflict" role="status">
          {{ t('settings.settings-were-updated-in-another-window-your-changes-have-not') }}
          <el-button size="small" @click="resetDraft">{{
            t('settings.reload-current-settings')
          }}</el-button>
        </p>

        <p v-if="dirty" class="ds-dirty" data-testid="settings-dirty" role="status">
          {{ t('settings.unsaved-changes-save-and-apply-to-activate-them') }}
        </p>
        <p v-if="storageHint" class="ds-storage" data-testid="settings-storage" role="status">
          {{ storageHint }}
          <el-button v-if="canRetryPersist" size="small" text @click="retryPersist">{{
            t('settings.retry-saving')
          }}</el-button>
        </p>
      </section>

      <section
        v-show="activeSection === 'manufacturer-preferences'"
        class="ds-section"
        :aria-label="t('settings.manufacturer-preferences')"
      >
        <ManufacturerPreferences v-if="preferencesVisited" ref="manufacturerPreferences" />
      </section>

      <section
        v-if="activeSection === 'managed-mcp'"
        class="ds-section ds-mcp"
        :aria-label="t('settings.mcp-title')"
      >
        <ManagedMcpSettings />
      </section>
      <section
        v-if="activeSection === 'diagnostics'"
        class="ds-section"
        :aria-label="t('settings.diagnostics')"
      >
        <DiagnosticSettings />
      </section>
      <section
        v-if="activeSection === 'shortcuts'"
        class="ds-section"
        :aria-label="t('settings.shortcuts')"
      >
        <ShortcutSettings />
      </section>
      <section
        v-if="activeSection === 'catalog-maintenance'"
        class="ds-section"
        :aria-label="t('settings.local-catalog')"
      >
        <CatalogMaintenance />
      </section>
    </div>
  </div>
</template>

<style scoped lang="scss">
.desktop-settings {
  max-width: 1040px;
  margin-inline: auto;
  padding: var(--tool-page-padding);
  color: var(--tool-wb-text-primary);
  background: var(--tool-wb-canvas);
}

.ds-header h2 {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
  line-height: 28px;
}

.ds-subtitle {
  margin: 4px 0 12px;
  font-size: 13px;
  line-height: 20px;
  color: var(--tool-wb-text-secondary);
}

.ds-layout {
  display: flex;
  gap: var(--tool-gap);
  align-items: flex-start;
}

.ds-nav {
  flex: 0 0 168px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ds-theme {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 2px 4px;
  margin-top: 12px;
  font-size: 13px;
  border-top: 1px solid var(--tool-wb-border);
}

.ds-pref-field {
  display: grid;
  gap: 5px;
  min-width: 0;
}

.ds-pref-field label {
  font-size: 12px;
  line-height: 1.3;
  color: var(--tool-wb-text-secondary, var(--el-text-color-secondary));
  white-space: nowrap;
}

.ds-theme select {
  width: 100%;
  height: 32px;
  min-width: 0;
  padding: 0 8px;
  font-size: 13px;
  color: var(--tool-wb-text-primary);
  cursor: pointer;
  background: var(--tool-wb-surface);
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-control, 6px);
  box-sizing: border-box;
}

.ds-theme select:hover {
  border-color: var(--tool-wb-text-secondary, var(--el-border-color-hover));
}

.ds-theme select:focus-visible {
  outline: 2px solid var(--tool-wb-accent, var(--el-color-primary));
  outline-offset: 1px;
}

.ds-nav-item {
  padding: 8px 12px;
  color: var(--el-text-color-primary);
  text-align: left;
  cursor: pointer;
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--tool-radius-sm, 4px);
}

.ds-nav-item:hover {
  background: var(--tool-wb-hover);
}

.ds-nav-item.is-active {
  font-weight: 600;
  color: var(--el-color-primary);
  border-color: var(--el-color-primary);
}

.ds-section {
  min-width: 0;
  padding: var(--tool-card-padding, 16px);
  background: var(--tool-wb-surface, var(--el-bg-color));
  border: 1px solid var(--tool-wb-border, var(--el-border-color-light));
  border-radius: var(--tool-radius-card, 6px);
  flex: 1;
}

.ds-section-title {
  margin: 0 0 6px;
  font-size: 16px;
  font-weight: 600;
}

.ds-section-desc {
  margin: 0 0 16px;
  font-size: 12.5px;
  color: var(--el-text-color-secondary);
}

.ds-category {
  margin-bottom: 16px;
}

.ds-category-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.ds-category-label {
  font-size: 14px;
  font-weight: 600;
}

.ds-empty-hint {
  font-size: 12px;
  color: var(--el-color-warning);
}

.ds-checkbox-group {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(156px, 1fr));
  gap: 4px 12px;
}

.ds-checkbox-group :deep(.el-checkbox) {
  height: auto;
  min-height: 32px;
  margin: 0;
  white-space: normal;
}

.ds-actions {
  display: flex;
  gap: 8px;
  margin-top: 8px;
}

.ds-dirty {
  margin: 10px 0 0;
  font-size: 12.5px;
  color: var(--el-color-warning);
}

.ds-storage {
  margin: 8px 0 0;
  font-size: 12.5px;
  color: var(--el-text-color-secondary);
}

@media (max-width: $bp-compact) {
  .ds-layout {
    flex-direction: column;
  }

  .ds-mcp {
    align-self: stretch;
  }

  .ds-nav {
    flex-basis: auto;
    flex-flow: row wrap;
  }

  .ds-theme {
    width: 100%;
    flex-direction: row;
  }

  .ds-pref-field {
    flex: 1 1 140px;
  }
}
</style>
