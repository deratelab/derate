import { expect, it, vi } from 'vitest'

it('keeps the matrix packed for ordinary requests and decodes each requested package once', async () => {
  const parse = vi.spyOn(JSON, 'parse')
  try {
    const { materialRules } = await import('@/domain/part-number/rule-core')
    if (!materialRules.parse) throw new Error('Missing business decoder')
    const packages = () =>
      parse.mock.calls
        .map(([text]) => text.slice(0, 8))
        .filter((prefix) => /^\[\["\d{4}"/.test(prefix))
    materialRules.parse({ kind: 'parse', partNumber: 'GR0603F10KT5G00' })
    expect(packages()).toEqual([])
    for (const partNumber of ['TCC0603X7R104K500CT', 'TCC0603X5R106M6R3CT']) {
      expect(materialRules.parse({ kind: 'parse', partNumber }).status).toBe('matched')
    }
    expect(packages()).toEqual(['[["0603"'])
  } finally {
    parse.mockRestore()
  }
})
