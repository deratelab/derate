'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { buildWorkbookBrowser } = require('./workbook-browser.cjs')

const root = path.resolve(__dirname, '..')
const licenses = path.join(root, 'LICENSES')
const relative = file => path.relative(root, file).replaceAll('\\', '/')
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const csvValue = value => /[",\n]/.test(String(value)) ? '"' + String(value).replaceAll('"', '""') + '"' : String(value)
const listing = 'workbook-dependencies.csv'

function integrityMap(lock) {
  const packages = lock.split(/\r?\npackages:\r?\n/, 2)[1]?.split(/\r?\nsnapshots:\r?\n/, 1)[0]
  if (!packages) throw Error('PNPM package integrity section missing')
  const found = new Map()
  for (const match of packages.matchAll(/^ {2}('?)([^'\s]+)\1:\r?\n {4}resolution: \{integrity: (sha512-[A-Za-z0-9+/=]+)\}\r?$/gm)) {
    if (found.has(match[2])) throw Error('Duplicate locked package: ' + match[2])
    found.set(match[2], match[3])
  }
  return found
}

function versionPackage(file) {
  const match = /^node_modules\/\.pnpm\/[^/]+\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(file.replaceAll('\\', '/'))
  if (!match) throw Error('Unreviewed workbook dependency input: ' + file)
  const packageRoot = path.resolve(root, match[0])
  const manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'))
  if (manifest.name !== match[1]) throw Error('Installed package name differs from workbook resolution')
  return { packageRoot, manifest }
}

async function workbookInventory(compile = buildWorkbookBrowser) {
  const { metafile, outputFiles } = await compile()
  const emitted = Object.values(metafile.outputs).flatMap(output => Object.entries(output.inputs))
  const integrities = integrityMap(fs.readFileSync(path.join(root, 'pnpm-lock.yaml'), 'utf8'))
  const packages = new Map()
  const inputs = []
  function track(file, bytes, scope) {
    const clean = file.replaceAll('\\', '/')
    if (clean === 'build/workbook-globals.mjs' || clean.startsWith('unused-workbook-api:') || clean === '(disabled):util') {
      inputs.push({ file: clean, bytes, scope: 'Derate browser compatibility boundaries' })
      return
    }
    const { packageRoot, manifest } = versionPackage(clean)
    const { name, version } = manifest
    const key = name + '@' + version
    const integrity = integrities.get(key)
    if (!integrity) throw Error('No standard npm lock integrity for workbook package: ' + key)
    if (!packages.has(key)) {
      const license = name === 'jszip' ? 'MIT' : manifest.license
      if (typeof license !== 'string' || !license) throw Error('No declared license for ' + key)
      const noticeFiles = fs.readdirSync(packageRoot).filter(f => /^(?:license|licence|notice|copying|copyright)(?:\.|$)/i.test(f)).sort()
      const notices = noticeFiles.map(f => ({ name: f, bytes: fs.readFileSync(path.join(packageRoot, f)) }))
      if (!notices.length) {
        if (name !== 'saxes' || !['5.0.1','6.0.0'].includes(version)) throw Error('Missing original notice for ' + key)
        const url = 'https://raw.githubusercontent.com/lddubeau/saxes/v' + version + '/LICENSE'
        const bytes = fs.readFileSync(path.join(licenses, 'third-party', 'saxes-' + version + '.txt'))
        if (sha256(bytes) !== '0fac2374380621b22e6b50451057721a9c52935b02d16d106a9f04897f061d0e') {
          throw Error('Unexpected tagged saxes notice: ' + key)
        }
        notices.push({ name: 'LICENSE', bytes, url })
      }
      const url = 'https://registry.npmjs.org/' + name + '/-/' + name.split('/').pop() + '-' + version + '.tgz'
      packages.set(key, { key, name, version, license, integrity, url, notices, scopes: new Set(), moduleCount: 0 })
    }
    const record = packages.get(key)
    record.scopes.add(scope)
    record.moduleCount++
    inputs.push({ key, file: clean.slice(clean.indexOf('/node_modules/', 14) + '/node_modules/'.length), hash: sha256(fs.readFileSync(path.resolve(root, clean))), bytes, scope })
  }
  for (const [file, { bytesInOutput }] of emitted) {
    if (bytesInOutput > 0) track(file, bytesInOutput, 'ExcelJS source bundle')
  }
  // These modules directly supplement the workbook source bundle in this worker.
  for (const [name, entry] of [
    ['ssf', 'ssf'], ['fflate', 'fflate/browser'], ['saxes', 'saxes']
  ]) {
    const installed = fs.realpathSync(require.resolve(entry, { paths: [root] }))
    const file = name === 'fflate' ? path.join(path.dirname(installed), '../esm/browser.js') : installed
    track(relative(file), fs.statSync(file).size, name === 'ssf' ? 'Excel display formatting' : 'OOXML scalar cache reader')
  }
  const rows = [...packages.values()].sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  return { rows, inputs, sourceBundleHash: sha256(outputFiles[0].contents), sourceBundleBytes: outputFiles[0].contents.length }
}

function inventoryText(rows) {
  return [
    ['package', 'version', 'license_for_use', 'scope', 'counted_inputs', 'integrity', 'source_archive', 'notice_sources', 'notice_sha256'],
    ...rows.map(row => [row.name, row.version, row.license, [...row.scopes].sort().join('; '), row.moduleCount,
      row.integrity, row.url, row.notices.map(n => n.url ?? n.name).join('; '), row.notices.map(n => sha256(n.bytes)).join('; ')])
  ].map(row => row.map(csvValue).join(',')).join('\n') + '\n'
}

function noticeBundle(rows) {
  const blocks = [
    'Derate workbook worker third-party notices',
    'This notice covers the lock-resolved ExcelJS source bundle and its XLSX helper modules.',
    'See workbook-dependencies.csv for exact versions and source/integrity references.'
  ]
  for (const row of rows) {
    blocks.push('', '==== ' + row.key + ' | ' + row.license + ' ====', 'Source: ' + row.url)
    for (const n of row.notices) {
      blocks.push('--- ' + (n.url ?? n.name) + ' ---', n.bytes.toString('utf8').replace(/\r\n/g, '\n').trimEnd())
    }
  }
  return blocks.join('\n') + '\n'
}

const noticeName = 'workbook-third-party.txt'
async function verifyWorkbookNotices(compile) {
  const info = await workbookInventory(compile)
  const committed = path.join(licenses, listing)
  if (fs.readFileSync(committed, 'utf8').replace(/\r\n/g, '\n') !== inventoryText(info.rows) ||
      fs.readFileSync(path.join(licenses, noticeName), 'utf8').replace(/\r\n/g, '\n') !== noticeBundle(info.rows)) {
    throw Error('Workbook license inventory or text does not match build inputs. Review and regenerate with node build/workbook-notices.cjs --write.')
  }
  return info
}

function workbookNoticePlugin(compile) {
  return {
    name: 'derate-workbook-notices',
    async generateBundle() {
      await verifyWorkbookNotices(compile)
      for (const file of [listing, noticeName]) {
        this.emitFile({ type: 'asset', fileName: 'legal/' + file, source: fs.readFileSync(path.join(licenses, file)) })
      }
    }
  }
}

module.exports = { workbookNoticePlugin, verifyWorkbookNotices }

if (require.main === module) {
  const write = process.argv.includes('--write')
  const evidence = process.argv.find(arg => arg.startsWith('--evidence='))?.slice('--evidence='.length)
  ;(write ? workbookInventory() : verifyWorkbookNotices()).then(result => {
    if (write) {
      fs.writeFileSync(path.join(licenses, listing), inventoryText(result.rows))
      fs.writeFileSync(path.join(licenses, noticeName), noticeBundle(result.rows))
    }
    if (evidence) {
      const data = { ...result, rows: result.rows.map(row => ({ ...row, scopes: [...row.scopes], notices: row.notices.map(n => ({ name: n.name, url: n.url, sha256: sha256(n.bytes) })) })) }
      fs.writeFileSync(evidence, JSON.stringify(data, null, 2) + '\n')
    }
    console.log('Workbook notices and lock verified:', result.rows.length, 'packages;', result.inputs.length, 'input files/boundaries;', result.sourceBundleBytes, 'source-build bytes;', result.sourceBundleHash)
  }).catch(error => { console.error(error); process.exitCode = 1 })
}
