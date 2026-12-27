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
    self.postMessage({ protocol: 1, ok: true, result })
  } catch (error) {
    self.postMessage({
      protocol: 1,
      ok: false,
      error: error instanceof Error ? error.message : 'file-failed'
    })
  }
}
