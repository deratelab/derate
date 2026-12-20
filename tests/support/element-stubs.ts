/** Inert stand-ins for presentation only; behavior-specific stubs stay with their specs. */
export const tagStub = { template: '<span><slot/></span>' }

/** Match the clickable button contract used by the UI composition specs. */
export function clickButtonStub(extraProps: readonly string[] = []) {
  return {
    props: ['disabled', 'loading', 'type', 'size', 'link', ...extraProps],
    emits: ['click'],
    template: '<button type="button" :disabled="disabled || loading" @click="$emit(\'click\', $event)"><slot /></button>'
  }
}
