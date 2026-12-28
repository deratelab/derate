<script setup lang="ts">
import { t } from '@/composables/useLocale'
import { categoryText } from '../materialPresentation'
/**
 * 智能选型主输入面板：承接「自动识别 / 指定品类模糊检索 / 显式仅解析料号」三类底层查询意图。
 *
 * 各意图与品类范围的草稿、已提交文本、结果视图、错误与最近查询均由会话状态独立持有；
 * 每次执行只 emit 给正式页，分别路由至 kind=smart / text(固定品类) / parse，严禁折叠底层语义。
 */
import { computed } from 'vue'
import { CopyDocument } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { writeTextToClipboard } from '@/infrastructure/desktop/clipboard'
import type { BusinessRunView } from '@/features/materials/engine'
import { type PartCategory, type RuleCategory } from '@/domain/part-number'
import type { PassiveWorkspaceCategory } from '../materialWorkspaceNavigation'
import type { SmartParseScope, SmartQueryIntent, SmartRecentQuery } from '../sessionView'
import CandidateResults from './CandidateResults.vue'
import CandidatePoolPaging from './CandidatePoolPaging.vue'
import CandidateResultGroups from './CandidateResultGroups.vue'
import ParsedParameters from './ParsedParameters.vue'
import SpecUnderstandingDetails from './SpecUnderstandingDetails.vue'
import {
  candidatePoolSummary,
  type BusinessInputEvidence,
  type CandidateGroupView,
  type UiCandidateGroup
} from './ui-run'
import type { CandidateGroupKey } from '@/features/materials/candidate-display'
import {
  shouldSuggestMlccPackage,
  parsedIdentityFromDecision,
  parsedIdentityFromMatch,
  type BusinessCandidateRow,
  type ParsedIdentityView
} from './businessCandidateDisplay'
import { acceptMaterialSubmitShortcut } from './materialSubmitShortcut'

defineOptions({ name: 'SmartSelectionPanel' })

const INTENT_OPTIONS: readonly { id: SmartQueryIntent; label: string }[] = [
  {
    id: 'auto',
    get label() {
      return t('materials.auto-detect')
    }
  },
  {
    id: 'fuzzy',
    get label() {
      return t('materials.category-fuzzy-search')
    }
  },
  {
    id: 'parse',
    get label() {
      return t('materials.part-number-parsing')
    }
  }
]

const PASSIVE_SCOPE_OPTIONS: readonly { id: PassiveWorkspaceCategory; label: string }[] = [
  {
    id: 'resistor',
    get label() {
      return t('materials.resistor')
    }
  },
  {
    id: 'mlcc',
    get label() {
      return t('materials.capacitor-mlcc-ascii')
    }
  },
  {
    id: 'inductor',
    get label() {
      return t('materials.inductor')
    }
  }
]

const PARSE_SCOPE_OPTIONS: readonly { id: SmartParseScope; label: string }[] = [
  {
    id: 'auto',
    get label() {
      return t('materials.any-category')
    }
  },
  ...PASSIVE_SCOPE_OPTIONS
]

const FUZZY_EXAMPLES: Record<PassiveWorkspaceCategory, readonly string[]> = {
  resistor: ['10kΩ 0603 ±1% 1/10W', '100Ω 0603 ±1%'],
  mlcc: ['100nF 0603 X7R 50V ±10%', '22uF 0805 10V'],
  inductor: ['10uH 1A 功率电感', '2.2uH 3225']
}

const PARSE_EXAMPLES: Record<SmartParseScope, readonly string[]> = {
  auto: ['GR0603F10KT5G00', 'TCC0603X7R104K500CT', 'SKFB160808PB2R2M'],
  resistor: ['GR0603F10KT5G00', 'RC0603FR-0710KL'],
  mlcc: ['TCC0603X7R104K500CT', 'CL10B104KB8NNNC'],
  inductor: ['SKFB160808PB2R2M']
}

const props = withDefaults(
  defineProps<{
    intent?: SmartQueryIntent
    fuzzyCategory?: PassiveWorkspaceCategory
    parseCategory?: SmartParseScope
    run: BusinessRunView | null
    submitted: string
    draft?: string
    recentQueries?: readonly SmartRecentQuery[]
    groupView?: CandidateGroupView
    groups?: readonly UiCandidateGroup[]
    rows: BusinessCandidateRow[]
    hasChecked?: boolean
    category: PartCategory | null
    totalCount?: number
    pageOffset?: number
    hasMore?: boolean
    hasPrevious?: boolean
    busy?: boolean
    error?: string
    catalogDegraded?: boolean
  }>(),
  {
    intent: 'auto',
    fuzzyCategory: 'resistor',
    parseCategory: 'auto',
    recentQueries: () => [],
    totalCount: undefined,
    pageOffset: 0,
    hasMore: false,
    hasPrevious: false,
    busy: false,
    error: '',
    draft: '',
    hasChecked: undefined,
    catalogDegraded: false
  }
)

const emit = defineEmits<{
  (e: 'update:intent', intent: SmartQueryIntent): void
  (e: 'update:fuzzy-category', category: PassiveWorkspaceCategory): void
  (e: 'update:parse-category', category: SmartParseScope): void
  (e: 'clear-recent'): void
  (e: 'submit', text: string): void
  (e: 'run-example', text: string): void
  (e: 'update:draft', text: string): void
  (e: 'add', row: BusinessCandidateRow): void
  (e: 'toggle', row: BusinessCandidateRow): void
  (e: 'add-checked', rows: BusinessCandidateRow[]): void
  (e: 'detail', row: BusinessCandidateRow): void
  (e: 'next-page'): void
  (e: 'previous-page'): void
  (e: 'group-page', key: CandidateGroupKey, page: number): void
  (e: 'feedback-missing-spec'): void
  (
    e: 'enter-category',
    transfer: { category: RuleCategory; kind: 'search' | 'parse'; text: string }
  ): void
}>()

const input = computed({ get: () => props.draft, set: (value) => emit('update:draft', value) })
const evidence = computed<BusinessInputEvidence>(
  () => (props.run?.inputEvidence ?? {}) as BusinessInputEvidence
)
const runIntent = computed(() => String(evidence.value.intent ?? ''))
const isPnOnly = computed(() => runIntent.value === 'PN_ONLY')
const hasAmbiguity = computed(
  () => props.run?.ruleEvidence.some((item) => item.status === 'ambiguous') ?? false
)
const isHeroEmpty = computed(() => props.intent === 'auto' && !props.run && !props.busy)

const fuzzyCategoryLabel = computed(() => categoryText(props.fuzzyCategory))
const parseScopeLabel = computed(() =>
  props.parseCategory === 'auto' ? t('materials.any-category') : categoryText(props.parseCategory)
)

const submitButtonLabel = computed(() => {
  if (props.intent === 'fuzzy') return t('materials.search')
  if (props.intent === 'parse') return t('materials.parse')
  return t('materials.recognize-and-query')
})

const inputPlaceholder = computed(() => {
  if (props.intent === 'fuzzy') {
    return t('materials.enter-specifications-or-description-e-g-ctrl-enter-to-search', {
      value: String(fuzzyCategoryLabel.value),
      value2: String(FUZZY_EXAMPLES[props.fuzzyCategory][0])
    })
  }
  if (props.intent === 'parse') {
    const scopeHint =
      props.parseCategory === 'auto'
        ? t('materials.any-category-suffix')
        : t('materials.in', { value: String(parseScopeLabel.value) })
    return t('materials.enter-full-part-number-e-g-ctrl-enter-to-parse', {
      scopeHint: String(scopeHint),
      value: String(PARSE_EXAMPLES[props.parseCategory][0])
    })
  }
  return t('materials.enter-full-part-number-specification-or-description-ctrl-enter-to')
})

const activeExamples = computed<readonly string[]>(() => {
  if (props.intent === 'fuzzy') return FUZZY_EXAMPLES[props.fuzzyCategory]
  if (props.intent === 'parse') return PARSE_EXAMPLES[props.parseCategory]
  return []
})

const branchLabel = computed(() => {
  switch (runIntent.value) {
    case 'PN_ONLY':
      return t('materials.original-part-identity-display-only-no-alternative-generation')
    case 'DESCRIPTION_SPEC':
      return t(
        'materials.description-specification-recognition-description-first-pn-fills-missing-fields'
      )
    case 'KEYWORD_SEARCH':
      return t('materials.keyword-search')
    default:
      return props.run?.blocked
        ? t('materials.input-yielded-no-candidate')
        : t('materials.free-text')
  }
})
const compactBranchLabel = computed(() =>
  runIntent.value === 'DESCRIPTION_SPEC'
    ? t('materials.description-specification-recognition')
    : branchLabel.value
)
const resolvedCategory = computed<PartCategory | null>(
  () =>
    props.category ??
    props.run?.request?.category ??
    props.rows[0]?.decision.fact.entry.category ??
    null
)
const resolvedCategoryLabel = computed(() =>
  resolvedCategory.value ? categoryText(resolvedCategory.value) : ''
)
const resolvedPassiveCategory = computed<RuleCategory | null>(() => {
  const value = resolvedCategory.value
  return value === 'resistor' || value === 'mlcc' || value === 'inductor' ? value : null
})

function extractParsedIdentity(
  run: BusinessRunView | null,
  rows: readonly BusinessCandidateRow[]
): ParsedIdentityView | null {
  if (!run) return null
  if (run.blocked || run.ruleEvidence.some((item) => item.status === 'ambiguous')) return null
  const match = (run.ruleEvidence[0] as { matches?: readonly unknown[] } | undefined)?.matches?.[0]
  const fromRule = match
    ? parsedIdentityFromMatch(match as Parameters<typeof parsedIdentityFromMatch>[0])
    : null
  if (fromRule) return fromRule
  return run.availableCount === 1 && rows.length === 1
    ? parsedIdentityFromDecision(rows[0].decision)
    : null
}

const pnIdentity = computed<ParsedIdentityView | null>(() =>
  isPnOnly.value ? extractParsedIdentity(props.run, props.rows) : null
)
// 空描述表示四字段全缺，不回退到厂家、系列或包装参数。
const pnSummary = computed(
  () =>
    pnIdentity.value?.resistorDescription?.text ??
    pnIdentity.value?.params.map((item) => item.value).join(' ') ??
    ''
)
const parseIdentity = computed<ParsedIdentityView | null>(() =>
  props.intent === 'parse' ? extractParsedIdentity(props.run, props.rows) : null
)

const submittedChanged = computed(
  () => input.value.trim() !== props.submitted && props.run !== null
)

const canAddChecked = computed(
  () => !props.busy && (props.hasChecked ?? props.rows.some((row) => row.checked))
)

/**
 * 仅在非显式料号解析、非 PN_ONLY、未阻断、无歧义、无只读资料命中且无输入/库/系统错误时，
 * 才允许呈现「反馈缺失规格」入口。
 */
const canReportMissingSpec = computed(
  () =>
    props.intent !== 'parse' &&
    props.run !== null &&
    !props.busy &&
    props.run.complete &&
    props.run.totalCount === 0 &&
    !isPnOnly.value &&
    !props.run.blocked &&
    !hasAmbiguity.value &&
    props.rows.length === 0 &&
    !props.run.opaqueCount &&
    !props.error &&
    !props.catalogDegraded
)

function submit(): void {
  if (!props.busy) emit('submit', input.value)
}

function submitFromShortcut(event: Event): void {
  if (acceptMaterialSubmitShortcut(event)) submit()
}

function runRecent(item: SmartRecentQuery): void {
  if (props.busy) return
  emit('update:draft', item.text)
  emit('submit', item.text)
}

function runQuickExample(example: string): void {
  if (props.busy) return
  emit('update:draft', example)
  emit('run-example', example)
}

async function copyCommittedSource(): Promise<void> {
  const outcome = await writeTextToClipboard(props.submitted)
  if (outcome.ok) {
    ElMessage.success(t('materials.copied-submitted-input'))
    return
  }
  ElMessage.error(t('materials.copy-failed-retry-or-copy-manually'))
}

function enterCategory(): void {
  const value = resolvedCategory.value
  const category: RuleCategory | null =
    value === 'resistor' || value === 'mlcc' || value === 'inductor' ? value : null
  if (!category || !props.submitted) return
  emit('enter-category', {
    category,
    kind: isPnOnly.value ? 'parse' : 'search',
    text: props.submitted
  })
}

function addChecked(): void {
  if (!canAddChecked.value) return
  emit('add-checked', props.rows)
}
</script>

<template>
  <div class="smart-selection-panel" :data-smart-intent="intent">
    <section class="smart-auto" :aria-label="t('materials.smart-selection-input-and-query')">
      <div class="smart-input" :class="{ 'is-empty': isHeroEmpty }">
        <el-input
          v-model="input"
          type="textarea"
          :autosize="isHeroEmpty ? { minRows: 3, maxRows: 6 } : { minRows: 1, maxRows: 4 }"
          resize="none"
          :aria-label="t('materials.smart-selection-input')"
          :placeholder="inputPlaceholder"
          @keydown.enter="submitFromShortcut"
        />

        <div class="smart-input-toolbar">
          <div class="smart-toolbar-controls">
            <div
              class="smart-pill-group"
              role="radiogroup"
              :aria-label="t('materials.query-intent')"
              data-testid="smart-intent-group"
            >
              <button
                v-for="option in INTENT_OPTIONS"
                :key="option.id"
                type="button"
                role="radio"
                class="smart-pill"
                :aria-checked="intent === option.id"
                :data-testid="`smart-intent-${option.id}`"
                @click="emit('update:intent', option.id)"
              >
                {{ option.label }}
              </button>
            </div>

            <div v-if="intent !== 'auto'" class="smart-scope-row">
              <template v-if="intent === 'fuzzy'">
                <div
                  key="fuzzy-scope"
                  class="smart-pill-group"
                  role="radiogroup"
                  :aria-label="t('materials.fuzzy-search-category')"
                  data-testid="smart-fuzzy-category-group"
                >
                  <button
                    v-for="option in PASSIVE_SCOPE_OPTIONS"
                    :key="`fuzzy-${option.id}`"
                    type="button"
                    role="radio"
                    class="smart-pill"
                    :aria-checked="fuzzyCategory === option.id"
                    :data-testid="`smart-fuzzy-cat-${option.id}`"
                    @click="emit('update:fuzzy-category', option.id)"
                  >
                    {{ option.label }}
                  </button>
                </div>
              </template>

              <template v-else-if="intent === 'parse'">
                <div
                  key="parse-scope"
                  class="smart-pill-group"
                  role="radiogroup"
                  :aria-label="t('materials.parsing-category-range')"
                  data-testid="smart-parse-category-group"
                >
                  <button
                    v-for="option in PARSE_SCOPE_OPTIONS"
                    :key="`parse-${option.id}`"
                    type="button"
                    role="radio"
                    class="smart-pill"
                    :aria-checked="parseCategory === option.id"
                    :data-testid="`smart-parse-cat-${option.id}`"
                    @click="emit('update:parse-category', option.id)"
                  >
                    {{ option.label }}
                  </button>
                </div>
              </template>
            </div>
          </div>
          <div class="smart-actions">
            <kbd v-if="input" class="smart-shortcut-hint" aria-hidden="true">Ctrl+Enter</kbd>
            <el-button type="primary" class="smart-submit" :loading="busy" @click="submit">
              {{ submitButtonLabel }}
            </el-button>
          </div>
        </div>
      </div>

      <div
        v-if="recentQueries.length"
        class="recent-queries"
        :class="{ 'is-empty': isHeroEmpty }"
        data-testid="smart-recent-queries"
        :aria-label="t('materials.recent-queries')"
      >
        <div class="recent-queries-main">
          <span class="recent-label">{{
            intent === 'parse' ? t('materials.recent-parses') : t('materials.recent-queries')
          }}</span>
          <div class="guide-chips recent-query-list">
            <button
              v-for="item in recentQueries"
              :key="item.label"
              type="button"
              class="guide-chip recent-query-chip"
              :title="item.label"
              :disabled="busy"
              @click="runRecent(item)"
            >
              {{ item.label }}
            </button>
          </div>
        </div>
        <button
          class="guide-chip recent-clear"
          type="button"
          data-testid="smart-clear-recent"
          :disabled="busy"
          @click="emit('clear-recent')"
          >{{ t('materials.clear-search-history') }}</button
        >
      </div>

      <p v-if="error" class="smart-error" data-testid="smart-error" role="alert">
        {{
          intent === 'auto'
            ? t('materials.recognition-failed')
            : intent === 'parse'
              ? t('materials.part-number-parsing-failed')
              : t('materials.query-failed')
        }}{{ error }}
      </p>

      <!-- 自动与模糊检索共用候选结果、分页及空态，只保留各自请求来源。 -->
      <div
        v-if="intent !== 'parse' && run"
        class="smart-outcome"
        :class="{ 'fuzzy-mode': intent === 'fuzzy' }"
        :data-testid="intent === 'auto' ? 'smart-outcome' : 'smart-fuzzy-outcome'"
      >
        <template v-if="intent === 'auto'">
          <div class="smart-request">
            <p class="smart-status" :data-branch="runIntent">
              <span>
                {{ compactBranchLabel
                }}<template v-if="resolvedCategoryLabel">：{{ resolvedCategoryLabel }}</template>
              </span>
              <el-button
                v-if="resolvedPassiveCategory && !isPnOnly"
                link
                type="primary"
                size="small"
                class="smart-enter-category"
                data-testid="enter-resolved-category"
                @click="enterCategory"
                >{{
                  t('materials.search-smart-selection-panel', {
                    resolvedCategoryLabel: String(resolvedCategoryLabel)
                  })
                }}</el-button
              >
            </p>
            <p
              class="smart-committed-source"
              :data-testid="submittedChanged ? 'smart-committed-source' : 'smart-request-source'"
              role="status"
            >
              <span v-if="submittedChanged">{{
                t('materials.results-correspond-to-submitted-input')
              }}</span>
              <span v-else>{{ t('materials.submitted-input') }}</span>
              <span class="smart-request-text">{{ submitted }}</span>
              <el-button
                size="small"
                text
                class="smart-request-copy"
                :aria-label="
                  t('materials.copy-submitted-input-smart-selection-panel', {
                    submitted: String(submitted)
                  })
                "
                :title="t('materials.copy-submitted-input')"
                @click="copyCommittedSource"
              >
                <el-icon aria-hidden="true"><CopyDocument /></el-icon>
              </el-button>
            </p>
            <p v-if="run.blocked" class="smart-error" role="alert">{{
              hasAmbiguity
                ? t(
                    'materials.ambiguous-parsing-original-part-number-kept-without-a-selectable-identity'
                  )
                : t(
                    'materials.specification-matching-stopped-review-diagnostics-or-change-the-input'
                  )
            }}</p>
          </div>
        </template>
        <template v-else>
          <div class="smart-results-header">
            <span
              >{{
                t('materials.keyword-search-smart-selection-panel', {
                  fuzzyCategoryLabel: String(fuzzyCategoryLabel)
                })
              }}{{ candidatePoolSummary(run) }}</span
            >
            <el-button type="primary" size="small" :disabled="!canAddChecked" @click="addChecked">
              {{ t('materials.add-to-selection-results') }}
            </el-button>
          </div>
          <p class="smart-committed-source" data-testid="fuzzy-source" role="status">
            <span>{{ t('materials.submitted-criteria-prefix') }}</span>
            <span class="smart-request-text">{{ submitted }}</span>
            <el-button
              size="small"
              text
              class="smart-request-copy"
              :aria-label="
                t('materials.copy-submitted-input-smart-selection-panel', {
                  submitted: String(submitted)
                })
              "
              :title="t('materials.copy-submitted-input')"
              @click="copyCommittedSource"
            >
              <el-icon aria-hidden="true"><CopyDocument /></el-icon>
            </el-button>
          </p>
          <p v-if="run.blocked && hasAmbiguity" class="smart-error" role="alert">
            {{
              t(
                'materials.ambiguous-parsing-original-part-number-kept-without-a-selectable-identity'
              )
            }}
          </p>
        </template>
        <ParsedParameters
          v-if="isPnOnly"
          :identity="pnIdentity"
          :summary="pnSummary"
          packing-text=""
          actions="none"
        />
        <SpecUnderstandingDetails
          v-else
          :evidence="evidence"
          :diagnostics="run.diagnostics"
          :blocked="run.blocked"
          mode="alerts"
          :testid-prefix="intent === 'auto' ? 'smart' : 'fixed'"
        />

        <template v-if="!isPnOnly && !run.blocked && rows.length">
          <div v-if="intent === 'auto'" class="smart-results-header">
            <span>{{ candidatePoolSummary(run) }}</span>
            <el-button type="primary" size="small" :disabled="!canAddChecked" @click="addChecked">
              {{ t('materials.add-to-selection-results') }}
            </el-button>
          </div>
          <CandidateResultGroups
            v-if="groups?.length"
            :groups="groups"
            :run-id="run.id"
            :complete="run.complete"
            :state="groupView"
            @page="(key, page) => emit('group-page', key, page)"
            @add="emit('add', $event)"
            @detail="emit('detail', $event)"
            @toggle="emit('toggle', $event)"
          />
          <CandidateResults
            v-else
            :rows="rows"
            @add="emit('add', $event)"
            @detail="emit('detail', $event)"
            @toggle="emit('toggle', $event)"
            @next-page="emit('next-page')"
            @previous-page="emit('previous-page')"
          />
          <CandidatePoolPaging
            v-if="run && (hasMore || hasPrevious)"
            :offset="pageOffset"
            :loaded-count="rows.length"
            :total-count="totalCount ?? null"
            :available-count="run.availableCount"
            :complete="run.complete"
            :has-more="hasMore"
            :has-previous="hasPrevious"
            :busy="busy"
            @next-page="emit('next-page')"
            @previous-page="emit('previous-page')"
          />
        </template>
        <el-empty
          v-else-if="!isPnOnly && !run.blocked && !run.opaqueCount"
          :description="
            intent === 'auto'
              ? t('materials.no-candidates-returned')
              : t('materials.no-matches-found')
          "
          :image-size="60"
        >
          <p
            v-if="shouldSuggestMlccPackage(run) && !busy && !error && !catalogDegraded"
            data-testid="mlcc-package-suggestion"
          >
            {{ t('materials.mlcc-package-suggestion') }}
          </p>
          <el-button
            v-if="canReportMissingSpec"
            size="small"
            :data-testid="
              intent === 'auto' ? 'smart-feedback-missing-spec' : 'fuzzy-feedback-missing-spec'
            "
            @click="emit('feedback-missing-spec')"
          >
            {{ t('materials.report-missing-specifications') }}
          </el-button>
        </el-empty>
      </div>

      <!-- 3. 显式料号解析结果 -->
      <div
        v-else-if="intent === 'parse' && run"
        class="smart-outcome parse-mode"
        :aria-label="t('materials.category-part-number-parsing')"
        data-testid="smart-parse-outcome"
      >
        <p class="smart-committed-source" data-testid="parse-source" role="status">
          {{
            t('materials.source-scope', {
              submitted: String(submitted),
              parseScopeLabel: String(parseScopeLabel)
            })
          }}
        </p>
        <ParsedParameters
          :identity="parseIdentity"
          :summary="parseIdentity?.resistorDescription?.text"
          actions="none"
        />
        <SpecUnderstandingDetails
          :evidence="evidence"
          :diagnostics="run.diagnostics"
          :blocked="run.blocked"
          testid-prefix="fixed"
          mode="diagnostics"
        />
        <div v-if="rows.length && !run.blocked" class="parse-candidates">
          <div class="section-title">{{ t('materials.matching-candidates') }}</div>
          <CandidateResults
            :rows="rows"
            :selectable="false"
            @add="emit('add', $event)"
            @detail="emit('detail', $event)"
          />
        </div>
        <el-empty
          v-else-if="run.blocked"
          :description="
            hasAmbiguity
              ? t(
                  'materials.ambiguous-parsing-original-part-number-kept-without-a-selectable-identity'
                )
              : t('materials.part-number-not-recognized-or-no-match-found')
          "
          :image-size="80"
        />
        <el-empty
          v-else-if="!run.opaqueCount"
          :description="t('materials.part-number-not-recognized-or-no-match-found')"
          :image-size="80"
        />
        <CandidatePoolPaging
          v-if="run && (hasMore || hasPrevious)"
          :offset="pageOffset"
          :loaded-count="rows.length"
          :total-count="totalCount ?? null"
          :available-count="run.availableCount"
          :complete="run.complete"
          :has-more="hasMore"
          :has-previous="hasPrevious"
          :busy="busy"
          @next-page="emit('next-page')"
          @previous-page="emit('previous-page')"
        />
      </div>

      <!-- 模糊检索 / 料号解析未查询空态引导 -->
      <div
        v-else-if="!run && !busy && activeExamples.length"
        class="empty-guide"
        data-testid="smart-empty-guide"
      >
        <div class="guide-group">
          <span class="guide-label">{{ t('materials.quick-examples') }}</span>
          <div class="guide-chips">
            <button
              v-for="example in activeExamples"
              :key="example"
              type="button"
              class="guide-chip"
              :disabled="busy"
              @click="runQuickExample(example)"
            >
              {{ example }}
            </button>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.smart-selection-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
}

.smart-auto {
  --smart-hero-width: min(720px, 94%);

  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  min-width: 0;
}

.smart-input {
  display: flex;
  width: 100%;
  padding: 8px 10px;
  background: var(--tool-wb-surface);
  border-radius: var(--tool-radius-card);
  box-shadow: 0 0 0 1px var(--tool-wb-border);
  box-sizing: border-box;
  transition:
    margin-top 220ms ease-out,
    width 220ms ease-out,
    padding 220ms ease-out;
  flex-direction: column;
  justify-self: center;
  gap: 8px;
}

.smart-input.is-empty {
  width: var(--smart-hero-width);
  padding: 14px 16px;
  margin-top: max(24px, calc(50vh - 212px));
  box-shadow:
    0 0 0 1px var(--tool-wb-border),
    var(--tool-wb-shadow-overlay);
}

.smart-input:focus-within {
  outline: 2px solid var(--tool-wb-accent);
}

.smart-input :deep(.el-textarea .el-textarea__inner:focus-visible) {
  outline: none;
}

.smart-input :deep(.el-textarea .el-textarea__inner) {
  padding: 5px 2px;
  font-size: 15px;
  line-height: 22px;
  color: var(--tool-wb-text-primary);
  background: transparent;
  border: 0;
  box-shadow: none;
}

.smart-input :deep(.el-textarea__inner::placeholder) {
  color: var(--tool-wb-text-muted);
}

.smart-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-left: auto;
}

.smart-input-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 12px;
  padding-top: 10px;
  border-top: 1px solid var(--tool-wb-border);
}

.smart-toolbar-controls {
  display: grid;
  align-items: center;
  gap: 6px 8px;
  min-height: 32px;
  min-width: 0;
}

.smart-scope-row {
  min-width: 0;
}

.smart-pill-group {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.smart-pill {
  padding: 3px 9px;
  font-size: 12px;
  line-height: 18px;
  color: var(--tool-wb-text-secondary, var(--el-text-color-secondary));
  cursor: pointer;
  background-color: transparent;
  border: 1px solid transparent;
  border-radius: var(--tool-radius-control);
  appearance: none;
}

.smart-pill:hover:not([aria-checked='true']) {
  color: var(--tool-wb-text-primary, var(--el-text-color-primary));
  background-color: var(--tool-wb-hover, var(--el-fill-color-light));
}

.smart-pill:focus-visible {
  color: var(--tool-wb-text-primary, var(--el-text-color-primary));
  outline: 2px solid var(--tool-wb-accent, var(--el-color-primary));
  outline-offset: 1px;
}

.smart-pill[aria-checked='true'] {
  font-weight: 600;
  color: var(--tool-wb-accent, var(--el-color-primary));
  background-color: var(--tool-wb-selected, var(--el-color-primary-light-9));
  border-color: var(--tool-wb-accent, var(--el-color-primary));
}

.smart-shortcut-hint {
  font-family: var(--tool-font-mono);
  padding: 2px 6px;
  font-size: 12px;
  border: 1px solid var(--tool-wb-border);
  border-radius: var(--tool-radius-sm);
  color: var(--tool-wb-text-muted, var(--el-text-color-placeholder));
}

@media (prefers-reduced-motion: reduce) {
  .smart-input,
  .recent-queries {
    transition: none;
  }
}

.smart-error {
  margin: 0;
  color: var(--el-color-danger);
}

.smart-outcome {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  min-width: 0;
}

.smart-request {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 8px;
  min-width: 0;
}

.smart-request-copy {
  min-width: 24px;
  min-height: 24px;
  padding: 2px;
}

.smart-request-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.smart-status {
  display: inline-flex;
  margin: 0;
  font-weight: 600;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 14px;
}

.smart-enter-category {
  margin-left: 0;
}

.smart-committed-source {
  margin: 0;
  font-size: 12.5px;
  color: var(--el-text-color-secondary);
  word-break: break-all;
}

.smart-results-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}

.parse-candidates {
  margin-top: 8px;
}

.section-title {
  margin-bottom: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.recent-queries {
  display: flex;
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  flex-wrap: nowrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 6px 12px;
  transition: width 220ms ease-out;
}

.recent-queries.is-empty {
  width: var(--smart-hero-width);
  justify-self: center;
}

.recent-queries-main {
  display: flex;
  flex: 1 1 auto;
  align-items: flex-start;
  gap: 6px 10px;
  min-width: 0;
}

.recent-label {
  flex: 0 0 auto;
  padding: 5px 0;
  font-size: 12px;
  font-weight: 600;
  line-height: 18px;
  color: var(--tool-wb-text-primary, var(--el-text-color-primary));
  white-space: nowrap;
}

.recent-query-list {
  flex: 1 1 auto;
  min-width: 0;
}

.recent-clear {
  flex: 0 0 auto;
  margin-left: auto;
  white-space: nowrap;
}

.guide-chip.recent-clear {
  color: var(--tool-wb-text-secondary);
  border-color: transparent;
}

.empty-guide {
  display: flex;
  padding: 12px 14px;
  background: var(--tool-wb-navigation, var(--el-fill-color-lighter));
  border: 1px dashed var(--tool-wb-border, var(--el-border-color));
  border-radius: var(--tool-radius-sm, 4px);
  flex-direction: column;
  gap: 10px;
}

.guide-group {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.guide-label {
  min-width: 56px;
  font-size: 12px;
  font-weight: 600;
  color: var(--el-text-color-secondary);
}

.guide-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.guide-chip {
  padding: 4px 10px;
  font-size: 12.5px;
  color: var(--tool-wb-text-primary, var(--el-text-color-primary));
  cursor: pointer;
  background: var(--tool-wb-surface, var(--el-bg-color));
  border: 1px solid var(--tool-wb-control-border, var(--el-border-color));
  border-radius: var(--tool-radius-sm, 4px);
}

.guide-chip:hover:not(:disabled),
.guide-chip:focus-visible:not(:disabled) {
  color: var(--tool-wb-accent, var(--el-color-primary));
  background: var(--tool-wb-hover, var(--el-fill-color-light));
  border-color: var(--tool-wb-accent, var(--el-color-primary));
}

.guide-chip:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.recent-query-chip {
  max-width: 100%;
  min-width: 0;
  line-height: 1.35;
  text-align: left;
  white-space: normal;
  overflow-wrap: anywhere;
}

.recent-query-chip:hover:not(:disabled),
.recent-query-chip:focus-visible:not(:disabled) {
  color: var(--tool-wb-text-primary, var(--el-text-color-primary));
}

.recent-query-chip:focus-visible {
  outline: 2px solid var(--tool-wb-accent, var(--el-color-primary));
  outline-offset: 2px;
}
</style>
