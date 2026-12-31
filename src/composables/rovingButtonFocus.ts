/** Roving focus for a small group of native buttons; Tab and activation keys
 * retain browser behavior. Radios activate on movement, manual tabs only focus. */
function navigateButtonGroup(event: KeyboardEvent, role: 'radio' | 'tab', activate: boolean): void {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    ![
      'ArrowLeft',
      'ArrowRight',
      'Home',
      'End',
      ...(activate ? ['ArrowUp', 'ArrowDown'] : [])
    ].includes(event.key)
  )
    return
  if (!(event.currentTarget instanceof HTMLElement) || !(event.target instanceof HTMLElement))
    return
  const group = event.currentTarget
  const buttons = Array.from(
    group.querySelectorAll<HTMLButtonElement>(`button[role="${role}"]:not(:disabled)`)
  ).filter((button) => !activate || button.closest('[role="radiogroup"]') === group)
  const current = buttons.indexOf(event.target as HTMLButtonElement)
  if (current < 0 || !buttons.length) return
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? buttons.length - 1
        : (current +
            (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1) +
            buttons.length) %
          buttons.length
  event.preventDefault()
  buttons[next].focus()
  if (activate && buttons[next].getAttribute('aria-checked') !== 'true') buttons[next].click()
}

export function navigateRadioGroup(event: KeyboardEvent): void {
  navigateButtonGroup(event, 'radio', true)
}

/** Horizontal manual-activation tabs leave vertical scrolling native. */
export function navigateManualTabList(event: KeyboardEvent): void {
  navigateButtonGroup(event, 'tab', false)
}
