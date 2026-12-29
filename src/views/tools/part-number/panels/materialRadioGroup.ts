/** Roving focus for the workbench's small button-based radio groups.
 * Native button Enter/Space and Tab remain unchanged. */
export function navigateMaterialRadioGroup(event: KeyboardEvent): void {
  if (
    event.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)
  )
    return
  if (!(event.currentTarget instanceof HTMLElement) || !(event.target instanceof HTMLElement))
    return
  const radios = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="radio"]:not(:disabled)')
  )
  const current = radios.indexOf(event.target as HTMLButtonElement)
  if (current < 0 || !radios.length) return
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? radios.length - 1
        : (current +
            (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1) +
            radios.length) %
          radios.length
  event.preventDefault()
  radios[next].focus()
  radios[next].click()
}
