/** BOM import supports XLSX/CSV and explicitly selected TSV. */
export type SpreadsheetFileFormat = 'xlsx' | 'csv' | 'tsv'

/** Maximum file payload bytes, excluding binary frame metadata and header. */
export const MAX_FILE_BYTES = 24 * 1024 * 1024

export const XLS_UNSUPPORTED = 'file-xls-unsupported'

export function isSpreadsheetFileFormat(format: unknown): format is SpreadsheetFileFormat {
  return format === 'xlsx' || format === 'csv' || format === 'tsv'
}

export function rejectLegacyXls(bytes: Uint8Array, format?: unknown, filename?: string): void {
  // Older Excel workbooks are normally OLE compound files. Also recognize raw BIFF BOF
  // used by older producers without interpreting a workbook or falling back to text.
  const compound = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every(
    (byte, offset) => bytes[offset] === byte
  )
  const biff =
    bytes.length >= 8 &&
    bytes[0] === 0x09 &&
    ((bytes[1] === 0 && bytes[2] === 4) ||
      (bytes[1] === 2 && bytes[2] === 6) ||
      (bytes[1] === 4 && bytes[2] === 6) ||
      (bytes[1] === 8 && (bytes[2] === 8 || bytes[2] === 16))) &&
    bytes[3] === 0
  if (format === 'xls' || (filename && /\.xls$/i.test(filename)) || compound || biff) {
    throw new Error(XLS_UNSUPPORTED)
  }
}

export function formatSpreadsheetError(message: string): string {
  if (message === XLS_UNSUPPORTED || message === `Error: ${XLS_UNSUPPORTED}`) {
    return '不支持旧版 .xls 文件，请先转存为 .xlsx 或 .csv。'
  }
  return message
}

export interface NativeImportArtifact {
  readonly name: string
  readonly format: SpreadsheetFileFormat
  readonly sha256: string
  readonly bytes: Uint8Array
}
/** An artifact is obtained only through the native grant port, never a frontend path. */
export interface ImportPort {
  choose(allowTsv?: boolean): Promise<string | null>
  consume(token: string, signal?: AbortSignal): Promise<NativeImportArtifact>
}
