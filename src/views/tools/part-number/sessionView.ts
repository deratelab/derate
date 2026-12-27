import { readRecentInputs } from './recentInputs'
/** Display-only data follows the real memory session; components and DOM resources are never cached. */
import { reactive, ref, shallowRef } from 'vue'
import type { WorkbenchSession } from '@/features/materials/workbench-session'
import type { PartCategory } from '@/domain/part-number/types'
import type { SpecFormState } from './panels/spec-form-state'
import type { BusinessCandidateRow } from './panels/businessCandidateDisplay'
import type { CategoryRunKind, UiRun } from './panels/ui-run'
import type { MaterialMainMode, PassiveWorkspaceCategory } from './materialWorkspaceNavigation'

export type SmartQueryIntent = 'auto' | 'fuzzy' | 'parse'
export type SmartParseScope = 'auto' | PassiveWorkspaceCategory

export interface SmartModeState {
  intent: SmartQueryIntent
  fuzzyCategory: PassiveWorkspaceCategory
  parseCategory: SmartParseScope
}

export interface SmartRecentQuery {
  label: string
  text: string
}

export interface CategoryRecentQuery {
  mode: CategoryRunKind
  label: string
  text?: string
  fields?: Partial<SpecFormState>
}

export interface CategoryInputDraft {
  fuzzyInput: string
  parseInput: string
  recentQueries: CategoryRecentQuery[]
}
export interface BomInputDraft {
  typeMode: 'auto' | PartCategory
  text: string
  inputCollapsed: boolean
  selected: string[]
}
const categoryDraft = (): CategoryInputDraft => ({
  fuzzyInput: '',
  parseInput: '',
  recentQueries: []
})
export const emptySpecForm = (): SpecFormState => ({
  resistance: '',
  power: '',
  inductance: '',
  dcr: '',
  current: '',
  capacitance: '',
  voltage: '',
  dielectric: '',
  pkg: '',
  tolerance: '',
  series: ''
})

const emptyCategoryErrorMap = (): Record<CategoryRunKind, string> => ({
  match: '',
  fuzzy: '',
  parse: ''
})
function createSessionView(session: WorkbenchSession) {
  const recent = readRecentInputs()
  const queries = (list: string[] | undefined) =>
    (list ?? []).map((text) => ({ text, label: text }))
  const document = shallowRef(session.current)
  const workspaceLoaded = ref(false)
  const error = ref('')
  const notice = ref('')
  const status = ref('当前会话')
  const activeActions = ref(0)

  const visitedPages = ref<Record<MaterialMainMode, boolean>>({
    smart: true,
    spec: false,
    bom: false
  })
  const specCategory = ref<PassiveWorkspaceCategory>('resistor')
  const smartMode = reactive<SmartModeState>({
    intent: 'auto',
    fuzzyCategory: 'resistor',
    parseCategory: 'auto'
  })
  const forms = reactive<
    Record<Exclude<PartCategory, 'mcu' | 'dcdc' | 'ldo' | 'charger'>, SpecFormState>
  >({
    resistor: emptySpecForm(),
    mlcc: emptySpecForm(),
    inductor: emptySpecForm()
  })
  const categoryRuns = reactive<
    Record<
      Exclude<PartCategory, 'mcu' | 'dcdc' | 'ldo' | 'charger'>,
      Partial<Record<CategoryRunKind, UiRun | null>>
    >
  >({
    resistor: {},
    mlcc: {},
    inductor: {}
  })
  const categorySubmitted = reactive<
    Record<
      Exclude<PartCategory, 'mcu' | 'dcdc' | 'ldo' | 'charger'>,
      Partial<Record<CategoryRunKind, string>>
    >
  >({
    resistor: {},
    mlcc: {},
    inductor: {}
  })
  const categoryErrors = reactive<
    Record<PassiveWorkspaceCategory, Record<CategoryRunKind, string>>
  >({
    resistor: emptyCategoryErrorMap(),
    mlcc: emptyCategoryErrorMap(),
    inductor: emptyCategoryErrorMap()
  })

  const smartRun = shallowRef<UiRun | null>(null)
  const smartSubmitted = ref('')
  const smartError = ref('')
  const smartRecentQueries = ref<SmartRecentQuery[]>(queries(recent.auto))

  const smartParseRun = shallowRef<UiRun | null>(null)
  const smartParseDraft = ref('')
  const smartParseSubmitted = ref('')
  const smartParseError = ref('')
  const smartParseRecentQueries = ref<SmartRecentQuery[]>(queries(recent['parse/auto']))

  const bomCandidateOptions = shallowRef<Record<string, BusinessCandidateRow[]>>({})
  const bomCandidateRun = shallowRef<UiRun | null>(null)
  const bomCandidateRowId = ref('')
  const bomError = ref('')
  const bomNotice = ref('')

  const smartDraft = ref('')
  const categoryDrafts = reactive({
    resistor: categoryDraft(),
    mlcc: categoryDraft(),
    inductor: categoryDraft()
  })
  for (const category of ['resistor', 'mlcc', 'inductor'] as const) {
    categoryDrafts[category].recentQueries = (['fuzzy', 'parse'] as const).flatMap((mode) =>
      queries(recent[`${mode}/${category}`]).map((entry) => ({ ...entry, mode }))
    )
  }
  const bomDraft = reactive<BomInputDraft>({
    typeMode: 'auto',
    text: '',
    inputCollapsed: false,
    selected: []
  })
  return {
    generation: session.generationToken,
    feedbackRevision: 0,
    document,
    workspaceLoaded,
    error,
    notice,
    status,
    activeActions,
    visitedPages,
    specCategory,
    smartMode,
    forms,
    categoryRuns,
    categorySubmitted,
    categoryErrors,
    smartRun,
    smartSubmitted,
    smartError,
    smartDraft,
    smartRecentQueries,
    smartParseRun,
    smartParseDraft,
    smartParseSubmitted,
    smartParseError,
    smartParseRecentQueries,
    categoryDrafts,
    bomDraft,
    bomCandidateOptions,
    bomCandidateRun,
    bomCandidateRowId,
    bomError,
    bomNotice
  }
}
const views = new WeakMap<WorkbenchSession, ReturnType<typeof createSessionView>>()
export function materialSessionView(session: WorkbenchSession) {
  let view = views.get(session)
  if (!view) {
    view = createSessionView(session)
    views.set(session, view)
  }
  syncMaterialSessionView(view, session)
  return view
}

/** Discard only projections whose underlying row/run was cleared or replaced. */
export function syncMaterialSessionView(
  view: ReturnType<typeof createSessionView>,
  session: WorkbenchSession
): void {
  const snapshot = session.current
  view.document.value = snapshot
  const runs = new Map(snapshot.rows.map((row) => [row.id, row.lastRun?.id]))
  const current = (run: UiRun | null | undefined) => run && runs.get(run.rowId) === run.view.id
  if (!current(view.smartRun.value)) view.smartRun.value = null
  if (!current(view.smartParseRun.value)) view.smartParseRun.value = null
  if (!current(view.bomCandidateRun.value)) {
    view.bomCandidateRun.value = null
    view.bomCandidateRowId.value = ''
  }
  for (const category of ['resistor', 'mlcc', 'inductor'] as const) {
    for (const kind of ['match', 'fuzzy', 'parse'] as const)
      if (!current(view.categoryRuns[category][kind])) view.categoryRuns[category][kind] = null
  }
  // Keep the paged table stable while draft publication updates individual rows.
  const options = view.bomCandidateOptions.value
  if (Object.keys(options).some((id) => !runs.has(id)))
    view.bomCandidateOptions.value = Object.fromEntries(
      Object.entries(options).filter(([id]) => runs.has(id))
    )
  const selected = view.bomDraft.selected
  if (selected.some((id) => !runs.has(id)))
    view.bomDraft.selected = selected.filter((id) => runs.has(id))
  if (view.generation !== session.generationToken) {
    view.generation = session.generationToken
    view.feedbackRevision++
    view.error.value = ''
    view.notice.value = ''
    view.bomError.value = ''
    view.bomNotice.value = ''
    view.smartDraft.value = ''
    view.smartSubmitted.value = ''
    view.smartError.value = ''
    view.smartParseDraft.value = ''
    view.smartParseSubmitted.value = ''
    view.smartParseError.value = ''
    view.bomDraft.text = ''
    view.bomDraft.selected = []
    for (const category of ['resistor', 'mlcc', 'inductor'] as const) {
      view.categoryDrafts[category].fuzzyInput = ''
      view.categoryDrafts[category].parseInput = ''
      view.categoryDrafts[category].recentQueries = view.categoryDrafts[
        category
      ].recentQueries.filter((item) => item.mode !== 'match')
      view.categorySubmitted[category] = {}
      view.categoryErrors[category].match = ''
      view.categoryErrors[category].fuzzy = ''
      view.categoryErrors[category].parse = ''
    }
  }
}
