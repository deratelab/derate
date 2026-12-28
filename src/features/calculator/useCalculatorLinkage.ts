import { getCurrentInstance } from 'vue'
import type { PlainLocaleMessageKey } from '@/composables/useLocale'
import type { BoundCalculatorPart, LinkageNavigator } from '@/features/materials/calculator-linkage'

export function useCalculatorLinkage() {
  const instance = getCurrentInstance()
  return function currentNavigator(): LinkageNavigator | null {
    const router = instance?.appContext.config.globalProperties.$router as
      | { push?: LinkageNavigator }
      | undefined
    return typeof router?.push === 'function' ? (to) => router.push!(to) : null
  }
}

/** The same slot binding mutation contract for every calculator. */
export function calculatorBindingActions<K extends string>(
  boundParts: Partial<Record<K, BoundCalculatorPart>>,
  decoupledNotes: Partial<Record<K, PlainLocaleMessageKey>>
) {
  function decoupleSlot(
    slot: K,
    reason: PlainLocaleMessageKey = 'calculator.manual-edit-disconnected-the-original-part-binding'
  ) {
    if (boundParts[slot]) {
      delete boundParts[slot]
      decoupledNotes[slot] = reason
    }
  }
  function clearBinding(slot: K) {
    delete boundParts[slot]
    delete decoupledNotes[slot]
  }
  return { decoupleSlot, clearBinding }
}
