import { dispatchBusiness, businessErrorCode } from './dispatcher'

const MAX_BYTES = 256 * 1024
const TIMEOUT_MS = 5000
function fail(code: string): never { throw new Error(code) }
const codes: Readonly<Record<string, number>> = {
  'invalid-input': 2, 'unsupported-command': 2, 'limit-exceeded': 3, timeout: 3, cancelled: 130
}
function error(code: string): void {
  process.stdout.write(JSON.stringify({ ok: false, error: { code } }) + '\n')
  process.exitCode = codes[code] ?? 1
}
async function main() {
  if (process.argv.length > 2) { error('invalid-input'); return }
  const signal = { aborted: false }
  process.on('SIGINT', () => { signal.aborted = true; process.stdin.destroy() })
  process.on('SIGTERM', () => { signal.aborted = true; process.stdin.destroy() })
  const chunks: Buffer[] = []
  let bytes = 0
  const timer = setTimeout(() => process.stdin.destroy(new Error('timeout')), TIMEOUT_MS)
  try {
    for await (const chunk of process.stdin) {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      bytes += data.length
      if (bytes > MAX_BYTES) fail('limit-exceeded')
      chunks.push(data)
    }
    if (signal.aborted) fail('cancelled')
    clearTimeout(timer)
    let input: unknown
    try { input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))) }
    catch { fail('invalid-input') }
    const value = await dispatchBusiness(input, { deadline: performance.now() + TIMEOUT_MS, signal })
    process.stdout.write(JSON.stringify({ ok: true, result: value }) + '\n')
  } catch (cause) {
    error(signal.aborted ? 'cancelled' : businessErrorCode(cause))
  } finally { clearTimeout(timer) }
}
void main()
