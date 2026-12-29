import { MAX_FILE_BYTES } from '@/shared/spreadsheet'

const MAX_META = 8192
const magic = [80, 66, 70, 49]
export function encodeFileFrame(
  metadata: Readonly<Record<string, unknown>>,
  bytes: Uint8Array
): Uint8Array {
  const meta = new TextEncoder().encode(JSON.stringify(metadata))
  if (meta.byteLength > MAX_META || bytes.byteLength > MAX_FILE_BYTES)
    throw new Error('file-frame-limit')
  const frame = new Uint8Array(8 + meta.byteLength + bytes.byteLength)
  frame.set(magic)
  new DataView(frame.buffer).setUint32(4, meta.byteLength, true)
  frame.set(meta, 8)
  frame.set(bytes, 8 + meta.byteLength)
  return frame
}
export function decodeFileFrame(buffer: ArrayBuffer): {
  metadata: Readonly<Record<string, unknown>>
  bytes: Uint8Array
} {
  const frame = new Uint8Array(buffer)
  if (
    frame.byteLength < 8 ||
    frame.byteLength > MAX_FILE_BYTES + MAX_META + 8 ||
    magic.some((value, index) => frame[index] !== value)
  )
    throw new Error('file-frame-invalid')
  const length = new DataView(buffer).getUint32(4, true)
  if (
    length > MAX_META ||
    8 + length > frame.byteLength ||
    frame.byteLength - 8 - length > MAX_FILE_BYTES
  )
    throw new Error('file-frame-limit')
  const metadata: unknown = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(frame.subarray(8, 8 + length))
  )
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata))
    throw new Error('file-metadata-invalid')
  return {
    metadata: metadata as Readonly<Record<string, unknown>>,
    bytes: frame.subarray(8 + length)
  }
}
