// @vitest-environment jsdom
import { defineComponent, nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import SegmentedRadioGroup from '@/components/ui/SegmentedRadioGroup.vue'

it('uses one enabled tab stop, skips disabled options and never repeats a selected update', async () => {
  const selected = ref<string | null>('a')
  const other = ref('x')
  const updates: string[] = []
  const options = ref([
    { id: 'a', label: 'Alpha', disabled: false },
    { id: 'b', label: 'Blocked', disabled: true },
    { id: 'c', label: 'Charlie', disabled: false }
  ])
  const component = defineComponent({
    components: { SegmentedRadioGroup },
    setup() {
      return {
        selected, other, options,
        otherOptions: [{ id: 'x', label: 'X' }, { id: 'y', label: 'Y' }],
        choose(value: string) { updates.push(value); selected.value = value }
      }
    },
    template: `<SegmentedRadioGroup data-testid="first" aria-label="Choice" :options="options"
      :model-value="selected" fallback-value="c" @update:model-value="choose" />
      <SegmentedRadioGroup data-testid="other" aria-label="Other" :options="otherOptions" v-model="other" />`
  })
  const w = mount(component, { attachTo: document.body })
  const buttons = () => w.get('[data-testid=first]').findAll<HTMLButtonElement>('button')
  const tabStops = () => buttons().map((button) => button.element.tabIndex)
  const checked = () => buttons().map((button) => button.attributes('aria-checked'))
  try {
    expect(tabStops()).toEqual([0, -1, -1])
    expect(checked()).toEqual(['true', 'false', 'false'])
    expect(buttons()[1].element.disabled).toBe(true)
    buttons()[0].element.focus()
    await buttons()[0].trigger('keydown', { key: 'ArrowRight' })
    expect(updates).toEqual(['c'])
    expect(document.activeElement).toBe(buttons()[2].element)
    expect(tabStops()).toEqual([-1, -1, 0])
    await buttons()[2].trigger('keydown', { key: 'End' })
    await buttons()[2].trigger('click')
    await buttons()[1].trigger('click')
    for (const init of [{ ctrlKey: true }, { isComposing: true }, { shiftKey: true }]) {
      const event = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true, ...init })
      buttons()[2].element.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
    }
    const prevented = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
    prevented.preventDefault()
    buttons()[2].element.dispatchEvent(prevented)
    expect(updates).toEqual(['c'])
    expect(other.value).toBe('x')
    selected.value = 'b'
    await nextTick()
    expect(checked()).toEqual(['false', 'true', 'false'])
    expect(tabStops()).toEqual([-1, -1, 0])
    await buttons()[2].trigger('keydown', { key: 'Home' })
    expect(updates).toEqual(['c', 'a'])
    selected.value = null
    await nextTick()
    expect(checked()).toEqual(['false', 'false', 'false'])
    expect(tabStops()).toEqual([-1, -1, 0])
    await buttons()[2].trigger('keydown', { key: 'End' })
    expect(updates).toEqual(['c', 'a', 'c'])
    options.value = options.value.map((option) => ({ ...option, disabled: true }))
    await nextTick()
    expect(tabStops()).toEqual([-1, -1, -1])
    expect(other.value).toBe('x')
  } finally { w.unmount() }
})
