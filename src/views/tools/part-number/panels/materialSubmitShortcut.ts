/** The two multiline material inputs share the same explicit submit gesture. */
export function acceptMaterialSubmitShortcut(event: Event): boolean {
  if (
    !(event instanceof KeyboardEvent) ||
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229
  )
    return false
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return false
  event.preventDefault()
  return !event.repeat
}
