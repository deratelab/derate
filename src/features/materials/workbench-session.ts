import { equal, stringBytes } from '@/shared/immutable'
import { hasVerifiedLocalCatalogFact } from '@/features/catalog-records/local-catalog-projection'
import {
  MANUFACTURER_IDS,
  canonicalizeConfig,
  defaultManufacturerConfig,
  type CandidateFacts,
  type CandidateRequest,
  type ManufacturerConfig,
  type ManufacturerId,
  type PartCategory
} from '@/domain/part-number'
import type { BusinessFact } from './part-number/candidate-evaluation'
import {
  SELECTION_COLUMN_DEFS,
  defaultColumnSelection,
  type SelectionColumnKey
} from './part-number/selection-columns'

export const SELECTION_HISTORY_LIMIT = 16
export const SESSION_LIMITS = Object.freeze({
  rows: 20_000,
  sources: 128,
  jobs: 64,
  bytes: 16 * 1024 * 1024
})
export type BusinessEntry = 'parse' | 'form' | 'text' | 'smart' | 'bom' | 'manual' | 'import'
export interface BusinessRow {
  readonly id: string
  readonly entry: BusinessEntry
  readonly source: Readonly<Record<string, unknown>>
  readonly request: CandidateRequest | null
  readonly ruleEvidence: readonly Readonly<Record<string, unknown>>[]
  readonly selection: BusinessSelection | null
  readonly selectionHistory?: readonly BusinessSelection[]
  readonly lastRun?: {
    readonly id: string
    readonly state: BusinessJob['state']
    readonly summary: Readonly<Record<string, unknown>>
  }
}
export interface BusinessSelection {
  readonly userSelection: 'selected'
  readonly trust: 'unverified' | 'catalog-verified' | 'history-only'
  readonly manual: boolean
  readonly fact: BusinessFact
  readonly reason: string
  readonly recommended?: boolean
  readonly comparison?: Pick<CandidateFacts, 'hardMatched' | 'capabilityReasons' | 'specMatch'>
  readonly request?: CandidateRequest | null
  /** 本次提交捕获的自动推荐偏好决定；历史结果不追溯重算。 */
  readonly autoRecommendation?: Readonly<{
    readonly revision: number
    readonly allowed: boolean
    readonly key: string | null
    readonly reason: string
  }>
}
export interface BusinessSource {
  readonly id: string
  readonly name: string
  readonly sha256: string
  readonly format: string
  readonly evidence: Readonly<Record<string, unknown>>
}
export interface BusinessJob {
  readonly id: string
  readonly rowIds: readonly string[]
  readonly state: 'running' | 'completed' | 'partial' | 'failed' | 'cancelled' | 'interrupted'
  readonly summary: Readonly<Record<string, unknown>>
}
export interface BusinessConfirmationIntent {
  readonly rowId: string
  readonly automatic: boolean
  readonly factIdentity: string
  readonly runId: string
}
export interface WorkbenchSnapshot {
  readonly rows: readonly BusinessRow[]
  readonly sources: readonly BusinessSource[]
  readonly jobs: readonly BusinessJob[]
  readonly settings: {
    readonly revision: number
    readonly enabled: ManufacturerConfig
    readonly preferred: readonly ManufacturerId[]
    readonly columns: readonly SelectionColumnKey[]
  }
}
const categories = new Set<PartCategory>([
  'resistor',
  'mlcc',
  'inductor',
  'mcu',
  'dcdc',
  'ldo',
  'charger'
])
const entries = new Set<BusinessEntry>([
  'parse',
  'form',
  'text',
  'smart',
  'bom',
  'manual',
  'import'
])
const object = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)
function id(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !value || value.length > 256)
    throw new Error('session-identity-invalid')
}
function keys(value: Record<string, unknown>, allowed: readonly string[]) {
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    throw new Error('session-field-unsupported')
}
function unique(values: readonly { id: string }[]) {
  const seen = new Set<string>()
  for (const value of values) {
    id(value.id)
    if (seen.has(value.id)) throw new Error('session-identity-conflict')
    seen.add(value.id)
  }
}
/** Validate only current in-memory mutations; this is not a file or restart reader. */
export function validateSessionSnapshot(value: unknown): WorkbenchSnapshot {
  return validateSnapshot(value)
}
function validateSnapshot(
  value: unknown,
  previous?: ReadonlyMap<string, BusinessRow>
): WorkbenchSnapshot {
  if (!object(value)) throw new Error('session-model-invalid')
  keys(value, ['rows', 'sources', 'jobs', 'settings'])
  const settings = value.settings
  if (
    !object(settings) ||
    !Number.isSafeInteger(settings.revision) ||
    Number(settings.revision) < 0 ||
    !object(settings.enabled) ||
    !Array.isArray(settings.preferred) ||
    !Array.isArray(settings.columns)
  )
    throw new Error('session-settings-invalid')
  keys(settings, ['revision', 'enabled', 'preferred', 'columns'])
  const normalized = canonicalizeConfig(settings.enabled)
  if (
    ['resistor', 'mlcc', 'inductor'].some(
      (category) =>
        !equal(
          normalized[category as 'resistor' | 'mlcc' | 'inductor'],
          (settings.enabled as Record<string, unknown>)[category]
        )
    ) ||
    settings.preferred.some((id) => !MANUFACTURER_IDS.includes(id)) ||
    settings.columns.some((key) => !SELECTION_COLUMN_DEFS.some((column) => column.key === key)) ||
    !settings.columns.length
  )
    throw new Error('session-settings-invalid')
  if (!Array.isArray(value.rows) || !Array.isArray(value.sources) || !Array.isArray(value.jobs))
    throw new Error('session-model-invalid')
  if (
    value.rows.length > SESSION_LIMITS.rows ||
    value.sources.length > SESSION_LIMITS.sources ||
    value.jobs.filter((job: BusinessJob) => job.state === 'running').length > SESSION_LIMITS.jobs
  )
    throw new Error('session-limit')
  for (const row of value.rows) {
    // Only a row from the previous immutable document may bypass field validation.
    if (previous && row && previous.get(row.id) === row) continue
    if (
      !object(row) ||
      !entries.has(row.entry as BusinessEntry) ||
      !object(row.source) ||
      !Array.isArray(row.ruleEvidence)
    )
      throw new Error('session-row-invalid')
    keys(row, [
      'id',
      'entry',
      'source',
      'request',
      'ruleEvidence',
      'selection',
      'selectionHistory',
      'lastRun'
    ])
    if (
      row.lastRun !== undefined &&
      (!object(row.lastRun) ||
        typeof row.lastRun.id !== 'string' ||
        !['running', 'completed', 'partial', 'failed', 'cancelled', 'interrupted'].includes(
          String(row.lastRun.state)
        ) ||
        !object(row.lastRun.summary))
    )
      throw new Error('session-run-invalid')
    if (
      row.selectionHistory !== undefined &&
      (!Array.isArray(row.selectionHistory) ||
        row.selectionHistory.length > SELECTION_HISTORY_LIMIT)
    )
      throw new Error('session-selection-history-limit')
    if (
      row.request !== null &&
      (!object(row.request) ||
        !categories.has(row.request.category as PartCategory) ||
        !object(row.request.capability) ||
        !Array.isArray(row.request.textTokens))
    )
      throw new Error('session-request-invalid')
    if (row.selection !== null) {
      const selection = row.selection
      if (
        !object(selection) ||
        !['unverified', 'catalog-verified', 'history-only'].includes(String(selection.trust)) ||
        typeof selection.manual !== 'boolean' ||
        typeof selection.reason !== 'string' ||
        !object(selection.fact)
      )
        throw new Error('session-selection-invalid')
      keys(selection, [
        'userSelection',
        'trust',
        'manual',
        'fact',
        'reason',
        'comparison',
        'recommended',
        'request',
        'autoRecommendation'
      ])
      if (selection.autoRecommendation !== undefined) {
        const preference = selection.autoRecommendation
        if (
          !object(preference) ||
          typeof preference.revision !== 'number' ||
          typeof preference.allowed !== 'boolean' ||
          (preference.key !== null && typeof preference.key !== 'string') ||
          typeof preference.reason !== 'string'
        )
          throw new Error('session-selection-invalid')
      }
      const fact = selection.fact
      if (
        typeof fact.identity !== 'string' ||
        ![
          'catalog-local',
          'bundled-unverified',
          'rule-generated',
          'rule-parsed',
          'manual-unverified',
          'history-only'
        ].includes(String(fact.source)) ||
        !['supported', 'opaque'].includes(String(fact.parameterSupport)) ||
        !object(fact.entry) ||
        !object(fact.evidence)
      )
        throw new Error('session-fact-invalid')
      if (
        typeof fact.entry.partNumber !== 'string' ||
        typeof fact.entry.manufacturer !== 'string' ||
        !categories.has(fact.entry.category as PartCategory)
      )
        throw new Error('session-fact-invalid')
      if (
        selection.trust === 'catalog-verified' &&
        (fact.parameterSupport !== 'supported' ||
          !hasVerifiedLocalCatalogFact(fact as unknown as BusinessFact) ||
          !object(selection.comparison) ||
          selection.comparison.hardMatched !== true ||
          !Array.isArray(selection.comparison.capabilityReasons) ||
          selection.comparison.capabilityReasons.length !== 0)
      )
        throw new Error('session-catalog-verification-required')
    }
  }
  unique(value.rows)
  for (const source of value.sources) {
    if (
      !object(source) ||
      typeof source.name !== 'string' ||
      typeof source.format !== 'string' ||
      typeof source.sha256 !== 'string' ||
      !/^([a-f0-9]{64})$/.test(source.sha256) ||
      !object(source.evidence)
    )
      throw new Error('session-source-invalid')
    keys(source, ['id', 'name', 'sha256', 'format', 'evidence'])
  }
  unique(value.sources)
  const rowIds = new Set(value.rows.map((row) => row.id))
  for (const job of value.jobs) {
    if (
      !object(job) ||
      !Array.isArray(job.rowIds) ||
      job.rowIds.some((rowId) => !rowIds.has(rowId)) ||
      !['running', 'completed', 'partial', 'failed', 'cancelled', 'interrupted'].includes(
        String(job.state)
      ) ||
      !object(job.summary)
    )
      throw new Error('session-job-invalid')
    keys(job, ['id', 'rowIds', 'state', 'summary'])
  }
  unique(value.jobs)
  return immutableSessionValue(value) as unknown as WorkbenchSnapshot
}

// Cache only values cloned and frozen here. Shared immutable branches are checked once;
// newly supplied values still pass the complete JSON boundary and exact UTF-8 budget.
const immutableValues = new WeakMap<object, { value: unknown; bytes: number }>()
function immutableSessionValue(value: unknown): unknown {
  const result = cloneSessionValue(value)
  if (result.bytes > SESSION_LIMITS.bytes) throw new Error('session-limit')
  return result.value
}
/** Omit absent optional object fields on application input only. Untrusted snapshots remain strict. */
export function snapshot<T>(value: T): T {
  return cloneSessionValue(value, new WeakSet(), true).value as T
}
function cloneSessionValue(
  item: unknown,
  ancestors = new WeakSet<object>(),
  omitAbsent = false
): { value: unknown; bytes: number } {
  if (item === null) return { value: null, bytes: 4 }
  if (typeof item === 'string') return { value: item, bytes: stringBytes(item) }
  if (typeof item === 'boolean') return { value: item, bytes: item ? 4 : 5 }
  if (typeof item === 'number' && Number.isFinite(item))
    return { value: item, bytes: String(item).length }
  if (typeof item !== 'object' || !item) throw new Error('session-value-invalid')
  const cached = immutableValues.get(item)
  if (cached) return cached
  if (!Array.isArray(item) && ![Object.prototype, null].includes(Object.getPrototypeOf(item)))
    throw new Error('session-value-invalid')
  if (ancestors.has(item)) throw new Error('session-value-invalid')
  ancestors.add(item)
  const entries = Object.entries(item).filter(
    ([, child]) => !omitAbsent || Array.isArray(item) || child !== undefined
  )
  if (
    Array.isArray(item) &&
    (entries.length !== item.length || entries.some(([key], index) => key !== String(index)))
  )
    throw new Error('session-value-invalid')
  const value: unknown[] | Record<string, unknown> = Array.isArray(item) ? [] : {}
  let bytes = 2
  for (const [key, child] of entries) {
    if (['__proto__', 'constructor', 'prototype'].includes(key))
      throw new Error('session-value-invalid')
    const cloned = cloneSessionValue(child, ancestors, omitAbsent)
    if (Array.isArray(value)) value.push(cloned.value)
    else value[key] = cloned.value
    bytes += cloned.bytes + (Array.isArray(value) ? 0 : stringBytes(key) + 1)
  }
  bytes += Math.max(0, entries.length - 1)
  if (bytes > SESSION_LIMITS.bytes) throw new Error('session-limit')
  ancestors.delete(item)
  Object.freeze(value)
  const result = { value, bytes }
  immutableValues.set(value, result)
  return result
}

export function emptyWorkbenchSnapshot(): WorkbenchSnapshot {
  return validateSessionSnapshot({
    rows: [],
    sources: [],
    jobs: [],
    settings: {
      revision: 0,
      enabled: defaultManufacturerConfig(),
      preferred: [],
      columns: defaultColumnSelection()
    }
  })
}

const rowIndexes = new WeakMap<WorkbenchSnapshot['rows'], ReadonlyMap<string, BusinessRow>>()
function indexRows(rows: WorkbenchSnapshot['rows']): ReadonlyMap<string, BusinessRow> {
  let index = rowIndexes.get(rows)
  if (!index) {
    index = new Map(rows.map((row) => [row.id, row]))
    rowIndexes.set(rows, index)
  }
  return index
}

interface ActiveRunIndex {
  readonly ids: ReadonlySet<string>
  readonly jobs: readonly BusinessJob[]
}
const activeRunIndexes = new WeakMap<WorkbenchSnapshot['jobs'], ActiveRunIndex>()
const rowMemberships = new WeakMap<BusinessJob['rowIds'], ReadonlySet<string>>()
function indexActiveRuns(jobs: WorkbenchSnapshot['jobs']): ActiveRunIndex {
  let cached = activeRunIndexes.get(jobs)
  if (!cached) {
    const active = jobs.filter((job) => job.state === 'running')
    cached = { ids: new Set(active.map((job) => job.id)), jobs: active }
    activeRunIndexes.set(jobs, cached)
  }
  return cached
}
function members(job: BusinessJob): ReadonlySet<string> {
  let set = rowMemberships.get(job.rowIds)
  if (!set) {
    set = new Set(job.rowIds)
    rowMemberships.set(job.rowIds, set)
  }
  return set
}

/** Application-lifetime memory owner. No repository, restore, save queue, or disk format. */
export class WorkbenchSession {
  private document = emptyWorkbenchSnapshot()
  private generation = 0
  private revision = 0
  private closed = false
  private readonly listeners = new Set<() => void>()
  readonly cancellations = new Map<string, () => void>()
  readonly id = crypto.randomUUID()
  constructor(
    private readonly settings: () => WorkbenchSnapshot['settings'] = () => this.document.settings
  ) {}
  get generationToken(): number {
    return this.generation
  }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private notify(): void {
    queueMicrotask(() => {
      for (const listener of this.listeners) listener()
    })
  }
  get current(): WorkbenchSnapshot {
    const settings = immutableSessionValue(this.settings()) as WorkbenchSnapshot['settings']
    return Object.freeze({ ...this.document, settings })
  }
  /** Derived from immutable published arrays; never stored or serialized. */
  row(rowId: string, snapshot = this.document): BusinessRow | undefined {
    return indexRows(snapshot.rows).get(rowId)
  }
  runningJobs(rowId: string, snapshot = this.document): readonly BusinessJob[] {
    return indexActiveRuns(snapshot.jobs).jobs.filter((job) => members(job).has(rowId))
  }
  hasRunningRows(rowIds: ReadonlySet<string>, snapshot = this.document): boolean {
    for (const job of indexActiveRuns(snapshot.jobs).jobs) {
      if (rowIds.size < job.rowIds.length) {
        const set = members(job)
        for (const id of rowIds) if (set.has(id)) return true
      } else if (job.rowIds.some((id) => rowIds.has(id))) return true
    }
    return false
  }
  isRunning(runId: string, snapshot = this.document): boolean {
    return indexActiveRuns(snapshot.jobs).ids.has(runId)
  }
  async update(change: (document: WorkbenchSnapshot) => WorkbenchSnapshot): Promise<void> {
    if (this.closed) throw new Error('session-closed')
    const current = this.current
    const proposed = change(current)
    const terminal = proposed.jobs
      .filter((job) => job.state !== 'running')
      .slice(-SESSION_LIMITS.jobs)
    const retained = new Set(terminal)
    const changed =
      proposed.jobs.length >
      terminal.length + proposed.jobs.filter((job) => job.state === 'running').length
        ? {
            ...proposed,
            jobs: proposed.jobs.filter((job) => job.state === 'running' || retained.has(job))
          }
        : proposed
    if (changed === current) return
    // Only the checked application path can publish a verified selection or append its history.
    const previousRows = indexRows(current.rows)
    for (const row of changed.rows) {
      const old = previousRows.get(row.id)
      if (row === old) continue
      if (row.selection?.trust === 'catalog-verified' && !equal(row.selection, old?.selection))
        throw new Error('session-catalog-selection-required')
      for (const historical of row.selectionHistory ?? []) {
        if (
          ![old?.selection, ...(old?.selectionHistory ?? [])].some((item) =>
            equal(item, historical)
          )
        )
          throw new Error('session-history-evidence-mismatch')
      }
    }
    this.document = validateSnapshot(changed, previousRows)
    this.revision++
    this.notify()
  }
  /** Publish a run-bound Catalog selection without asserting a signature or native receipt. */
  async applyVerified(
    intent: BusinessConfirmationIntent,
    candidate?: BusinessSelection,
    beforePublish?: () => void
  ): Promise<void> {
    await this.publishVerified([{ intent, candidate }], false, beforePublish)
  }

  /** Atomic group publication. Empty targets only; never upgrades a draft or replaces a selection. */
  async applyVerifiedGroup(
    entries: readonly { intent: BusinessConfirmationIntent; candidate: BusinessSelection }[],
    beforePublish: () => void
  ): Promise<ReadonlyMap<string, BusinessSelection>> {
    return this.publishVerified(entries, true, beforePublish)
  }

  private async publishVerified(
    entries: readonly { intent: BusinessConfirmationIntent; candidate?: BusinessSelection }[],
    requireEmpty: boolean,
    beforePublish?: () => void
  ): Promise<ReadonlyMap<string, BusinessSelection>> {
    if (this.closed) throw new Error('session-closed')
    if (!entries.length || entries.length > SESSION_LIMITS.rows)
      throw new Error('batch-identities-invalid')
    const payload = this.current
    const targets = new Map<string, BusinessRow>()
    for (const { intent, candidate } of entries) {
      const row = this.row(intent.rowId, payload)
      const selection = candidate ?? row?.selection
      if (
        !row ||
        targets.has(intent.rowId) ||
        (requireEmpty && row.selection) ||
        !selection ||
        selection.fact.identity !== intent.factIdentity ||
        row.lastRun?.id !== intent.runId
      )
        throw new Error('session-selection-superseded')
      if (row.lastRun.state !== 'completed' || row.lastRun.summary.complete !== true)
        throw new Error('session-selection-incomplete')
      const history =
        candidate && row.selection?.trust === 'catalog-verified'
          ? [...(row.selectionHistory ?? []), row.selection]
          : row.selectionHistory
      if (history && history.length > SELECTION_HISTORY_LIMIT)
        throw new Error('selection-history-limit')
      targets.set(row.id, {
        ...row,
        ...(history ? { selectionHistory: history } : {}),
        selection: { ...selection, trust: 'catalog-verified', manual: !intent.automatic }
      })
    }
    const generation = this.generation,
      revision = this.revision
    await Promise.resolve()
    if (
      this.closed ||
      generation !== this.generation ||
      revision !== this.revision ||
      !equal(this.current.settings, payload.settings)
    )
      throw new Error('session-selection-superseded')
    beforePublish?.()
    if (
      this.closed ||
      generation !== this.generation ||
      revision !== this.revision ||
      !equal(this.current.settings, payload.settings)
    )
      throw new Error('session-selection-superseded')
    this.document = validateSnapshot(
      {
        ...payload,
        rows: payload.rows.map((row) => targets.get(row.id) ?? row)
      },
      indexRows(payload.rows)
    )
    const published = new Map<string, BusinessSelection>()
    for (const id of targets.keys()) {
      const selection = this.row(id)?.selection
      if (!selection) throw new Error('session-selection-superseded')
      published.set(id, selection)
    }
    this.revision++
    this.notify()
    return published
  }
  dispose(): void {
    this.listeners.clear()
    this.closed = true
    this.generation++
    for (const cancel of this.cancellations.values()) cancel()
    this.cancellations.clear()
  }
  async clear(): Promise<void> {
    this.generation++
    this.revision++
    for (const cancel of this.cancellations.values()) cancel()
    this.cancellations.clear()
    this.document = emptyWorkbenchSnapshot()
    this.notify()
  }
}
