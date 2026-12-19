'use strict'

const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const native = path.join(root, 'src-tauri')
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const forbidden = new Set(['__proto__', 'prototype', 'constructor'])

function mergePatch(base, patch) {
  if (!isObject(patch)) return patch
  const result = Object.assign(Object.create(null), isObject(base) ? base : {})
  for (const [key, value] of Object.entries(patch)) {
    if (forbidden.has(key)) throw Error('Unsafe overlay property')
    if (value === null) delete result[key]
    else result[key] = mergePatch(result[key], value)
  }
  return result
}

function fields(value, allowed, name) {
  if (!isObject(value) || Object.keys(value).some(key => !allowed.includes(key))) {
    throw Error('Unsupported configuration in ' + name)
  }
}

function https(value, name, updater = false) {
  if (typeof value !== 'string') throw Error('Expected a string in ' + name)
  if (value === '') return ''
  let url
  try {
    url = new URL(value)
  } catch {
    throw Error('Invalid HTTPS URL in ' + name)
  }
  if (value !== value.trim() || url.protocol !== 'https:' || !url.hostname ||
      url.username || url.password || url.hash || (!updater && url.search)) {
    throw Error('Only HTTPS URLs without credentials, fragments or private action query are accepted: ' + name)
  }
  return updater ? value : url.href
}

function asset(file, base, name, extension) {
  if (typeof file !== 'string' || !file.endsWith(extension)) throw Error('Invalid asset path in ' + name)
  const full = fs.realpathSync(path.resolve(base, file))
  if (!fs.statSync(full).isFile()) throw Error('An existing file is required for ' + name)
  return full
}

function applyFeedbackOrigin(csp, origin) {
  const directives = csp.split(';').map(part => part.trim())
  const i = directives.findIndex(item => item.startsWith('connect-src '))
  if (i === -1) throw Error('connect-src is required before allowing feedback')
  directives[i] += ' ' + origin
  return directives.join('; ')
}

function resolveRelease({ overlayFile, validation = false } = {}) {
  const publicConfig = readJson(path.join(native, 'tauri.conf.json'))
  const validationConfig = validation ? readJson(path.join(native, 'tauri.validation.conf.json')) : {}
  const base = mergePatch(publicConfig, validationConfig)
  const overlay = overlayFile ? readJson(overlayFile) : {}
  fields(overlay, ['productName', 'identifier', 'mainBinaryName', 'bundle', 'plugins'], 'overlay')
  if (overlay.bundle !== undefined) fields(overlay.bundle, ['publisher', 'copyright', 'shortDescription', 'longDescription', 'icon', 'createUpdaterArtifacts'], 'bundle')
  if (overlay.plugins !== undefined) fields(overlay.plugins, ['updater', 'derateBuild'], 'plugins')
  const upd = overlay.plugins?.updater
  if (upd !== undefined) fields(upd, ['endpoints', 'pubkey'], 'plugins.updater')
  const overrides = overlay.plugins?.derateBuild ?? {}
  fields(overrides, ['seedPath', 'faviconPath', 'remoteAdminUrl', 'feedbackUrl', 'validationIdentifier'], 'plugins.derateBuild')
  const eff = mergePatch(base, overlay)
  if (typeof eff.productName !== 'string' || !eff.productName.trim() ||
      typeof eff.identifier !== 'string' || !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+){2,}$/.test(eff.identifier) ||
      typeof eff.mainBinaryName !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(eff.mainBinaryName) ||
      typeof eff.bundle.publisher !== 'string' || !eff.bundle.publisher.trim()) {
    throw Error('Invalid release product name, identifier, binary name or publisher')
  }
  const endpoints = eff.plugins.updater.endpoints
  const pubkey = eff.plugins.updater.pubkey
  if (!Array.isArray(endpoints) || typeof pubkey !== 'string' ||
      endpoints.some(url => !https(url, 'updater endpoint', true)) ||
      Boolean(endpoints.length) !== Boolean(pubkey.trim())) {
    throw Error('Updater endpoints and signature public key must either both be present or both be empty')
  }
  if (eff.bundle.createUpdaterArtifacts && !endpoints.length) throw Error('Updater artifacts require a configured update channel')
  const remoteAdminUrl = https(overrides.remoteAdminUrl ?? '', 'management endpoint')
  const feedbackUrl = https(overrides.feedbackUrl ?? '', 'feedback endpoint')
  const validationIdentifier = overrides.validationIdentifier ?? (publicConfig.identifier + '.validation')
  if (typeof validationIdentifier !== 'string' || !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+\.validation$/.test(validationIdentifier) ||
      (validation && eff.identifier !== validationIdentifier) ||
      (!validation && eff.identifier === validationIdentifier)) {
    throw Error('Validation requires an explicit, separate .validation application identity')
  }
  if (validation && (remoteAdminUrl || feedbackUrl || endpoints.length)) {
    throw Error('Validation profile cannot enable remote entries or updater')
  }
  const from = overlayFile ? path.dirname(path.resolve(overlayFile)) : native
  const seedPath = overrides.seedPath === undefined
    ? path.join(native, 'resources/catalog/seed.zip')
    : asset(overrides.seedPath, from, 'seedPath', '.zip')
  if (!fs.statSync(seedPath).isFile() || fs.statSync(seedPath).size > 64 * 1024 * 1024 || fs.statSync(seedPath).size === 0) {
    throw Error('Seed ZIP must be non-empty and at most 64 MiB')
  }
  if (overlay.bundle?.icon !== undefined) {
    if (!Array.isArray(overlay.bundle.icon) || overlay.bundle.icon.length === 0) {
      throw Error('Overlay icon requires a nonempty list')
    }
    eff.bundle.icon = overlay.bundle.icon.map(file => asset(file, from, 'bundle.icon', path.extname(String(file)).toLowerCase()))
  }
  const faviconPath = overrides.faviconPath === undefined
    ? (overlay.bundle?.icon === undefined ? undefined : eff.bundle.icon.find(file => file.endsWith('.ico')))
    : asset(overrides.faviconPath, from, 'faviconPath', '.ico')
  if (feedbackUrl) eff.app.security.csp = applyFeedbackOrigin(eff.app.security.csp, new URL(feedbackUrl).origin)
  eff.app.windows[0].title = eff.productName
  // Keep build input paths out of the embedded native config.
  eff.plugins.derateBuild = { remoteAdminUrl, validationIdentifier }
  return {
    config: eff, seedPath, faviconPath,
    frontend: { appTitle: eff.productName, remoteAdminUrl, feedbackUrl, updaterEnabled: endpoints.length > 0 }
  }
}

module.exports = { mergePatch, resolveRelease }
