/** Catalog availability and user-facing diagnostics. */
export type CatalogSourceState =
  | 'no-active'
  | 'no-verified'
  | 'records'
  | 'unavailable'
  | 'recovery-required'
export interface CatalogSourceSummary {
  readonly state: CatalogSourceState | 'read-failed'
  readonly label: string
  readonly detail: string
}
export function catalogErrorCode(reason: unknown): string {
  return reason && typeof reason === 'object' && 'code' in reason
    ? String(reason.code)
    : reason instanceof Error
      ? reason.message
      : String(reason)
}

const CATALOG_ERROR_CODE_MESSAGES: ReadonlyArray<readonly [string, string]> = [
  [
    'catalog-profile-in-use',
    '本地元器件库正被另一个工作台实例占用，请关闭重复打开的窗口后重试'
  ],
  [
    'database-version-unsupported',
    '检测到不兼容或旧版元器件库，原文件已保留未改写；请关闭旧程序、完整备份旧库并在兼容环境导出，移走旧库后再重启'
  ],
  [
    'database-unavailable',
    '本地元器件库暂时无法打开，请稍后重试或检查本地存储状态'
  ],
  [
    'database-recovery-required',
    '本地元器件库检测到异常，需要恢复后才可继续使用'
  ],
  [
    'catalog-recovery-required',
    '本地元器件库检测到异常，需要恢复后才可继续使用'
  ],
  ['generation-conflict', '元器件库正在更新中，请稍后重试读取'],
  ['file-unavailable', '本地元器件库文件读取失败，请检查文件权限后重试'],
  ['native-task-failed', '本地元器件库后台读取任务失败，请稍后重试'],
  ['window-denied', '当前窗口无权访问本地元器件库'],
  ['package-invalid', '数据包格式或字段校验未通过，请确认导出文件完整'],
  ['package-limit', '数据包超出格式大小或记录数限制，无法导入'],
  ['catalog-local-budget', '数据包超出本地全量快照容量，未导入；请缩小数据包'],
  ['catalog-evidence-document-conflict', '证据文档不存在或与器件厂家不符，未导入'],
  ['catalog-selection-ineligible', '这次变更不能同时授予选用权限；可在挂载后单独授权'],
  ['catalog-conflict', '本地元器件库状态与请求冲突，未应用变更；请刷新后重试'],
  ['catalog-version-immutable', '已保存的同版本与此数据包摘要不同，未应用变更'],
  ['catalog-generated-in-future', '数据包生成时间超出当前时间 24 小时，请检查两端系统时钟'],
  ['protocol-unsupported', '数据包协议版本不受当前应用支持'],
  ['json-invalid', '数据包内容解析失败，请检查文件完整性'],
  ['parts-integrity-invalid', '数据包内容校验和不一致，可能已损坏'],
  ['catalog-version-rollback', '旧版本需要单独确认；同一最高时间的未知版本不能导入'],
  ['catalog-version-conflict', '包版本与既有摘要不一致，已保留当前器件库'],
  ['rollback-rejected', '所选数据包生成时间早于当前已启用版本，已保留较新数据包'],
  ['version-content-conflict', '版本号与已有数据包冲突但内容不同，已拒绝导入'],
  ['preview-invalid', '导入预览令牌无效或已消耗，请重新选择数据包'],
  ['preview-expired', '导入预览已过期，请重新选择数据包'],
  ['preview-unavailable', '导入预览状态暂不可用，请稍后重试'],
  ['file-dialog-active', '已有文件选择窗口打开，请先完成或取消当前操作'],
  ['query-invalid', '元器件库查询参数无效，请稍后重试']
]

/** 判断原始错误信息是否属于 Catalog 错误码（用于在展示边界映射中文并避免重复告警）。 */
export function isCatalogErrorMessage(raw: string): boolean {
  const text = raw.trim()
  if (!text) return false
  if (/(?:^|[\s:])database-[a-z0-9-]+/i.test(text)) return true
  return CATALOG_ERROR_CODE_MESSAGES.some(([code]) => text.includes(code))
}

function catalogErrorIdentity(reason: unknown): string {
  if (!reason || typeof reason !== 'object' || !('packageId' in reason) || !('partKey' in reason)) return ''
  const { packageId, partKey } = reason
  if (
    typeof packageId !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(packageId) ||
    typeof partKey !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}:[a-z\d ._+#-]{1,255}$/i.test(partKey)
  ) return ''
  return `（${packageId} / ${partKey}）`
}

function catalogErrorLocation(reason: unknown): string {
  if (!reason || typeof reason !== 'object' || !('member' in reason)) return ''
  const member = reason.member
  if (member !== 'manifest.json' && member !== 'documents.jsonl' && member !== 'parts.jsonl') return ''
  const row = 'row' in reason ? reason.row : undefined
  return typeof row === 'number' && Number.isSafeInteger(row) && row > 0 && member !== 'manifest.json'
    ? `（${member} 第 ${row} 行）`
    : `（${member}）`
}

/**
 * 将 Catalog 底层错误码映射为面向用户的中文提示。
 *
 * 仅用于前端展示边界；底层原始错误码仍保留于 CatalogApplication.state.error 供内部诊断使用。
 */
export function formatCatalogUserError(reason: unknown): string {
  const raw = (typeof reason === 'string' ? reason : catalogErrorCode(reason))
    .trim()
    .replace(/^Error:\s*/, '')
  if (!raw) return ''
  for (const [code, message] of CATALOG_ERROR_CODE_MESSAGES) {
    if (raw === code || raw.startsWith(code + ':')) return message + catalogErrorLocation(reason) + catalogErrorIdentity(reason)
  }
  if (/(?:^|[\s:])database-[a-z0-9-]+/i.test(raw)) {
    return '本地元器件库检测到异常，需要恢复后才可继续使用'
  }
  return '本地元器件库读取失败，请稍后重试'
}
