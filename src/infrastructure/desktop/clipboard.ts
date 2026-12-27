/**
 * 候选料号复制使用的局部剪贴板写入 helper。
 *
 * 冻结契约 §3.4/§3.5/§3.6 的行为边界：
 * - `writeText` 可用时 **await fulfilled 后才算成功**；reject 明确失败，
 *   **不在拒绝后静默换一条写入路径**（不降级到 execCommand）；
 * - 仅当异步 API **缺失**时才用局部 textarea + `document.execCommand('copy')`，
 *   且 **仅返回 true 为成功**，false/异常都是明确失败；
 * - 临时 DOM 在 finally 清理，并恢复仍存活的原焦点；
 * - 不读取全局剪贴板、不申请 read 权限、不持有任何业务/候选状态。
 *
 * helper 无业务状态，**不强迫** Parse/Selection/Calc 的既有复制消费者迁移。
 */

/** 实际采用的写入通道。 */
export type ClipboardWriteChannel = 'async-api' | 'exec-command'

/** 写入结果：失败一律显式返回，不吞异常、不冒充成功。 */
export type ClipboardWriteResult =
  | { ok: true; channel: ClipboardWriteChannel }
  | { ok: false; channel: ClipboardWriteChannel; reason: string }

/** 异步 Web API 是否存在（存在与否决定是否允许走 execCommand fallback）。 */
function hasAsyncClipboard(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function'
}

/** 焦点是否仍可恢复：元素仍在文档中且具备聚焦能力。 */
function isRestorable(element: Element | null): element is HTMLElement {
  return element instanceof HTMLElement && element.isConnected
}

/**
 * 局部 textarea + execCommand 路径。仅 `execCommand('copy')` 返回 true 才算成功。
 * 任何异常都转为显式失败；临时节点与焦点恢复放在 finally。
 */
function writeViaExecCommand(text: string): ClipboardWriteResult {
  const previousFocus =
    typeof document === 'undefined' ? null : (document.activeElement as Element | null)
  const textarea = document.createElement('textarea')
  try {
    // 置于文档内、不可见但可聚焦；不改动页面既有布局
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.setAttribute('aria-hidden', 'true')
    textarea.style.position = 'fixed'
    textarea.style.top = '-1000px'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.focus()
    textarea.select()

    const succeeded =
      typeof document.execCommand === 'function' && document.execCommand('copy') === true
    if (succeeded) return { ok: true, channel: 'exec-command' }
    return { ok: false, channel: 'exec-command', reason: 'execCommand 未返回 true' }
  } catch (error) {
    return {
      ok: false,
      channel: 'exec-command',
      reason: error instanceof Error ? error.message : String(error)
    }
  } finally {
    // 无论成败都不遗留隐藏节点，并恢复仍存活的原焦点
    textarea.remove()
    if (isRestorable(previousFocus)) previousFocus.focus()
  }
}

/**
 * 将给定文本写入剪贴板。
 *
 * @param text 原字节写入，不 trim / normalize / 追加后缀（由调用方传入已确定的完整字面值）
 */
export async function writeTextToClipboard(text: string): Promise<ClipboardWriteResult> {
  if (hasAsyncClipboard()) {
    try {
      await navigator.clipboard.writeText(text)
      return { ok: true, channel: 'async-api' }
    } catch (error) {
      // 契约：拒绝后不静默改走另一条路径，只报告失败并允许用户手动复制
      return {
        ok: false,
        channel: 'async-api',
        reason: error instanceof Error ? error.message : String(error)
      }
    }
  }
  return writeViaExecCommand(text)
}
