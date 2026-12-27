import { invoke } from '@tauri-apps/api/core'
import type { ImportPort, NativeImportArtifact } from '@/features/materials/files/client'
import { decodeFileFrame, encodeFileFrame } from '@/features/materials/files/frame'
import { isSpreadsheetFileFormat, rejectLegacyXls } from '@/features/materials/files/format'
export const businessImportPort: ImportPort = {
  choose: (allowTsv) => invoke<string | null>('material_file_choose', { allowTsv }),
  async consume(token, signal) {
    const jobId = crypto.randomUUID()
    const cancel = () => {
      void invoke('material_file_cancel', { jobId })
    }
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      const { metadata, bytes } = decodeFileFrame(
        await invoke<ArrayBuffer>('material_file_consume', { token, jobId })
      )
      rejectLegacyXls(
        bytes,
        metadata.format,
        typeof metadata.name === 'string' ? metadata.name : undefined
      )
      if (
        typeof metadata.name !== 'string' ||
        typeof metadata.sha256 !== 'string' ||
        !/^([a-f0-9]{64})$/.test(metadata.sha256) ||
        !isSpreadsheetFileFormat(metadata.format)
      )
        throw new Error('file-metadata-invalid')
      return {
        name: metadata.name,
        format: metadata.format,
        sha256: metadata.sha256,
        bytes
      } satisfies NativeImportArtifact
    } finally {
      signal?.removeEventListener('abort', cancel)
    }
  }
}
export function saveBusinessExport(name: string, bytes: Uint8Array): Promise<boolean> {
  return invoke<boolean>('material_file_export', encodeFileFrame({ name }, bytes))
}
