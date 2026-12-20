import { beforeEach, describe, expect, it, vi } from 'vitest'

const ipc = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke: ipc }))

import {
  FEEDBACK_MAX_DESCRIPTION_BYTES,
  FEEDBACK_MAX_DIAGNOSTICS_BYTES,
  FEEDBACK_SCHEMA_VERSION,
  buildFeedbackPayload,
  exportFeedbackJsonFile,
  fetchSanitizedDiagnosticsSnapshot,
  submitFeedbackJson
} from '@/features/settings/feedback'

describe('Contextual active feedback (partbench.feedback/1.0)', () => {
  beforeEach(() => { ipc.mockReset() })

  it('builds valid partbench.feedback/1.0 payload, defaults diagnostics to null, and leaves install_id null', () => {
    const built = buildFeedbackPayload({
      kind: 'missing_spec',
      context: {
        workspace: 'part-selection',
        category: 'inductor',
        mode: 'fuzzy',
        candidate_count: 0,
        catalog_state: 'no-verified'
      },
      description: '期望补充 10uH 车规级功率电感',
      includeDiagnostics: false,
      appVersion: '0.1.0'
    })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.payload.schema_version).toBe(FEEDBACK_SCHEMA_VERSION)
    expect(built.payload.install_id).toBeNull()
    expect(built.payload.diagnostics).toBeNull()
    expect(built.payload.context.candidate_count).toBe(0)
  })

  it('enforces UTF-8 size limits for description (4 KB), diagnostics (32 KB), and total payload (64 KB)', () => {
    const empty = buildFeedbackPayload({
      kind: 'general',
      context: { workspace: 'settings' },
      description: '   ',
      includeDiagnostics: false
    })
    expect(empty.ok).toBe(false)
    if (!empty.ok) expect(empty.code).toBe('empty_description')

    const tooLongDesc = buildFeedbackPayload({
      kind: 'general',
      context: { workspace: 'settings' },
      description: '汉'.repeat(Math.ceil(FEEDBACK_MAX_DESCRIPTION_BYTES / 3) + 5),
      includeDiagnostics: false
    })
    expect(tooLongDesc.ok).toBe(false)
    if (!tooLongDesc.ok) expect(tooLongDesc.code).toBe('description_too_large')

    const tooLongDiag = buildFeedbackPayload({
      kind: 'general',
      context: { workspace: 'settings' },
      description: 'valid description',
      includeDiagnostics: true,
      diagnosticsText: 'x'.repeat(FEEDBACK_MAX_DIAGNOSTICS_BYTES + 1)
    })
    expect(tooLongDiag.ok).toBe(false)
    if (!tooLongDiag.ok) expect(tooLongDiag.code).toBe('diagnostics_too_large')

    const tooLargeJson = buildFeedbackPayload({
      kind: 'general',
      context: { workspace: 'settings' },
      description: 'Escaped bytes exceed the serialized cap',
      includeDiagnostics: true,
      diagnosticsText: '\0'.repeat(FEEDBACK_MAX_DIAGNOSTICS_BYTES)
    })
    expect(tooLargeJson).toMatchObject({ ok: false, code: 'payload_too_large' })
  })

  it('fetches bounded sanitized diagnostics snapshot and exports via native feedback_export IPC', async () => {
    ipc.mockResolvedValueOnce('{"event":"spec"}\n')
    expect(await fetchSanitizedDiagnosticsSnapshot()).toBe('{"event":"spec"}\n')
    expect(ipc).toHaveBeenCalledWith('diagnostics_snapshot')

    ipc.mockResolvedValueOnce('x'.repeat(FEEDBACK_MAX_DIAGNOSTICS_BYTES + 10))
    expect(await fetchSanitizedDiagnosticsSnapshot()).toBeNull()

    ipc.mockResolvedValueOnce('exported')
    expect(await exportFeedbackJsonFile('{"schema_version":"partbench.feedback/1.0"}')).toBe('exported')
    expect(ipc).toHaveBeenLastCalledWith('feedback_export', {
      payloadJson: '{"schema_version":"partbench.feedback/1.0"}'
    })

    ipc.mockResolvedValueOnce(null)
    expect(await exportFeedbackJsonFile('{"schema_version":"partbench.feedback/1.0"}')).toBe('cancelled')
  })
  it('sends only to an explicit HTTPS overlay endpoint and uses the exact preview without credentials', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal('fetch', fetchMock)
    try {
      const preview = '{"install_id":null}'
      for (const value of ['', 'http://feedback.example.test', 'https://name:pw@feedback.example.test']) {
        vi.stubEnv('VITE_FEEDBACK_ENDPOINT', value)
        await expect(submitFeedbackJson(preview)).resolves.toBe(false)
      }
      expect(fetchMock).not.toHaveBeenCalled()
      vi.stubEnv('VITE_FEEDBACK_ENDPOINT', 'https://feedback.example.test/inbox')
      await expect(submitFeedbackJson(preview)).resolves.toBe(true)
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(fetchMock).toHaveBeenCalledWith('https://feedback.example.test/inbox', expect.objectContaining({
        method: 'POST', body: preview, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer'
      }))
    } finally {
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
    }
  })
})
