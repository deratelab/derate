export function acceptMaterialSubmitShortcut(event: Event, target: 'smart' | 'bom'): boolean {
  if (
    !(event instanceof KeyboardEvent) ||
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229
  )
    return false
  if (event.altKey || event.shiftKey) return false
  if (target === 'bom' && !event.ctrlKey && !event.metaKey) return false
  event.preventDefault()
  return !event.repeat
}
