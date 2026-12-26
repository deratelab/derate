import { invoke } from '@tauri-apps/api/core'

export type ManagedMcpState = 'unconfigured' | 'disabled' | 'enabled' | 'stopping' | 'unavailable'
export type ManagedMcpCatalogMode = 'off' | 'active'
export interface ManagedMcpStatus {
  supported: boolean
  state: ManagedMcpState
  nodeSelected: boolean
  canEnable: boolean
  nodePath?: string
  version?: string
  architecture?: string
  source?: 'user-selected'
  minNodeMajor: number
  observedSessions: number
  code?: string
  cancelled?: boolean
  catalogAvailable: boolean
  catalogMode: ManagedMcpCatalogMode
  canEnableCatalog: boolean
}
export interface DetectedManagedNode {
  token?: string
  path: string
  version?: string
  architecture?: string
  eligible: boolean
  code?: string
}
export interface ManagedMcpTemplate {
  command: string
  args: ['managed-mcp']
}
type StatusCommand =
  | 'managed_mcp_status'
  | 'managed_mcp_choose_node'
  | 'managed_mcp_recheck'
  | 'managed_mcp_enable'
  | 'managed_mcp_disable'
  | 'managed_mcp_enable_catalog'
  | 'managed_mcp_disable_catalog'
const states: readonly ManagedMcpState[] = [
  'unconfigured',
  'disabled',
  'enabled',
  'stopping',
  'unavailable'
]
const catalogModes: readonly ManagedMcpCatalogMode[] = ['off', 'active']
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
function stableCode(value: unknown): string | undefined {
  return typeof value === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(value) ? value : undefined
}
function safeLocalPath(value: unknown): string | undefined {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 32767 &&
    !/[\x00-\x1f\x7f]/.test(value)
    ? value
    : undefined
}
function safeToken(value: unknown): string | undefined {
  return typeof value === 'string' && /^[a-zA-Z0-9-]{8,64}$/.test(value) ? value : undefined
}
export function unavailableManagedMcp(code = 'managed-unavailable'): ManagedMcpStatus {
  return {
    supported: false,
    state: 'unavailable',
    nodeSelected: false,
    canEnable: false,
    minNodeMajor: 20,
    observedSessions: 0,
    code,
    catalogAvailable: false,
    catalogMode: 'off',
    canEnableCatalog: false
  }
}
function decodeStatus(value: unknown): ManagedMcpStatus {
  if (
    !object(value) ||
    typeof value.supported !== 'boolean' ||
    !states.includes(value.state as ManagedMcpState) ||
    typeof value.nodeSelected !== 'boolean' ||
    typeof value.canEnable !== 'boolean' ||
    typeof value.observedSessions !== 'number' ||
    !Number.isSafeInteger(value.observedSessions) ||
    value.observedSessions < 0 ||
    typeof value.catalogAvailable !== 'boolean' ||
    !catalogModes.includes(value.catalogMode as ManagedMcpCatalogMode) ||
    typeof value.canEnableCatalog !== 'boolean' ||
    (value.minNodeMajor !== undefined &&
      (typeof value.minNodeMajor !== 'number' ||
        !Number.isSafeInteger(value.minNodeMajor) ||
        value.minNodeMajor < 1)) ||
    (value.cancelled !== undefined && typeof value.cancelled !== 'boolean') ||
    (!value.supported && value.state !== 'unavailable') ||
    (!value.supported &&
      (value.catalogAvailable || value.catalogMode !== 'off' || value.canEnableCatalog)) ||
    (!value.catalogAvailable && (value.catalogMode !== 'off' || value.canEnableCatalog)) ||
    (value.state !== 'enabled' && (value.catalogMode !== 'off' || value.canEnableCatalog)) ||
    (value.catalogMode === 'active' && value.canEnableCatalog) ||
    (value.state === 'enabled' && !value.nodeSelected) ||
    (value.state === 'unconfigured' && value.nodeSelected) ||
    (value.canEnable && (!value.supported || !value.nodeSelected || value.state !== 'disabled'))
  ) {
    return unavailableManagedMcp()
  }
  const nodePath = safeLocalPath(value.nodePath)
  return {
    supported: value.supported,
    state: value.state as ManagedMcpState,
    nodeSelected: value.nodeSelected,
    canEnable: value.canEnable,
    minNodeMajor: typeof value.minNodeMajor === 'number' ? value.minNodeMajor : 20,
    observedSessions: value.observedSessions,
    catalogAvailable: value.catalogAvailable,
    catalogMode: value.catalogMode as ManagedMcpCatalogMode,
    canEnableCatalog: value.canEnableCatalog,
    ...(nodePath ? { nodePath } : {}),
    ...(typeof value.version === 'string' && /^v?\d+\.\d+\.\d+$/.test(value.version)
      ? { version: value.version }
      : {}),
    ...(value.architecture === 'x64' ? { architecture: value.architecture } : {}),
    ...(value.source === 'user-selected' ? { source: value.source } : {}),
    ...(stableCode(value.code) ? { code: stableCode(value.code) } : {}),
    ...(value.cancelled === true ? { cancelled: true } : {})
  }
}
async function status(command: StatusCommand): Promise<ManagedMcpStatus> {
  try {
    return decodeStatus(await invoke<unknown>(command))
  } catch (error) {
    return unavailableManagedMcp(stableCode(error) ?? 'managed-unavailable')
  }
}
export const managedMcpStatus = () => status('managed_mcp_status')
export const chooseManagedNode = () => status('managed_mcp_choose_node')
export const recheckManagedNode = () => status('managed_mcp_recheck')
export const enableManagedMcp = () => status('managed_mcp_enable')
export const disableManagedMcp = () => status('managed_mcp_disable')
export const enableManagedMcpCatalog = () => status('managed_mcp_enable_catalog')
export const disableManagedMcpCatalog = () => status('managed_mcp_disable_catalog')

export async function detectManagedNodes(): Promise<DetectedManagedNode[] | null> {
  try {
    const raw = await invoke<unknown>('managed_mcp_detect_nodes')
    if (!Array.isArray(raw)) return null
    const items: DetectedManagedNode[] = []
    for (const entry of raw.slice(0, 8)) {
      if (!object(entry) || typeof entry.eligible !== 'boolean') continue
      const path = safeLocalPath(entry.path)
      if (!path) continue
      const token = entry.eligible ? safeToken(entry.token) : undefined
      items.push({
        path,
        eligible: entry.eligible && Boolean(token),
        ...(token ? { token } : {}),
        ...(typeof entry.version === 'string' && /^v?\d+\.\d+\.\d+$/.test(entry.version)
          ? { version: entry.version }
          : {}),
        ...(entry.architecture === 'x64' ? { architecture: entry.architecture } : {}),
        ...(stableCode(entry.code) ? { code: stableCode(entry.code) } : {})
      })
    }
    return items
  } catch {
    return null
  }
}

export async function selectDetectedManagedNode(token: string): Promise<ManagedMcpStatus> {
  const checked = safeToken(token)
  if (!checked) return unavailableManagedMcp('runtime-node-not-selected')
  try {
    return decodeStatus(await invoke<unknown>('managed_mcp_select_detected', { token: checked }))
  } catch (error) {
    return unavailableManagedMcp(stableCode(error) ?? 'managed-unavailable')
  }
}

export async function managedMcpTemplate(): Promise<ManagedMcpTemplate | null> {
  try {
    const value = await invoke<unknown>('managed_mcp_template')
    if (
      !object(value) ||
      Object.keys(value).length !== 2 ||
      typeof value.command !== 'string' ||
      value.command.length > 32767 ||
      !/^[A-Za-z]:[\\/]/.test(value.command) ||
      /[\x00-\x1f\x7f]/.test(value.command) ||
      !/[\\/]derate-catalog\.exe$/i.test(value.command) ||
      !Array.isArray(value.args) ||
      value.args.length !== 1 ||
      value.args[0] !== 'managed-mcp'
    )
      return null
    return { command: value.command, args: ['managed-mcp'] }
  } catch {
    return null
  }
}

export function formatManagedMcpTemplate(
  template: ManagedMcpTemplate,
  format: 'json' | 'toml'
): string {
  if (format === 'toml') {
    return (
      '[mcp_servers.derate]\ncommand = ' +
      JSON.stringify(template.command) +
      '\nargs = ["managed-mcp"]\n'
    )
  }
  return JSON.stringify(
    { mcpServers: { derate: { command: template.command, args: template.args } } },
    null,
    2
  )
}
