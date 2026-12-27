import { tr, t } from '@/composables/useLocale'
import { materialViewLabel } from './materialViewLabel'
import type { RuleCategory as PartCategory } from '@/domain/part-number/types'
import { PART_CATEGORY_LABELS } from '@/domain/part-number/category-labels'
import { type SelectionActions } from './selectionActions'
import type { Ref } from 'vue'
import type { BusinessInput } from '@/features/materials/engine'
import type { MaterialWorkspaceTarget } from './materialWorkspaceNavigation'
import { useSelectionDrafts } from './useSelectionDrafts'

export function useSelectionQueries(
  { sessionView, application, busy, act, loadRun, currentRun }: SelectionActions,
  navigate: (target: MaterialWorkspaceTarget) => Promise<void>,
  srStatus: Ref<string>
) {
  const { forms, smartMode, categoryDrafts, categoryErrors, categorySubmitted, categoryRuns } =
    sessionView
  const drafts = useSelectionDrafts(sessionView, submitCategoryForm, navigate)
  const { recordCategoryRecent, recordSmartRecent, formSummary } = drafts

  function formInput(category: PartCategory): BusinessInput {
    const form = forms[category]
    const common = { package: form.pkg, tolerance: form.tolerance, raw: '' }
    if (category === 'resistor')
      return {
        kind: 'form',
        input: {
          category,
          fields: {
            ...common,
            resistance: form.resistance,
            power: form.power,
            voltage: form.voltage,
            series: form.series as '' | 'GR' | 'AG'
          }
        }
      }
    if (category === 'mlcc')
      return {
        kind: 'form',
        input: {
          category,
          fields: {
            ...common,
            capacitance: form.capacitance,
            voltage: form.voltage,
            dielectric: form.dielectric
          }
        }
      }
    return {
      kind: 'form',
      input: {
        category,
        fields: {
          ...common,
          inductance: form.inductance,
          dcr: form.dcr,
          current: form.current
        }
      }
    }
  }

  async function submitCategoryForm(
    category: PartCategory,
    options?: { skipRecent?: boolean }
  ): Promise<void> {
    categoryErrors[category].match = ''
    await act(
      async (isCurrent) => {
        const summary = formSummary(category)
        const snapshotFields = { ...forms[category] }
        const result = await application.submit(formInput(category))
        categorySubmitted[category].match = summary
        const run = currentRun(await loadRun(result.rowId))
        categoryRuns[category].match = run
        if (summary && !options?.skipRecent) {
          recordCategoryRecent(category, { mode: 'match', label: summary, fields: snapshotFields })
        }
        if (!isCurrent()) return
        srStatus.value = tr(
          `已提交 ${PART_CATEGORY_LABELS[category]}规格请求`,
          `Submitted ${materialViewLabel(PART_CATEGORY_LABELS[category])} specification request`
        )
      },
      (reason) => {
        categoryErrors[category].match = reason
      }
    )
  }

  async function submitCategoryText(
    category: PartCategory,
    mode: 'parse' | 'fuzzy',
    text: string,
    options?: { skipRecent?: boolean }
  ): Promise<void> {
    const parse = mode === 'parse'
    if (!text.trim()) {
      categoryErrors[category][mode] = parse ? '请输入完整料号' : '请输入查询文本'
      return
    }
    categoryErrors[category][mode] = ''
    await act(
      async () => {
        categoryDrafts[category][parse ? 'parseInput' : 'fuzzyInput'] = text
        const result = await application.submit(
          parse ? { kind: 'parse', partNumber: text, category } : { kind: 'text', text, category }
        )
        categorySubmitted[category][mode] = text
        const run = currentRun(await loadRun(result.rowId))
        categoryRuns[category][mode] = run
        if (!options?.skipRecent) recordCategoryRecent(category, { mode, label: text, text })
      },
      (reason) => {
        categoryErrors[category][mode] = reason
      }
    )
  }

  async function submitActiveSmart(
    text: string,
    options?: { skipRecent?: boolean }
  ): Promise<void> {
    if (busy.value) return
    // 提交前锁定模式与写回目标，查询期间切换标签不能改变结果归属。
    const { intent, fuzzyCategory, parseCategory } = smartMode
    if (intent === 'fuzzy') return submitCategoryText(fuzzyCategory, 'fuzzy', text, options)
    if (intent === 'parse' && parseCategory !== 'auto') {
      return submitCategoryText(parseCategory, 'parse', text, options)
    }
    const parse = intent === 'parse'
    const error = parse ? sessionView.smartParseError : sessionView.smartError
    const draft = parse ? sessionView.smartParseDraft : sessionView.smartDraft
    const submitted = parse ? sessionView.smartParseSubmitted : sessionView.smartSubmitted
    const target = parse ? sessionView.smartParseRun : sessionView.smartRun
    const recent = parse ? sessionView.smartParseRecentQueries : sessionView.smartRecentQueries
    if (!text.trim()) {
      error.value = parse
        ? t('materials.enter-a-full-part-number')
        : t('materials.enter-a-full-part-number-specification-or-description')
      return
    }
    error.value = ''
    await act(
      async () => {
        draft.value = text
        const result = await application.submit(
          parse ? { kind: 'parse', partNumber: text } : { kind: 'smart', text }
        )
        submitted.value = text
        const run = currentRun(await loadRun(result.rowId))
        target.value = run
        if (!options?.skipRecent) recordSmartRecent(recent, text)
      },
      (reason) => {
        error.value = reason
      }
    )
  }

  return { ...drafts, submitCategoryForm, submitActiveSmart }
}
