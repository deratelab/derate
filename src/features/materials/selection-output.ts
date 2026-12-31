import { comparisonMatchState, inductorDcrWarning } from '@/domain/part-number'
import { partDescription } from './part-number/part-summary'
import { partToRow } from './part-number/selection-row'
import { resolveBomFieldRole } from './part-number/bom-field-roles'
import { SELECTION_COLUMN_DEFS, resolveEffectiveColumnKeys } from './part-number/selection-columns'
import type {
  BusinessRow,
  BusinessSelection,
  BusinessEntry,
  WorkbenchSnapshot
} from './workbench-session'
import type { SourceCell } from './files/parser'
import { edaColumnRole, type AuditedEdaRow } from './files/eda-bom'

/** Preserve the actual accepted column role, including manually mapped headers. */
export function selectionSourceField(
  row: BusinessRow,
  role: ReturnType<typeof resolveBomFieldRole>
): string {
  const cells = (Array.isArray(row.source.cells) ? row.source.cells : []) as readonly SourceCell[]
  const roles = row.source.columnRoles as AuditedEdaRow['columnRoles'] | undefined
  const preset = (row.source.eda as AuditedEdaRow | undefined)?.preset
  return cells
    .filter((cell) => (roles?.[cell.column] ?? edaColumnRole(cell.name, preset)) === role)
    .map((cell) => cell.display)
    .join(' ')
}

/** Resolve original row text across text, form, and structured CSV/XLSX imports. */
export function selectionSourceRaw(row: BusinessRow): string {
  if (typeof row.source.originalRaw === 'string') return row.source.originalRaw
  const input = row.source.input as
    | {
        kind?: string
        text?: string
        partNumber?: string
        input?: {
          text?: string
          fields?: { raw?: string } | readonly { name: string; value: string }[]
        }
      }
    | undefined
  const fields = input?.input?.fields
  const fieldRaw = fields && !Array.isArray(fields) && 'raw' in fields ? fields.raw : undefined
  const explicit =
    input?.text ??
    input?.partNumber ??
    input?.input?.text ??
    fieldRaw ??
    selectionSourceField(row, 'description')
  if (explicit) return explicit
  if (Array.isArray(row.source.cells) && row.source.cells.length) {
    return (row.source.cells as readonly SourceCell[])
      .map((cell) =>
        cell && typeof cell === 'object' && 'display' in cell ? String(cell.display) : ''
      )
      .filter((text) => text.trim().length > 0)
      .join('\t')
  }
  return ''
}
/** Whether a row selection is an inline BOM automatic unverified draft (not yet adopted into Selection Results). */
export function isAutomaticBomDraft(
  selection: BusinessSelection | null | undefined
): selection is BusinessSelection {
  return Boolean(selection && selection.trust === 'unverified' && selection.manual === false)
}

/** Whether a row selection is included in Selection Results, badge count, copy, and export. */
export function isActiveSelectionResult(
  selection: BusinessSelection | null | undefined
): selection is BusinessSelection {
  return Boolean(selection && !isAutomaticBomDraft(selection))
}

export function businessSelectionOutput(
  document: WorkbenchSnapshot,
  displayRowIds?: ReadonlySet<string>
) {
  const selections = document.rows.filter((row) => isActiveSelectionResult(row.selection))
  const keys = resolveEffectiveColumnKeys(
    document.settings.columns,
    selections.some((row) => typeof row.source.rowNumber === 'number')
  ).filter((key) => key !== 'actions')
  const headers = keys.map(
    (key) => SELECTION_COLUMN_DEFS.find((column) => column.key === key)!.label
  )
  const rows = selections.flatMap((row, index) => {
    if (displayRowIds && !displayRowIds.has(row.id)) return []
    const selection = row.selection!
    const entry = selection.fact.entry
    const sourceValue = (role: ReturnType<typeof resolveBomFieldRole>) =>
      selectionSourceField(row, role)
    const raw = selectionSourceRaw(row)
    const values = partToRow({
      category: entry.category,
      partNumber: entry.partNumber,
      manufacturer: entry.manufacturer,
      spec: Object.entries(entry.specs).map(([name, value]) => ({ name, value })),
      specMatchScore: selection.comparison?.specMatch?.score ?? null,
      recommended: selection.recommended === true,
      source:
        row.entry === 'bom' || row.entry === 'import'
          ? 'bom'
          : row.entry === 'parse' || row.entry === 'manual'
            ? 'parse'
            : 'match',
      raw,
      remark: sourceValue('remark') || selection.reason
    })
    const projected: Record<string, string> = {
      rowNumber: String(index + 1),
      category: values['类别'],
      partNumber: values['料号'],
      manufacturer: values['厂商'],
      spec: values['规格'],
      score: values['匹配度'],
      recommended: values['推荐'],
      source: (() => {
        const labels = selectionLabels(selection, row.entry)
        return `${labels.source} · ${labels.match} · ${labels.userSelection} · ${labels.trust}（入口：${labels.input}）`
      })(),
      raw: values['原始描述'],
      remark: values['备注'],
      qty: sourceValue('quantity'),
      partDescription: partDescription(
        entry,
        selection.trust === 'history-only' ? 'history-only' : selection.fact.source
      ),
      bomSourceRow: typeof row.source.rowNumber === 'number' ? String(row.source.rowNumber) : ''
    }
    if (
      selection.trust === 'history-only' &&
      row.source.originalExportRow &&
      typeof row.source.originalExportRow === 'object'
    ) {
      const original = row.source.originalExportRow as Readonly<Record<string, string>>
      const historicalLabels: Record<string, string> = {
        category: '类别',
        partNumber: '料号',
        manufacturer: '厂商',
        score: '匹配度',
        recommended: '推荐',
        source: '来源',
        raw: '原始描述',
        remark: '备注',
        qty: '数量',
        partDescription: '料号描述',
        bomSourceRow: '来源行号'
      }
      for (const [key, label] of Object.entries(historicalLabels))
        if (original[label] !== undefined) projected[key] = original[label]
      if (original['结构规格'] !== undefined || original['规格'] !== undefined)
        projected.spec = original['结构规格'] ?? original['规格']
    }
    const warning = inductorDcrWarning(entry, selection.fact.evidence.invalidDcr === true)
    const warningText =
      warning === 'zero-dcr'
        ? '器件库记录的直流电阻为 0 Ω，请核对原厂资料及测量条件。'
        : warning === 'invalid-dcr'
          ? '器件库直流电阻数据无效，请核对原厂资料。'
          : ''
    if (warningText && !projected.remark.includes(warningText))
      projected.remark = [projected.remark, warningText].filter(Boolean).join('；')
    return [keys.map((key) => projected[key] ?? '')]
  })
  return { headers, rows }
}

/** Shared labels retain entry, actual data source, match, user choice and trust as separate facts. */
export function selectionLabels(selection: BusinessSelection, entry: BusinessEntry) {
  const source = {
    'catalog-local': '本地 Catalog 1.0',
    'rule-parsed': '规则解析',
    'rule-generated': '规则生成',
    'manual-unverified': '人工录入',
    'history-only': '文件导入',
    'bundled-unverified': '离线参考'
  }[selection.fact.source]
  const trust =
    selection.trust === 'catalog-verified'
      ? '已核验选用'
      : selection.trust === 'history-only'
        ? '历史记录，未核验'
        : '未核验'
  const match = {
    'not-evaluated': '未评估',
    compatible: '兼容',
    reference: '参考'
  }[comparisonMatchState(selection.comparison)]
  const input = {
    parse: '解析',
    form: '规格',
    text: '描述',
    smart: 'Smart',
    bom: 'BOM',
    manual: '人工',
    import: '文件'
  }[entry]
  return { userSelection: '已选用', source, match, trust, input }
}
