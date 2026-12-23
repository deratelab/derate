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
import { locale, setLocale, tr } from '@/composables/useLocale'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { PART_CATEGORY_LABELS } from '@/domain/part-number/category-labels'
import {
  PART_CATEGORIES,
  defaultManufacturerConfig,
  manufacturersForCategory,
  type ManufacturerId
} from '@/domain/part-number/manufacturer-policy'
import { useDesktopSettingsStoreWithOut } from './desktopSettings'
import { SETTINGS_ENTRY, SETTINGS_SECTIONS } from '@/app/router/settings-navigation'
import ManufacturerPreferences from './ManufacturerPreferences.vue'
import DiagnosticSettings from './DiagnosticSettings.vue'
import ShortcutSettings from './ShortcutSettings.vue'

import { themes, themeMode, setTheme } from '@/composables/useDesktopTheme'
import CatalogMaintenance from './CatalogMaintenance.vue'

defineOptions({ name: 'DesktopSettings' })
type SettingsSection = typeof SETTINGS_SECTIONS[number]['id']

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
const sectionEnglish: Record<SettingsSection, string> = {
  manufacturers: 'Manufacturers',
  'manufacturer-preferences': 'Manufacturer preferences',
  'catalog-maintenance': 'Local Catalog',
  diagnostics: 'Diagnostics',
  shortcuts: 'Shortcuts'
}

// 首次打开偏好时才加载事实，切换分区保留尚未保存的编辑。
const preferencesVisited = ref(false)
watch(activeSection, section => {
  if (section === 'manufacturer-preferences') preferencesVisited.value = true
}, { immediate: true })

function selectSection(section: SettingsSection): void {
  activeSection.value = section
  void router.replace({
    path: route.path,
    query: { ...route.query, section: section === SETTINGS_ENTRY.defaultModule ? undefined : section }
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
    tr('厂家设置中有未保存的修改，离开后将丢弃这些修改。', 'Unsaved manufacturer settings will be discarded if you leave.'),
    tr('离开全局设置？', 'Leave settings?'),
    {
      confirmButtonText: tr('放弃修改并离开', 'Discard and leave'),
      cancelButtonText: tr('继续编辑', 'Keep editing'),
      type: 'warning',
      closeOnClickModal: false,
      customClass: 'wb-overlay'
    }
  ).then(() => true, () => false).finally(() => { pendingLeave = null })
  return pendingLeave
})

/** 外部生效的配置不能被旧草稿无提示覆盖。 */
const conflict = computed(() => draftRevision.value !== settingsStore.revision)

/** 存储状态提示文本（不暴露技术细节） */
const storageHint = computed(() => {
  switch (settingsStore.storageStatus) {
    case 'session-only':
      return tr('仅本次会话有效，未能写入本地存储。', 'Applies to this session only; local storage is unavailable.')
    case 'read-unavailable':
      return tr('无法读取本地设置，当前有效配置仅在本次会话保留。', 'Cannot read local settings. The active configuration is retained for this session only.')
    case 'recovered-invalid':
      return tr('原设置无法识别，已保留当前有效配置（未覆盖原值）。', 'Unrecognized saved settings. Active settings retained; original data not overwritten.')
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
    ElMessage.success({ message: tr('已保存并应用', 'Saved and applied'), customClass: 'wb-message', showClose: true, duration: 3500 })
  } else {
    ElMessage.warning({
      message: tr('已应用，但未能保存到本地存储（仅本次会话有效）', 'Applied for this session, but not saved to local storage'),
      customClass: 'wb-message', showClose: true, duration: 3500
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
    ElMessage.success({ message: tr('已保存到本地存储', 'Saved to local storage'), customClass: 'wb-message', showClose: true, duration: 3500 })
  } else {
    ElMessage.warning({ message: tr('仍然无法写入本地存储', 'Still unable to write local storage'), customClass: 'wb-message', showClose: true, duration: 3500 })
  }
}
</script>

<template>
  <div class="desktop-settings" data-testid="desktop-settings">
    <header class="ds-header">
      <h2>{{ tr(SETTINGS_ENTRY.title, 'Settings') }}</h2>
      <p class="ds-subtitle">{{ tr('设置保存在本机，离线也可使用。', 'Settings are stored locally and work offline.') }}</p>
    </header>

    <div class="ds-layout">
      <nav class="ds-nav" :aria-label="tr('设置分区', 'Settings sections')">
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
          {{ tr(section.label, sectionEnglish[section.id]) }}
        </button>
        <div class="ds-theme" role="group" :aria-label="tr('外观主题', 'Appearance theme')">
          <label for="desktop-theme">{{ tr('外观', 'Appearance') }}</label>
          <select id="desktop-theme" :value="themeMode" @change="changeTheme">
            <option v-for="(label, mode) in themes" :key="mode" :value="mode">{{ tr(label, mode === 'system' ? 'System' : mode === 'dark' ? 'Dark' : 'Light') }}</option>
          </select>
          <label for="desktop-locale">{{ tr('语言', 'Language') }}</label>
          <select id="desktop-locale" :value="locale" @change="setLocale(($event.target as HTMLSelectElement).value)">
            <option value="zh-CN">简体中文</option>
            <option value="en-US">English</option>
          </select>
        </div>
      </nav>

      <section v-show="activeSection === 'manufacturers'" class="ds-section" :aria-label="tr('厂家管理', 'Manufacturers')">
        <h3 class="ds-section-title">{{ tr('厂家管理', 'Manufacturers') }}</h3>
        <p class="ds-section-desc">
          {{ tr('仅影响匹配与新增：未启用的厂家不会出现在匹配候选、推荐或新增条目中；料号解析与已有选型结果不受影响。', 'Only affects matching and new entries. Disabled manufacturers are excluded from match candidates, recommendations and new entries. Parsing and existing selections are unaffected.') }}
        </p>

        <div v-for="category in PART_CATEGORIES" :key="category" class="ds-category">
          <div class="ds-category-head">
            <span class="ds-category-label">{{ PART_CATEGORY_LABELS[category] }}</span>
            <span v-if="draft[category].length === 0" class="ds-empty-hint">{{ tr('当前范围为空', 'No manufacturers selected') }}</span>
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
          <el-button type="primary" @click="save">{{
            conflict ? tr('仍保存我的修改', 'Save my changes anyway') : tr('保存并应用', 'Save and apply')
          }}</el-button>
          <el-button :disabled="!dirty" @click="cancel">{{ tr('取消', 'Cancel') }}</el-button>
          <el-button text @click="restoreDefault">{{ tr('恢复默认', 'Restore defaults') }}</el-button>
        </footer>

        <p v-if="conflict" data-testid="settings-conflict" role="status">
          {{ tr('设置已在其他窗口更新，当前修改尚未应用。', 'Settings were updated in another window. Your changes have not been applied.') }}
          <el-button size="small" @click="resetDraft">{{ tr('重新载入当前设置', 'Reload current settings') }}</el-button>
        </p>

        <p v-if="dirty" class="ds-dirty" data-testid="settings-dirty" role="status">
          {{ tr('有未保存的修改；点击「保存并应用」后生效。', 'Unsaved changes. Save and apply to activate them.') }}
        </p>
        <p v-if="storageHint" class="ds-storage" data-testid="settings-storage" role="status">
          {{ storageHint }}
          <el-button v-if="canRetryPersist" size="small" text @click="retryPersist"
            >{{ tr('重试保存', 'Retry saving') }}</el-button
          >
        </p>

      </section>

      <section v-show="activeSection === 'manufacturer-preferences'" class="ds-section" :aria-label="tr('厂家偏好', 'Manufacturer preferences')">
        <ManufacturerPreferences v-if="preferencesVisited" ref="manufacturerPreferences" />
      </section>

      <section v-if="activeSection === 'diagnostics'" class="ds-section" :aria-label="tr('诊断信息', 'Diagnostics')">
        <DiagnosticSettings />
      </section>
      <section v-if="activeSection === 'shortcuts'" class="ds-section" :aria-label="tr('快捷键', 'Shortcuts')">
        <ShortcutSettings />
      </section>
      <section
        v-if="activeSection === 'catalog-maintenance'"
        class="ds-section"
        :aria-label="tr('本地器件库', 'Local Catalog')"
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
  flex: 0 0 160px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ds-theme {
  display: flex;
  padding: 12px 4px;
  margin-top: 12px;
  font-size: 13px;
  border-top: 1px solid var(--tool-wb-border);
  align-items: center;
  justify-content: space-between;
}

.ds-theme select {
  padding: 5px;
  color: var(--tool-wb-text-primary);
  background: var(--tool-wb-surface);
  border: 1px solid var(--tool-wb-border);
  border-radius: 6px;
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
  background: var(--tool-wb-surface, var(--el-bg-color, #fff));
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

  .ds-nav {
    flex-basis: auto;
    flex-flow: row wrap;
  }
}
</style>
