import { t, type PlainLocaleMessageKey } from '@/composables/useLocale'
import { MAX_SEND_BYTES } from './serial-helper'

// The native command/event boundary is an exact code allowlist. Never stringify
// arbitrary rejection objects or display driver/transport messages.
const messages = new Map<string, PlainLocaleMessageKey>([
  ['serial-device-unavailable', 'serial.error-device-unavailable'],
  ['serial-device-busy', 'serial.error-device-busy'],
  ['serial-write-busy', 'serial.error-write-busy'],
  ['serial-device-disconnected', 'serial.error-device-disconnected'],
  ['serial-permission-denied', 'serial.error-permission-denied'],
  ['serial-parameter-invalid', 'serial.error-parameter-invalid'],
  ['serial-timeout', 'serial.error-timeout'],
  ['serial-task-failed', 'serial.error-task-failed'],
  ['serial-state-unavailable', 'serial.error-state-unavailable'],
  ['serial-not-open', 'serial.error-not-open'],
  ['serial-scan-failed', 'serial.error-scan-failed'],
  ['serial-open-failed', 'serial.error-open-failed'],
  ['serial-reader-start-failed', 'serial.error-reader-start-failed'],
  ['serial-reader-failed', 'serial.error-reader-failed'],
  ['serial-read-failed', 'serial.error-read-failed'],
  ['serial-write-failed', 'serial.error-write-failed'],
  ['serial-baud-invalid', 'serial.error-baud-invalid'],
  ['serial-parity-invalid', 'serial.error-parity-invalid'],
  ['serial-data-bits-invalid', 'serial.error-data-bits-invalid'],
  ['serial-stop-bits-invalid', 'serial.error-stop-bits-invalid'],
  ['serial-log-budget', 'serial.error-log-budget'],
  ['serial-log-name-invalid', 'serial.error-log-name-invalid'],
  ['serial-log-write-failed', 'serial.error-log-write-failed'],
  ['window-denied', 'serial.error-window-denied'],
  ['serial-hex-empty', 'serial.hex-payload-cannot-be-empty'],
  ['serial-hex-odd-length', 'serial.hex-must-contain-an-even-number-of-digits-e-g'],
  ['serial-hex-invalid', 'serial.hex-contains-invalid-digits-only-0-9-a-f-allowed'],
  ['serial-send-empty', 'serial.enter-a-payload']
])

export function serialErrorCode(reason: unknown): string | undefined {
  const code =
    typeof reason === 'string' ? reason : reason instanceof Error ? reason.message : undefined
  return code && (messages.has(code) || code === 'serial-send-budget') ? code : undefined
}

export function serialErrorMessage(prefix: PlainLocaleMessageKey, reason: unknown): string {
  const code = serialErrorCode(reason)
  const detail =
    code === 'serial-send-budget'
      ? t('serial.payload-exceeds-bytes', { MAXSENDBYTES: String(MAX_SEND_BYTES) })
      : t(messages.get(code ?? '') ?? 'serial.error-unknown')
  return t(prefix) + detail
}
