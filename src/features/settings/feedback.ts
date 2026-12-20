/**
 * 场景化主动反馈（partbench.feedback/1.0）。
 *
 * 设计原则：
 * - 所见即所传：用户可自由编辑上下文描述，默认不勾选附带脱敏运行诊断；
 * - 隐私隔离：本地反馈中 `install_id` 自动置 `null`；脱敏运行诊断仅来自 Rust 白名单快照（≤ 32 KB）；
 * - 严格载荷上限：用户文本 ≤ 4 KB、脱敏诊断 ≤ 32 KB、总 JSON 载荷 ≤ 64 KB；
 * - 公开版仅本地复制或导出；私有构建仅允许主动提交。
 */
import { invoke } from '@tauri-apps/api/core'
import { releaseConfig } from '@/infrastructure/desktop/releaseConfig'
import { writeTextToClipboard } from '@/infrastructure/desktop/clipboard'
const textEncoder = new TextEncoder()

export function utf8ByteLength(text: string): number {
  return textEncoder.encode(text).byteLength
}

export const FEEDBACK_SCHEMA_VERSION = 'partbench.feedback/1.0' as const
export const FEEDBACK_MAX_DESCRIPTION_BYTES = 4 * 1024
export const FEEDBACK_MAX_DIAGNOSTICS_BYTES = 32 * 1024
export const FEEDBACK_MAX_TOTAL_BYTES = 64 * 1024

export type FeedbackKind = 'missing_spec' | 'general'

export interface FeedbackContext {
  workspace: string
  category?: string
  mode?: string
  candidate_count?: number
  catalog_state?: string
}

export interface FeedbackPayload {
  schema_version: typeof FEEDBACK_SCHEMA_VERSION
  created_at: string
  app_version: string
  install_id: string | null
  kind: FeedbackKind
  context: FeedbackContext
  description: string
  diagnostics: string | null
}

export interface FeedbackDraftInput {
  kind: FeedbackKind
  context: FeedbackContext
  description: string
  includeDiagnostics: boolean
  diagnosticsText?: string | null
  appVersion?: string
  nowMs?: number
}

export interface FeedbackBuildResult {
  ok: true
  payload: FeedbackPayload
  json: string
  descriptionBytes: number
  diagnosticsBytes: number
  totalBytes: number
}

export interface FeedbackBuildError {
  ok: false
  code: 'empty_description' | 'description_too_large' | 'diagnostics_too_large' | 'payload_too_large'
  message: string
  descriptionBytes: number
  diagnosticsBytes: number
  totalBytes: number
}

function cleanContext(context: FeedbackContext): FeedbackContext {
  const out: FeedbackContext = {
    workspace: String(context.workspace || 'unknown').slice(0, 64)
  }
  if (typeof context.category === 'string' && context.category.trim()) {
    out.category = context.category.trim().slice(0, 32)
  }
  if (typeof context.mode === 'string' && context.mode.trim()) {
    out.mode = context.mode.trim().slice(0, 32)
  }
  if (typeof context.candidate_count === 'number' && Number.isSafeInteger(context.candidate_count) && context.candidate_count >= 0) {
    out.candidate_count = context.candidate_count
  }
  if (typeof context.catalog_state === 'string' && context.catalog_state.trim()) {
    out.catalog_state = context.catalog_state.trim().slice(0, 32)
  }
  return out
}

export function buildFeedbackPayload(input: FeedbackDraftInput): FeedbackBuildResult | FeedbackBuildError {
  const description = input.description.trim()
  const descriptionBytes = utf8ByteLength(description)
  const diagnostics =
    input.includeDiagnostics && typeof input.diagnosticsText === 'string' && input.diagnosticsText.length > 0
      ? input.diagnosticsText
      : null
  const diagnosticsBytes = diagnostics ? utf8ByteLength(diagnostics) : 0

  if (!description) {
    return {
      ok: false,
      code: 'empty_description',
      message: '请填写反馈描述后再复制或导出',
      descriptionBytes,
      diagnosticsBytes,
      totalBytes: 0
    }
  }
  if (descriptionBytes > FEEDBACK_MAX_DESCRIPTION_BYTES) {
    return {
      ok: false,
      code: 'description_too_large',
      message: `反馈描述超过 ${FEEDBACK_MAX_DESCRIPTION_BYTES / 1024} KB 上限，请精简后再试`,
      descriptionBytes,
      diagnosticsBytes,
      totalBytes: 0
    }
  }
  if (diagnosticsBytes > FEEDBACK_MAX_DIAGNOSTICS_BYTES) {
    return {
      ok: false,
      code: 'diagnostics_too_large',
      message: `脱敏运行诊断超过 ${FEEDBACK_MAX_DIAGNOSTICS_BYTES / 1024} KB 上限`,
      descriptionBytes,
      diagnosticsBytes,
      totalBytes: 0
    }
  }

  const nowMs = input.nowMs ?? Date.now()
  const payload: FeedbackPayload = {
    schema_version: FEEDBACK_SCHEMA_VERSION,
    created_at: new Date(nowMs).toISOString(),
    app_version:
      typeof input.appVersion === 'string' && input.appVersion.trim()
        ? input.appVersion.trim().slice(0, 32)
        : '0.1.0',
    install_id: null,
    kind: input.kind,
    context: cleanContext(input.context),
    description,
    diagnostics
  }

  const json = JSON.stringify(payload, null, 2)
  const totalBytes = utf8ByteLength(json)
  if (totalBytes > FEEDBACK_MAX_TOTAL_BYTES) {
    return {
      ok: false,
      code: 'payload_too_large',
      message: `反馈载荷超过 ${FEEDBACK_MAX_TOTAL_BYTES / 1024} KB 上限，请缩减描述或取消附带诊断`,
      descriptionBytes,
      diagnosticsBytes,
      totalBytes
    }
  }

  return {
    ok: true,
    payload,
    json,
    descriptionBytes,
    diagnosticsBytes,
    totalBytes
  }
}

export async function fetchSanitizedDiagnosticsSnapshot(): Promise<string | null> {
  try {
    const result = await invoke<unknown>('diagnostics_snapshot')
    if (typeof result !== 'string') return null
    if (utf8ByteLength(result) > FEEDBACK_MAX_DIAGNOSTICS_BYTES) return null
    return result
  } catch {
    return null
  }
}

export async function copyFeedbackJson(json: string): Promise<{ ok: boolean; reason?: string }> {
  const result = await writeTextToClipboard(json)
  return result.ok ? { ok: true } : { ok: false, reason: result.reason }
}

function triggerBrowserJsonDownload(json: string, filename: string): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof Blob === 'undefined') {
    return false
  }
  try {
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    link.style.display = 'none'
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    return true
  } catch {
    return false
  }
}

export async function exportFeedbackJsonFile(
  json: string
): Promise<'exported' | 'cancelled' | 'failed'> {
  if (utf8ByteLength(json) > FEEDBACK_MAX_TOTAL_BYTES) return 'failed'
  try {
    const result = await invoke<unknown>('feedback_export', { payloadJson: json })
    if (result === 'exported') return 'exported'
    if (result === null) return 'cancelled'
  } catch {
    // 浏览器环境或非原生运行时回退到浏览器文件下载
  }
  return triggerBrowserJsonDownload(json, 'derate-feedback.json') ? 'exported' : 'failed'
}

/** Only an explicit private-build UI action may send the exact preview. */
export async function submitFeedbackJson(json: string): Promise<boolean> {
  const endpoint = releaseConfig.feedbackUrl
  if (!endpoint || utf8ByteLength(json) > FEEDBACK_MAX_TOTAL_BYTES) return false
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 3000)
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: json,
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: controller.signal
    })
    return response.ok
  } catch {
    return false
  } finally {
    clearTimeout(timeout)
  }
}
