import { parseImport, exportTable, type FileFormat, type ImportLayout } from './parser'
self.onmessage = async (event: MessageEvent) => {
  const request = event.data
  try {
    if (request?.protocol !== 1) throw new Error('file-protocol-invalid')
    const result =
      request.operation === 'parse'
        ? await parseImport(
            new Uint8Array(request.bytes),
            request.format as FileFormat,
            request.layout as ImportLayout | undefined
          )
        : request.operation === 'export'
          ? await exportTable(request.header, request.rows, request.format as FileFormat)
          : null
    if (!result) throw new Error('file-operation-invalid')
    // Export bytes have no remaining owner in this one-shot worker.
    const transfer = 'bytes' in result ? [result.bytes.buffer] : []
    self.postMessage({ protocol: 1, ok: true, result }, { transfer })
  } catch (error) {
    self.postMessage({
      protocol: 1,
      ok: false,
      error: error instanceof Error ? error.message : 'file-failed'
    })
  }
}
