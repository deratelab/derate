import { nextTick, onActivated, watch } from 'vue'
import { getCatalogApplication, hasNativeCatalog } from '@/data/catalog/application'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { Router } from 'vue-router'
import type { SpecFormState } from './panels/spec-form-state'
import type { RuleCategory as PartCategory } from '@/data/part-number/types'
import { PART_CATEGORY_LABELS } from '@/data/part-number/category-labels'
import type { MaterialWorkspaceTarget } from './materialWorkspaceNavigation'
import {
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
  forms, specCategory, replaceCategoryForm, navigate, submitCategoryForm, router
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
        ElMessage.error({
          message: 'Catalog 1.0 尚未就绪，未提交本次计算器匹配。',
          customClass: 'wb-message'
        })
        return
      }
    }
    const handoff = consumePendingForwardHandoff()
    if (!handoff) return
    const category = handoff.category
    if (hasDifferentNonEmptyFormDraft(category, handoff.formFields)) {
      try {
        await ElMessageBox.confirm(
          `目标「${PART_CATEGORY_LABELS[category]}」规格表单已有未提交条件，是否替换为来自「${handoff.calculatorName} · ${handoff.slotLabel}」的计算参数并自动匹配？`,
          '替换规格表单确认',
          {
            confirmButtonText: '替换并匹配',
            cancelButtonText: '保留原草稿',
            type: 'warning',
            customClass: 'wb-overlay'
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
      ElMessage.error({
        message: reason instanceof Error ? reason.message : String(reason),
        customClass: 'wb-message'
      })
    }
  }

  onActivated(() => {
    void consumeCalculatorHandoffIfPending()
  })

  watch(activeLinkageSession, (session) => {
    if (session && !session.consumed) void consumeCalculatorHandoffIfPending()
  })

  return {
    activeLinkageSession, consumeCalculatorHandoffIfPending,
    handleReturnToCalculator, handleDismissLinkage, handleBringBackCandidate
  }
}
