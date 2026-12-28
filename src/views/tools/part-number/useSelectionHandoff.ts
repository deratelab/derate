import { categoryText } from './materialPresentation'
import { t } from '@/composables/useLocale'
import {
  catalogErrorCode,
  formatCatalogUserError,
  isCatalogErrorMessage
} from '@/features/catalog-records/read'
import { nextTick, onActivated, watch } from 'vue'
import { getCatalogApplication, hasNativeCatalog } from '@/features/catalog'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { Router } from 'vue-router'
import type { SpecFormState } from './panels/spec-form-state'
import { type RuleCategory as PartCategory } from '@/domain/part-number'
import type { MaterialWorkspaceTarget } from './materialWorkspaceNavigation'
import {
  CalculatorLinkageError,
  clearCalculatorLinkage,
  commitCandidateBackToCalculator,
  consumePendingForwardHandoff,
  returnToCalculatorWithoutApply,
  useCalculatorLinkageState
} from '@/features/materials/calculator-linkage'
import type { BusinessCandidateRow } from './panels/businessCandidateDisplay'
import type { materialSessionView } from './sessionView'

type SelectionView = ReturnType<typeof materialSessionView>

export function useSelectionHandoff({
  forms,
  specCategory,
  replaceCategoryForm,
  navigate,
  submitCategoryForm,
  router
}: Pick<SelectionView, 'forms' | 'specCategory'> & {
  replaceCategoryForm: (category: PartCategory, fields: Partial<SpecFormState>) => void
  navigate: (target: MaterialWorkspaceTarget) => Promise<void>
  submitCategoryForm: (category: PartCategory, options: { skipRecent: boolean }) => Promise<void>
  router: Router
}) {
  const { activeSession: activeLinkageSession } = useCalculatorLinkageState()

  function hasDifferentNonEmptyFormDraft(
    category: PartCategory,
    incoming: Partial<SpecFormState>
  ): boolean {
    const current = forms[category]
    const keys = Object.keys(current) as (keyof typeof current)[]
    const hasAny = keys.some((k) => current[k].trim().length > 0)
    if (!hasAny) return false
    return keys.some((k) => current[k].trim() !== (incoming[k] ?? '').trim())
  }

  async function consumeCalculatorHandoffIfPending(): Promise<void> {
    if (hasNativeCatalog() && activeLinkageSession.value && !activeLinkageSession.value.consumed) {
      const catalog = getCatalogApplication()
      try {
        await catalog.loadFacts()
        catalog.localProjectionForRun()
      } catch {
        ElMessage.error(t('materials.catalog-not-ready-handoff'))
        return
      }
    }
    const handoff = consumePendingForwardHandoff()
    if (!handoff) return
    const category = handoff.category
    if (hasDifferentNonEmptyFormDraft(category, handoff.formFields)) {
      try {
        await ElMessageBox.confirm(
          t('materials.replace-calculation-draft', {
            category: categoryText(category),
            calculator: handoff.calculatorName,
            slot: handoff.slotLabel
          }),
          t('materials.confirm-form-replacement'),
          {
            confirmButtonText: t('materials.replace-and-match'),
            cancelButtonText: t('materials.keep-existing-draft'),
            type: 'warning'
          }
        )
      } catch {
        return
      }
    }
    replaceCategoryForm(category, handoff.formFields)
    specCategory.value = category
    await navigate({ view: category, action: 'match' })
    await nextTick()
    await submitCategoryForm(category, { skipRecent: true })
  }

  async function handleReturnToCalculator(): Promise<void> {
    await returnToCalculatorWithoutApply((to) => router.push(to))
  }

  function handleDismissLinkage(): void {
    clearCalculatorLinkage(false)
  }

  async function handleBringBackCandidate(row: BusinessCandidateRow): Promise<void> {
    try {
      await commitCandidateBackToCalculator(row.decision, (to) => router.push(to))
    } catch (reason) {
      if (reason instanceof CalculatorLinkageError) {
        ElMessage.error(
          reason.code === 'unsupported-passive-candidate'
            ? t('materials.linkage-unsupported-passive')
            : t('materials.linkage-slot-category-mismatch')
        )
      } else {
        const code = catalogErrorCode(reason)
        ElMessage.error(
          code === 'catalog-local-refresh-required'
            ? t('materials.linkage-refresh-catalog')
            : isCatalogErrorMessage(code)
              ? formatCatalogUserError(reason)
              : t('materials.linkage-return-failed')
        )
      }
    }
  }

  onActivated(() => {
    void consumeCalculatorHandoffIfPending()
  })

  watch(activeLinkageSession, (session) => {
    if (session && !session.consumed) void consumeCalculatorHandoffIfPending()
  })

  return {
    activeLinkageSession,
    consumeCalculatorHandoffIfPending,
    handleReturnToCalculator,
    handleDismissLinkage,
    handleBringBackCandidate
  }
}
