/**
 * Raw Evidence Manifest（G01）。
 *
 * 冻结口径：raw fixture 保持只读；manifest 必须可复核**行数**与**内容指纹**。
 *
 * 本模块只做两件事：
 * 1. 声明 5 个 raw evidence 文件的期望指纹（SHA256）、字节数与记录数；
 * 2. 观测磁盘实际值并与声明比对（不一致即失败，不自动修正）。
 *
 * 不写入、不规范化、不合并任何 raw 文件；`generated case` 也不写回这里。
 */
import { createHash } from 'crypto'
import { readEvidenceFile } from '../../../tools/part-number-series-import/evidence-paths'

/** raw evidence 角色（订正记录与普通 raw 数据分开登记） */
export type RawEvidenceRole = 'raw_evidence' | 'correction_record'

/** manifest 条目 */
export interface RawEvidenceEntry {
  source: string
  /** 相对 `frontend-tauri` 的路径 */
  file: string
  format: 'json' | 'csv'
  role: RawEvidenceRole
  /** 期望内容指纹（SHA256，大写十六进制） */
  sha256: string
  /** 期望字节数 */
  bytes: number
  /** 期望记录数（JSON 为数组元素数；CSV 为表头之外的非空行数） */
  records: number
  readOnly: true
}

/**
 * 只读 raw evidence manifest（冻结声明）。
 * 任一字段与实际不符 → `verifyRawManifest()` 报告 issue（测试失败），不做任何写入或修正。
 */
export const RAW_EVIDENCE_MANIFEST: ReadonlyArray<RawEvidenceEntry> = [
  {
    source: 'gaintOhm.json',
    file: 'tests/fixtures/part-number/gaintOhm.json',
    format: 'json',
    role: 'raw_evidence',
    sha256: 'C734B216CAF1B48F971B206C31C3578783E697B5FCE134ACECA92973931F63E2',
    bytes: 68830,
    records: 740,
    readOnly: true
  },
  {
    source: 'other.json',
    file: 'tests/fixtures/part-number/other.json',
    format: 'json',
    role: 'raw_evidence',
    sha256: '0F903294A2FE0748F1A01D18D2B2F3BB7CA264CB2E296D9D4E1ADF47456EFC65',
    bytes: 119748,
    records: 1422,
    readOnly: true
  },
  {
    source: 'gaintOhm.csv',
    file: 'tests/fixtures/part-number/gaintOhm.csv',
    format: 'csv',
    role: 'raw_evidence',
    sha256: '0611127A601747B609ADCEC1C9E0478B9269F0C463D38912ED63E78DEC18754B',
    bytes: 91240,
    records: 1764,
    readOnly: true
  },
  {
    source: 'ag_codes.json',
    file: 'tests/fixtures/part-number/ag_codes.json',
    format: 'json',
    role: 'raw_evidence',
    sha256: 'C99F0F21669FFE8D10CCE0AA4517D67D7D3A8660D4E789885F69EB80BDF9E079',
    bytes: 1137,
    records: 10,
    readOnly: true
  },
  {
    source: 'bclass_regen.json',
    file: 'tests/fixtures/part-number/bclass_regen.json',
    format: 'json',
    role: 'correction_record',
    sha256: '9BAFA739901D0485CEDACE2E873569EFEFD693DB3BA0DA785729D397A2927CF9',
    bytes: 7223,
    records: 56,
    readOnly: true
  }
]

/** 观测结果 */
export interface RawEvidenceObservation {
  source: string
  sha256: string
  bytes: number
  records: number
}

/** 统计记录数（不修改文件；JSON 计数组元素，CSV 计表头外非空行） */
function countRecordsOf(entry: RawEvidenceEntry, text: string): number {
  if (entry.format === 'json') {
    const parsed: unknown = JSON.parse(text)
    return Array.isArray(parsed) ? parsed.length : 0
  }
  return text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0).length - 1
}

/** 观测单个文件的指纹/字节/记录数 */
export function observeRawEvidenceEntry(entry: RawEvidenceEntry): RawEvidenceObservation {
  const buffer = readEvidenceFile(entry.file)
  return {
    source: entry.source,
    sha256: createHash('sha256').update(buffer).digest('hex').toUpperCase(),
    bytes: buffer.byteLength,
    records: countRecordsOf(entry, buffer.toString('utf8'))
  }
}

/** 观测全部 raw evidence */
export function observeRawEvidence(): RawEvidenceObservation[] {
  return RAW_EVIDENCE_MANIFEST.map((entry) => observeRawEvidenceEntry(entry))
}

/** manifest 校验结果 */
export interface RawManifestVerification {
  ok: boolean
  issues: string[]
  observed: RawEvidenceObservation[]
  totalRecords: number
  /** 全部 raw evidence 合并指纹（顺序固定，用于整体漂移检测） */
  manifestFingerprint: string
}

/** 逐项校验宣言与实际是否一致（只读；不一致只报告 issue） */
export function verifyRawManifest(): RawManifestVerification {
  const issues: string[] = []
  const observed: RawEvidenceObservation[] = []

  for (const entry of RAW_EVIDENCE_MANIFEST) {
    const actual = observeRawEvidenceEntry(entry)
    observed.push(actual)
    if (actual.sha256 !== entry.sha256) {
      issues.push(`${entry.source}: 内容指纹不一致（期望 ${entry.sha256}，实际 ${actual.sha256}）`)
    }
    if (actual.bytes !== entry.bytes) {
      issues.push(`${entry.source}: 字节数不一致（期望 ${entry.bytes}，实际 ${actual.bytes}）`)
    }
    if (actual.records !== entry.records) {
      issues.push(`${entry.source}: 记录数不一致（期望 ${entry.records}，实际 ${actual.records}）`)
    }
  }

  const manifestFingerprint = createHash('sha256')
    .update(observed.map((item) => `${item.source}:${item.sha256}:${item.records}`).join('\n'))
    .digest('hex')
    .toUpperCase()

  return {
    ok: issues.length === 0,
    issues,
    observed,
    totalRecords: observed.reduce((sum, item) => sum + item.records, 0),
    manifestFingerprint
  }
}

/** raw evidence 与订正记录分开统计 */
export function manifestRoleTotals(): { rawEvidence: number; correctionRecord: number } {
  let rawEvidence = 0
  let correctionRecord = 0
  for (const entry of RAW_EVIDENCE_MANIFEST) {
    if (entry.role === 'correction_record') correctionRecord += entry.records
    else rawEvidence += entry.records
  }
  return { rawEvidence, correctionRecord }
}
