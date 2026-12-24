const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

const namespaces = ['app', 'calculator', 'catalog', 'materials', 'serial', 'settings']
const resource = (root, locale) => {
  const file = path.join(root, 'locales', locale + '.json')
  const raw = fs.readFileSync(file, 'utf8')
  const data = JSON.parse(raw)
  const parsed = ts.parseJsonText(file, raw)
  function unique(node) {
    if (ts.isObjectLiteralExpression(node)) {
      const seen = new Set()
      for (const member of node.properties) {
        const name = member.name?.text
        if (seen.has(name)) throw new Error(locale + ': duplicate key ' + name)
        seen.add(name)
      }
    }
    ts.forEachChild(node, unique)
  }
  unique(parsed)
  if (Object.keys(data).sort().join(',') !== namespaces.join(',')) throw new Error(locale + ': unexpected namespaces')
  const messages = Object.entries(data).flatMap(([namespace, group]) =>
    Object.entries(group).map(([key, value]) => {
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key) || typeof value !== 'string' || !value.trim()) {
        throw new Error(locale + ': invalid message ' + namespace + '.' + key)
      }
      return [namespace + '.' + key, value]
    })
  )
  return new Map(messages)
}

function formatterContract(root) {
  const file = path.join(root, 'src/composables/useLocale.ts')
  const raw = fs.readFileSync(file, 'utf8')
  const source = ts.createSourceFile(file, raw, ts.ScriptTarget.ESNext, true)
  const shape = source.statements.find(node => ts.isInterfaceDeclaration(node) && node.name.text === 'LocaleMessageValues')
  if (!shape) throw new Error('Missing typed message parameter contract')
  return new Map(shape.members.map(member => {
    if (!member.name || !member.type || !ts.isTypeLiteralNode(member.type)) throw new Error('Invalid typed message parameter')
    return [member.name.text, member.type.members.map(parameter => parameter.name?.text).sort().join(',')]
  }))
}

function validateLocales(root) {
  const zh = resource(root, 'zh-CN')
  const en = resource(root, 'en-US')
  const placeholders = (value) => [...value.matchAll(/\{([A-Za-z][A-Za-z0-9]*)\}/g)].map(m => m[1]).sort().join(',')
  const contract = formatterContract(root)
  for (const [key, value] of zh) {
    if (!en.has(key)) throw new Error('Missing English message: ' + key)
    if (placeholders(value) !== placeholders(en.get(key))) throw new Error('Placeholder mismatch: ' + key)
    const expected = [...new Set(placeholders(value).split(',').filter(Boolean))].join(',')
    if (expected !== (contract.get(key) ?? '')) throw new Error('Typed placeholder mismatch: ' + key)
  }
  for (const key of contract.keys()) if (!zh.has(key)) throw new Error('Unused typed placeholder key: ' + key)
  for (const key of en.keys()) if (!zh.has(key)) throw new Error('Missing Chinese message: ' + key)
  const used = new Set()
  function visit(dir) {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, item.name)
      if (item.isDirectory()) visit(file)
      else if (/\.(?:vue|ts)$/.test(item.name) && item.name !== 'useLocale.ts') {
        const raw = fs.readFileSync(file, 'utf8')
        for (const [, key] of raw.matchAll(/['"]((?:app|calculator|catalog|materials|serial|settings)\.[a-z0-9-]+)['"]/g)) {
          if (zh.has(key)) used.add(key)
          else if (raw.includes("t('" + key + "'") || raw.includes('t("' + key + '"')) {
            throw new Error('Missing message used in ' + path.relative(root, file) + ': ' + key)
          }
        }
      }
    }
  }
  visit(path.join(root, 'src'))
  const unused = [...zh.keys()].filter(key => !used.has(key))
  if (unused.length) throw new Error('Unused locale keys: ' + unused.join(', '))
  return { messages: zh.size, namespaces: namespaces.length }
}

if (require.main === module) {
  try { console.log(JSON.stringify(validateLocales(path.resolve(__dirname, '../..')))) }
  catch (error) { console.error(error.message); process.exitCode = 1 }
}

module.exports = { validateLocales }
