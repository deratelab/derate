const { afterEach, test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { validateLocales } = require('./check-locales.cjs')

const roots = []
afterEach(() => {
  const parent = fs.realpathSync(os.tmpdir())
  for (const root of roots.splice(0)) {
    const actual = fs.realpathSync(root)
    if (path.dirname(actual) !== parent || !path.basename(actual).startsWith('derate-locale-check-')) {
      throw new Error('Refusing to remove a directory outside the locale test fixture root')
    }
    fs.rmSync(actual, { recursive: true, force: true })
  }
})
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'derate-locale-check-'))
  roots.push(root)
  fs.mkdirSync(path.join(root, 'locales'))
  fs.mkdirSync(path.join(root, 'src/composables'), { recursive: true })
  const messages = { app: { hello: 'Hello {name}' }, calculator: {}, catalog: {}, materials: {}, serial: {}, settings: {} }
  const write = (lang, value) => fs.writeFileSync(path.join(root, 'locales', lang + '.json'), typeof value === 'string' ? value : JSON.stringify(value))
  write('zh-CN', { ...messages, app: { hello: '你好 {name}' } })
  write('en-US', messages)
  const source = code => fs.writeFileSync(path.join(root, 'src/component.ts'), code)
  source("t('app.hello', { name: 'Ada' })")
  const types = code => fs.writeFileSync(path.join(root, 'src/composables/useLocale.ts'), code)
  types("export interface LocaleMessageValues { 'app.hello': { name: string } }")
  return { root, write, messages, source, types }
}

test('accepts equal keys, matching placeholders, and a referenced message', () => {
  const { root } = fixture()
  assert.deepEqual(validateLocales(root), { messages: 1, namespaces: 6 })
})
test('rejects missing translations and duplicate raw JSON keys', () => {
  const { root, write, messages } = fixture()
  write('en-US', { ...messages, app: {} })
  assert.throws(() => validateLocales(root), /Missing English/)
  write('en-US', JSON.stringify(messages).replace('"hello":"Hello {name}"', '"hello":"Hello {name}","hello":"Again {name}"'))
  assert.throws(() => validateLocales(root), /duplicate key/)
})
test('rejects unequal placeholders and a stale parameter type', () => {
  const { root, write, messages, types } = fixture()
  write('en-US', { ...messages, app: { hello: 'Hello {value}' } })
  assert.throws(() => validateLocales(root), /Placeholder mismatch/)
  write('en-US', messages)
  types("export interface LocaleMessageValues { 'app.hello': { value: string } }")
  assert.throws(() => validateLocales(root), /Typed placeholder mismatch/)
})
test('rejects an unknown message reference or an abandoned translation', () => {
  const { root, source } = fixture()
  source("t('app.absent')")
  assert.throws(() => validateLocales(root), /Missing message used/)
  source('const value = 0')
  assert.throws(() => validateLocales(root), /Unused locale keys/)
})
