<script setup lang="ts">
import { t } from '@/composables/useLocale'
import { computed, reactive, watch } from 'vue'
import { createCandidateGroupView, type CandidateGroupView } from './ui-run'
import type { UiCandidateGroup } from './ui-run'
import CandidateResults from './CandidateResults.vue'
import { type BusinessCandidateRow, type CandidateGroupKey } from './businessCandidateDisplay'

defineOptions({ name: 'CandidateResultGroups' })

const props = withDefaults(
  defineProps<{
    groups: readonly UiCandidateGroup[]
    runId: string
    complete: boolean
    allowPaging?: boolean
    allowBringBack?: boolean
    state?: CandidateGroupView
  }>(),
  { allowPaging: true, allowBringBack: false }
)
const emit = defineEmits<{
  (e: 'toggle' | 'add' | 'detail' | 'bring-back', row: BusinessCandidateRow): void
  (e: 'page', key: CandidateGroupKey, page: number): void
}>()

const pageSize = 8
const fallback = reactive(createCandidateGroupView())
const state = computed(() => reactive(props.state ?? fallback))
const pageByGroup = computed(() => state.value.pageByGroup)
const expanded = computed(() => state.value.expanded)
const groups = computed(() => props.groups)
const resetKey = computed(() => props.runId)

watch(
  () => [resetKey.value, props.state],
  () => {
    if (state.value.resetKey === resetKey.value) return
    state.value.resetKey = resetKey.value
    for (const key of Object.keys(pageByGroup.value) as CandidateGroupKey[])
      pageByGroup.value[key] = 0
    expanded.value.clear()
    const has = (key: CandidateGroupKey) => groups.value.some((group) => group.key === key)
    if (has('exact')) expanded.value.add('exact')
    else if (has('compatible')) expanded.value.add('compatible')
    else if (has('reference')) expanded.value.add('reference')
    else if (has('preference-excluded')) expanded.value.add('preference-excluded')
    if (has('exact') && has('compatible')) expanded.value.delete('compatible')
  },
  { immediate: true }
)

function toggleGroup(key: CandidateGroupKey): void {
  if (expanded.value.has(key)) expanded.value.delete(key)
  else expanded.value.add(key)
}
function groupLabel(key: CandidateGroupKey): string {
  switch (key) {
    case 'exact':
      return t('materials.group-exact')
    case 'compatible':
      return t('materials.group-compatible')
    case 'reference':
      return t('materials.group-reference')
    case 'example':
      return t('materials.group-example')
    case 'preference-excluded':
      return t('materials.group-preference-excluded')
  }
}
</script>

<template>
  <div class="candidate-result-groups" data-testid="candidate-result-groups">
    <section
      v-for="group in groups"
      :key="group.key"
      class="candidate-result-group"
      :data-group="group.key"
    >
      <button
        type="button"
        class="candidate-result-group-toggle"
        :aria-expanded="expanded.has(group.key)"
        :data-testid="`candidate-group-${group.key}`"
        @click="toggleGroup(group.key)"
      >
        <span aria-hidden="true">{{ expanded.has(group.key) ? '▾' : '▸' }}</span>
        <span>{{ groupLabel(group.key) }}</span>
        <small v-if="group.key === 'example'">{{ t('materials.example-reference-only') }}</small>
        <span
          >（{{
            complete
              ? group.count
              : t('materials.available-group-unknown-total', { count: String(group.count) })
          }}）</span
        >
      </button>
      <CandidateResults
        v-if="expanded.has(group.key)"
        :rows="group.rows"
        :show-source-note="false"
        :allow-bring-back="allowBringBack"
        :total-count="complete ? group.count : undefined"
        :available-count="group.count"
        :page-offset="group.offset"
        :has-more="allowPaging && group.offset + group.rows.length < group.count"
        :has-previous="group.offset > 0"
        @toggle="emit('toggle', $event)"
        @add="emit('add', $event)"
        @detail="emit('detail', $event)"
        @bring-back="emit('bring-back', $event)"
        @next-page="emit('page', group.key, group.offset / pageSize + 1)"
        @previous-page="emit('page', group.key, group.offset / pageSize - 1)"
      />
    </section>
  </div>
</template>

<style scoped>
.candidate-result-groups {
  display: grid;
  gap: 8px;
  min-width: 0;
}

.candidate-result-group {
  min-width: 0;
  border: 1px solid var(--tool-wb-border, var(--el-border-color-light));
  border-radius: var(--tool-radius-sm, 4px);
}

.candidate-result-group-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 8px 10px;
  color: var(--tool-wb-text-primary, var(--el-text-color-primary));
  text-align: left;
  cursor: pointer;
  background: var(--tool-wb-surface, var(--el-bg-color));
  border: 0;
  border-radius: inherit;
}

.candidate-result-group-toggle:hover,
.candidate-result-group-toggle:focus-visible {
  color: var(--el-color-primary);
  background: var(--tool-wb-hover, var(--el-fill-color-light));
}

.candidate-result-group > :deep(.candidate-results) {
  padding: 0 8px 8px;
}
</style>
