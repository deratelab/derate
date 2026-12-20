import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('main window activation permissions', () => {
  it('allows showing and focusing the main window without granting remote windows access', () => {
    const capability = JSON.parse(readFileSync('src-tauri/capabilities/default.json', 'utf8'))
    expect(capability.windows).toEqual(['main'])
    expect(capability.permissions).toEqual(expect.arrayContaining([
      'core:window:allow-show', 'core:window:allow-set-focus',
      'core:window:allow-close', 'core:window:allow-minimize',
      'core:window:allow-toggle-maximize', 'core:window:allow-start-dragging',
      'core:window:allow-start-resize-dragging'
    ]))
    expect(capability.remote).toBeUndefined()
    const config = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'))
    expect(config.app.windows[0]).toMatchObject({ decorations: false, resizable: true })
  })
})
