<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { t } from '@/composables/useLocale'
import { roleChoices, type BomImportRequest, type BomImportLayout } from './bomImportDialogs'
import {
  conflictingBomColumns,
  type BomColumnOverrides,
  type BomColumnRole
} from '@/features/materials/files/bom-columns'

const props = defineProps<{ request: BomImportRequest | null }>()
const emit = defineEmits<{
  (e: 'cancel'): void
  (e: 'layout', value: BomImportLayout): void
  (e: 'columns', value: BomColumnOverrides): void
}>()
const state = reactive({ preset: '', encoding: '', separator: '', worksheet: '', header: '' })
const roles = reactive<Record<number, BomColumnRole>>({})
watch(
  () => props.request,
  () => {
    Object.assign(state, { preset: '', encoding: '', separator: '', worksheet: '', header: '' })
    for (const key of Object.keys(roles)) delete roles[Number(key)]
  }
)
const form = ref<HTMLFormElement>()
function focusConflict() {
  form.value?.querySelector<HTMLSelectElement>('select[aria-invalid="true"]')?.focus()
}
const conflicts = computed(() =>
  props.request?.stage === 'columns' ? conflictingBomColumns(props.request.columns, roles) : []
)
const conflictText = computed(() =>
  conflicts.value
    .map(
      (column) => `${column.header || t('materials.empty-import-header')} (#${column.sourceColumn})`
    )
    .join(', ')
)
const headerRow = computed(() => (state.header.trim() ? Number(state.header) : undefined))
const valid = computed(
  () =>
    headerRow.value === undefined || (Number.isSafeInteger(headerRow.value) && headerRow.value > 0)
)
function submit() {
  if (!props.request) return
  if (props.request.stage === 'layout') {
    if (!valid.value) return
    emit('layout', {
      encoding: (state.encoding || undefined) as BomImportLayout['encoding'],
      separator: (state.separator || undefined) as BomImportLayout['separator'],
      worksheet: state.worksheet || undefined,
      headerRow: headerRow.value,
      preset: (state.preset || undefined) as BomImportLayout['preset']
    })
  } else {
    if (conflicts.value.length) return
    // Confirmation explicitly accepts the visible default Comment/Notes mapping.
    emit(
      'columns',
      Object.fromEntries(
        props.request.columns.map((column) => [column.index, roles[column.index] ?? column.role])
      )
    )
  }
}
</script>

<template>
  <el-dialog
    :model-value="request !== null"
    :title="
      request?.stage === 'layout'
        ? t('materials.read-file-layout')
        : t('materials.confirm-bom-column-roles')
    "
    width="min(680px, 94vw)"
    append-to-body
    :close-on-click-modal="false"
    @update:model-value="
      (open: boolean) => {
        if (!open) emit('cancel')
      }
    "
  >
    <form
      v-if="request"
      ref="form"
      data-testid="bom-import-form"
      class="bom-import-form"
      @submit.prevent="submit"
    >
      <template v-if="request.stage === 'layout'">
        <label
          >{{ t('materials.eda-preset') }}
          <select v-model="state.preset"
            ><option value="">{{ t('materials.generic-spreadsheet') }}</option
            ><option value="kicad">KiCad</option
            ><option value="altium">Altium</option
            ><option value="easyeda">EasyEDA</option></select
          >
        </label>
        <label
          >{{ t('materials.text-encoding') }}
          <select v-model="state.encoding"
            ><option value="">{{ t('materials.automatic') }}</option
            ><option value="utf-8">UTF-8</option
            ><option value="gbk">GBK</option
            ><option value="utf-16le">UTF-16LE</option></select
          >
        </label>
        <label
          >{{ t('materials.text-delimiter') }}
          <select v-model="state.separator"
            ><option value="">{{ t('materials.automatic') }}</option
            ><option value=",">{{ t('materials.comma') }}</option
            ><option value=";">{{ t('materials.semicolon') }}</option
            ><option :value="'\t'">{{ t('materials.tab') }}</option></select
          >
        </label>
        <label
          >{{ t('materials.xlsx-worksheet-blank-uses-first-sheet')
          }}<input v-model="state.worksheet"
        /></label>
        <label
          >{{ t('materials.physical-header-row-blank-uses-default')
          }}<input v-model="state.header" inputmode="numeric" :aria-invalid="!valid"
        /></label>
      </template>
      <template v-else>
        <p v-if="request.columns.some((column) => column.requiresConfirmation)" role="status">{{
          t('materials.comment-role-confirmation')
        }}</p>
        <p v-if="conflicts.length" role="alert" data-testid="bom-import-column-conflict"
          >{{ t('materials.import-duplicate-column-role', { columns: conflictText }) }}
          <el-button
            text
            size="small"
            data-testid="locate-column-conflict"
            @click="focusConflict"
            >{{ t('materials.feedback-locate-conflict') }}</el-button
          ></p
        >
        <label v-for="column in request.columns" :key="column.index">
          {{
            t('materials.import-column-sample', {
              index: String(column.sourceColumn),
              header: column.header || t('materials.empty-import-header'),
              sample: column.sample
                ? t('materials.import-column-sample-suffix', { sample: column.sample })
                : ''
            })
          }}
          <select
            :value="roles[column.index] ?? column.role"
            :aria-invalid="conflicts.some((conflict) => conflict.index === column.index)"
            @change="
              roles[column.index] = ($event.target as HTMLSelectElement).value as BomColumnRole
            "
          >
            <option v-for="[key, text] in roleChoices" :key="key" :value="key">{{
              t(text)
            }}</option>
          </select>
        </label>
      </template>
    </form>
    <template #footer>
      <el-button data-testid="bom-import-cancel" @click="emit('cancel')">{{
        t('materials.cancel')
      }}</el-button>
      <el-button
        data-testid="bom-import-confirm"
        type="primary"
        :disabled="request?.stage === 'layout' ? !valid : conflicts.length > 0"
        @click="submit"
        >{{ t('materials.confirm') }}</el-button
      >
    </template>
  </el-dialog>
</template>
<style scoped>
.bom-import-form {
  display: grid;
  gap: 12px;
  max-height: 55vh;
  overflow: auto;
}

.bom-import-form label {
  display: grid;
  gap: 6px;
  color: var(--tool-wb-text-secondary);
}

.bom-import-form input,
.bom-import-form select {
  min-width: 0;
  padding: 8px;
  color: var(--tool-wb-text-primary);
  background: var(--tool-wb-surface);
  border: 1px solid var(--tool-wb-control-border);
  border-radius: var(--tool-radius-sm);
  font: inherit;
}

.bom-import-form input:focus-visible,
.bom-import-form select:focus-visible {
  outline: 2px solid var(--tool-wb-accent);
  outline-offset: 1px;
}
</style>
