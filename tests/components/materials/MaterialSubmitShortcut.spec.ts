// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { acceptMaterialSubmitShortcut } from '@/views/tools/part-number/panels/materialSubmitShortcut'

it.each([
  ['smart', {}, true, true],
  ['smart', { shiftKey: true }, false, false],
  ['smart', { ctrlKey: true }, true, true],
  ['smart', { metaKey: true }, true, true],
  ['smart', { isComposing: true }, false, false],
  ['smart', { repeat: true }, false, true],
  ['bom', {}, false, false],
  ['bom', { ctrlKey: true }, true, true],
  ['bom', { metaKey: true }, true, true],
  ['bom', { ctrlKey: true, isComposing: true }, false, false],
  ['bom', { ctrlKey: true, repeat: true }, false, true]
] as const)('%s keyboard submission %j', (target, init, expected, prevented) => {
  const event = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true, ...init })
  expect(acceptMaterialSubmitShortcut(event, target)).toBe(expected)
  expect(event.defaultPrevented).toBe(prevented)
})
it('rejects legacy IME keycode and an event consumed by another control', () => {
  const ime = new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, cancelable: true })
  expect(acceptMaterialSubmitShortcut(ime, 'smart')).toBe(false)
  expect(ime.defaultPrevented).toBe(false)
  const prevented = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true })
  prevented.preventDefault()
  expect(acceptMaterialSubmitShortcut(prevented, 'smart')).toBe(false)
})
