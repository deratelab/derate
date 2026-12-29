import { materialErrorMessage, materialRawError } from './materialFeedback'
import { categoryText } from './materialPresentation'
import { t } from '@/composables/useLocale'
import { clearStoredRecentInputs, recordRecentInput } from './recentInputs'
import { computed } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { SpecFormState } from './panels/spec-form-state'
import { type RuleCategory as PartCategory } from '@/domain/part-number'
import type { MaterialWorkspaceTarget } from './materialWorkspaceNavigation'
import {
  emptySpecForm,
  type CategoryRecentQuery,
  type SmartRecentQuery,
  type materialSessionView
} from './sessionView'

export function useSelectionDrafts(
  view: ReturnType<typeof materialSessionView>,
  submitCategoryForm: (category: PartCategory, options?: { skipRecent?: boolean }) => Promise<void>,
  navigate: (target: MaterialWorkspaceTarget) => Promise<void>
) {
  const recentLimit = 5
  const {
    forms,
    smartMode,
    categoryDrafts,
    smartDraft,
    smartParseDraft,
    smartRecentQueries,
    smartParseRecentQueries
  } = view

  const activeSmartDraft = computed({
    get(): string {
      if (smartMode.intent === 'auto') return smartDraft.value
      if (smartMode.intent === 'fuzzy') return categoryDrafts[smartMode.fuzzyCategory].fuzzyInput
      return smartMode.parseCategory === 'auto'
        ? smartParseDraft.value
        : categoryDrafts[smartMode.parseCategory].parseInput
    },
    set(value: string) {
      if (smartMode.intent === 'auto') {
        smartDraft.value = value
      } else if (smartMode.intent === 'fuzzy') {
        categoryDrafts[smartMode.fuzzyCategory].fuzzyInput = value
      } else if (smartMode.parseCategory === 'auto') {
        smartParseDraft.value = value
      } else {
        categoryDrafts[smartMode.parseCategory].parseInput = value
      }
    }
  })

  const activeSmartRecentQueries = computed<readonly SmartRecentQuery[]>(() => {
    if (smartMode.intent === 'auto') return smartRecentQueries.value
    const mode = smartMode.intent
    const category = mode === 'fuzzy' ? smartMode.fuzzyCategory : smartMode.parseCategory
    if (category === 'auto') return smartParseRecentQueries.value
    return categoryDrafts[category].recentQueries.flatMap((item) =>
      item.mode === mode && item.text ? [{ label: item.label, text: item.text }] : []
    )
  })

  function recordSmartRecent(target: { value: SmartRecentQuery[] }, text: string): void {
    const label = text.trim()
    if (!label) return
    const filtered = target.value.filter((item) => item.label !== label)
    target.value = [{ label, text }, ...filtered].slice(0, recentLimit)
    recordRecentInput(target === smartRecentQueries ? 'auto' : 'parse/auto', text)
  }

  function recordCategoryRecent(category: PartCategory, entry: CategoryRecentQuery): void {
    const label = entry.label.trim()
    if (!label) return
    const list = categoryDrafts[category].recentQueries
    const sameMode = list
      .filter((item) => item.mode === entry.mode && item.label !== label)
      .slice(0, recentLimit - 1)
    const otherModes = list.filter((item) => item.mode !== entry.mode)
    categoryDrafts[category].recentQueries = [{ ...entry, label }, ...sameMode, ...otherModes]
    if ((entry.mode === 'fuzzy' || entry.mode === 'parse') && entry.text)
      recordRecentInput(`${entry.mode}/${category}`, entry.text)
  }

  function resetCategoryForm(category: PartCategory): void {
    Object.assign(forms[category], emptySpecForm())
  }

  function replaceCategoryForm(category: PartCategory, fields: Partial<SpecFormState>): void {
    resetCategoryForm(category)
    Object.assign(forms[category], fields)
  }

  function applyCategorySpecExample(category: PartCategory, fields: Partial<SpecFormState>): void {
    replaceCategoryForm(category, fields)
    void submitCategoryForm(category, { skipRecent: true })
  }

  function runCategorySpecRecent(category: PartCategory, fields: Partial<SpecFormState>): void {
    replaceCategoryForm(category, fields)
    void submitCategoryForm(category)
  }

  function formSummary(category: PartCategory): string {
    const form = forms[category]
    if (category === 'resistor')
      return [form.resistance, form.pkg, form.tolerance, form.power, form.voltage, form.series]
        .filter(Boolean)
        .join(' ')
    if (category === 'mlcc')
      return [form.capacitance, form.pkg, form.tolerance, form.voltage, form.dielectric]
        .filter(Boolean)
        .join(' ')
    return [form.inductance, form.pkg, form.tolerance, form.dcr, form.current]
      .filter(Boolean)
      .join(' ')
  }

  async function enterCategory(transfer: {
    category: PartCategory
    kind: 'search' | 'parse'
    text: string
  }): Promise<void> {
    const existing =
      transfer.kind === 'parse'
        ? categoryDrafts[transfer.category].parseInput
        : categoryDrafts[transfer.category].fuzzyInput
    if (existing && existing !== transfer.text) {
      const categoryName = categoryText(transfer.category)
      try {
        await ElMessageBox.confirm(
          t('materials.replace-existing-draft', {
            mode: transfer.kind === 'parse' ? t('materials.parse') : t('materials.search')
          }),
          t('materials.enter-category', { category: categoryName }),
          {
            confirmButtonText: t('materials.replace-and-enter'),
            cancelButtonText: t('materials.cancel'),
            type: 'warning'
          }
        )
      } catch (reason) {
        if (reason === 'cancel' || reason === 'close') return
        ElMessage.error(
          t('materials.confirm-input-replacement-failed', {
            reason: materialErrorMessage(materialRawError(reason))
          })
        )
        return
      }
    }
    if (transfer.kind === 'parse') {
      categoryDrafts[transfer.category].parseInput = transfer.text
      smartMode.intent = 'parse'
      smartMode.parseCategory = transfer.category
    } else {
      categoryDrafts[transfer.category].fuzzyInput = transfer.text
      smartMode.intent = 'fuzzy'
      smartMode.fuzzyCategory = transfer.category
    }
    await navigate({ view: 'smart', action: 'auto' })
  }

  function clearSmartRecent(): void {
    smartRecentQueries.value = []
    smartParseRecentQueries.value = []
    for (const draft of Object.values(categoryDrafts))
      draft.recentQueries = draft.recentQueries.filter((item) => item.mode === 'match')
    clearStoredRecentInputs()
  }

  return {
    activeSmartDraft,
    activeSmartRecentQueries,
    clearSmartRecent,
    recordSmartRecent,
    recordCategoryRecent,
    resetCategoryForm,
    replaceCategoryForm,
    applyCategorySpecExample,
    runCategorySpecRecent,
    formSummary,
    enterCategory
  }
}
