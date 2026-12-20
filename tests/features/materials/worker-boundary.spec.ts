import { build } from 'esbuild'
import { describe, expect, it } from 'vitest'

describe('Materials calculation Worker boundary', () => {
  it('bundles rule and Catalog fact checks without importing desktop command transport', async () => {
    const { metafile } = await build({
      entryPoints: ['src/features/materials/worker.ts'],
      tsconfig: 'tsconfig.strict.json',
      platform: 'browser',
      bundle: true,
      metafile: true,
      write: false,
      logLevel: 'silent'
    })
    const inputs = Object.keys(metafile.inputs).map((entry) => entry.replaceAll('\\', '/'))
    expect(inputs).toContain('src/features/materials/worker.ts')
    expect(inputs).toContain('src/features/catalog-records/local-catalog-projection.ts')
    expect(inputs.filter((entry) =>
      entry.startsWith('src/infrastructure/') ||
      entry.startsWith('src/features/catalog/') ||
      /\/node_modules\/@tauri-apps\//.test('/' + entry)
    )).toEqual([])
  })
})
