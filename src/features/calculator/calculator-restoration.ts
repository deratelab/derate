import {
  consumeCalculatorSnapshot,
  consumeSelectionReturn,
  type CalculatorContextSnapshot,
  type CalculatorId,
  type LinkageSourceContext,
  type SelectionReturnPayload
} from '@/features/materials/calculator-linkage'
import type { PlainLocaleMessageKey } from '@/composables/useLocale'
import { getCalculatorSessionDraft, type CalculatorDraftKey } from './calculator-session-draft'
import type { PanelDraft } from './useCalcInputPanel'
import type { CalculatorInputController } from './useCalculatorInputController'

interface Restoration<T> {
  calculatorId: CalculatorId
  draftKey: CalculatorDraftKey
  context?: LinkageSourceContext
  allowSessionDraft?: boolean
  restoreSnapshot: (snapshot: CalculatorContextSnapshot) => void
  restoreDraft: (draft: T) => void
  applyReturn: (returned: SelectionReturnPayload) => void
}

/** The matching linkage snapshot owns restoration; the return is consumed only after its base. */
export function restoreCalculatorContext<T>(options: Restoration<T>): void {
  const snapshot = consumeCalculatorSnapshot(options.calculatorId, options.context)
  if (snapshot) options.restoreSnapshot(snapshot)
  else if (options.allowSessionDraft !== false) {
    const draft = getCalculatorSessionDraft<T>(options.draftKey)
    if (draft) options.restoreDraft(draft)
  }
  const returned = consumeSelectionReturn(options.calculatorId, options.context)
  if (returned) options.applyReturn(returned)
}

export interface PanelSnapshotUi<K extends string> {
  readonly panelDraft?: PanelDraft
  readonly decoupledNotes?: Partial<Record<K, PlainLocaleMessageKey>>
}

/** Preserve the spelling of every untouched field, including currently hidden numeric drafts. */
export function syncRestoredPanel(
  panel: Pick<CalculatorInputController, 'restoreRawDraft' | 'applyExternalDraft'> | null,
  values: PanelDraft['values'],
  unitScales: PanelDraft['unitScales'],
  raw: PanelDraft | undefined,
  updatedFields: readonly string[],
  restored: boolean
): void {
  if (!panel) return
  const payload = { values: { ...values }, unitScales: { ...unitScales } }
  if (raw) {
    const textFields = { ...raw.textFields }
    for (const key of updatedFields) textFields[key] = String(values[key])
    panel.restoreRawDraft({ ...payload, textFields })
  } else if (restored) {
    panel.applyExternalDraft(payload)
  }
}
