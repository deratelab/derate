import { isSpreadsheetFileFormat, rejectLegacyXls, type SpreadsheetFileFormat } from './format'
import type { FileFormat, ImportedSheet, ImportLayout } from './parser'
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
export class FileService {
  private active: AbortController | null = null
  constructor(private readonly native: ImportPort) {}
  cancel(): void {
    this.active?.abort()
  }
  async choose(
    signal?: AbortSignal,
    layout?: ImportLayout,
    allowTsv = false
  ): Promise<{ artifact: Omit<NativeImportArtifact, 'bytes'>; sheet: ImportedSheet } | null> {
    return this.guard(async (active) => {
      const token = await this.native.choose(allowTsv)
      if (token === null) return null
      return this.parseToken(token, active, layout)
    }, signal)
  }
  async consume(
    token: string,
    signal?: AbortSignal,
    layout?: ImportLayout
  ): Promise<{ artifact: Omit<NativeImportArtifact, 'bytes'>; sheet: ImportedSheet }> {
    return this.guard((active) => this.parseToken(token, active, layout), signal)
  }
  private async parseToken(token: string, signal: AbortSignal, layout?: ImportLayout) {
    if (signal.aborted) throw new Error('cancelled')
    const artifact = await this.native.consume(token, signal)
    if (signal.aborted) throw new Error('cancelled')
    rejectLegacyXls(artifact.bytes, artifact.format, artifact.name)
    if (!isSpreadsheetFileFormat(artifact.format)) throw new Error('file-format-unsupported')
    const bytes = artifact.bytes.slice()
    const sheet = await this.run<ImportedSheet>(
      { operation: 'parse', format: artifact.format, bytes: bytes.buffer, layout },
      signal,
      [bytes.buffer]
    )
    return {
      artifact: { name: artifact.name, format: artifact.format, sha256: artifact.sha256 },
      sheet
    }
  }
  export(
    header: readonly string[],
    rows: readonly (readonly string[])[],
    format: FileFormat,
    signal?: AbortSignal
  ) {
    return this.guard(
      (active) =>
        this.run<{ bytes: Uint8Array; diagnostics: readonly string[] }>(
          { operation: 'export', header, rows, format },
          active
        ),
      signal
    )
  }
  private async guard<T>(
    action: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    if (this.active) throw new Error('file-job-active')
    const active = new AbortController()
    this.active = active
    const abort = () => active.abort()
    signal?.addEventListener('abort', abort, { once: true })
    try {
      if (signal?.aborted) active.abort()
      if (active.signal.aborted) throw new Error('cancelled')
      return await action(active.signal)
    } finally {
      signal?.removeEventListener('abort', abort)
      this.active = null
    }
  }
  private run<T>(
    request: Record<string, unknown>,
    signal?: AbortSignal,
    transfer: Transferable[] = []
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('cancelled'))
        return
      }
      const worker = new Worker(new URL('./entry.ts', import.meta.url), { type: 'module' })
      const finish = (error?: Error, result?: T) => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        worker.terminate()
        error ? reject(error) : resolve(result as T)
      }
      const abort = () => finish(new Error('cancelled'))
      const timer = setTimeout(() => finish(new Error('file-timeout')), 15_000)
      signal?.addEventListener('abort', abort, { once: true })
      worker.onerror = () => finish(new Error('file-worker-failed'))
      worker.onmessage = (event) => {
        const reply = event.data
        if (reply?.protocol !== 1) {
          finish(new Error('file-protocol-invalid'))
          return
        }
        finish(reply.ok ? undefined : new Error(reply.error), reply.result)
      }
      worker.postMessage({ protocol: 1, ...request }, transfer)
    })
  }
}
