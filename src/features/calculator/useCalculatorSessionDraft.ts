import { onBeforeUnmount, watch, type WatchSource } from 'vue'
import { saveCalculatorSessionDraft, type CalculatorDraftKey } from './calculator-session-draft'

/** The session owner writes only after restoration; Vue lifecycle flushes the last edit. */
export function useCalculatorSessionDraft<T>(
  key: () => CalculatorDraftKey,
  snapshot: () => T,
  sources: readonly (WatchSource | object)[] = []
) {
  let ready = false
  function persist() {
    if (ready) saveCalculatorSessionDraft(key(), snapshot())
  }
  function activate() {
    ready = true
    persist()
  }
  function restore(restoreOwner: () => void) {
    ready = false
    restoreOwner()
    activate()
  }
  if (sources.length) watch(sources, persist, { deep: true })
  onBeforeUnmount(persist)
  return { persist, restore }
}
