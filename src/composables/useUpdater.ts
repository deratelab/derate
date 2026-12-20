/**
 * 应用内在线更新（Tauri v2 Updater 插件封装）
 *
 * 职责：
 * 1. 检查更新：请求 tauri.conf.json plugins.updater.endpoints 配置的更新通道；
 * 2. 下载安装：downloadAndInstall 带进度回报（Windows 下 passive 模式静默安装）；
 * 3. 重启生效：安装完成后经 process 插件 relaunch；
 * 4. 异常处理：网络/签名/权限等错误分类翻译为用户可读提示，静默模式（启动自检）不弹错误。
 *
 * 注意：dev 模式下更新包签名/安装链路不可用（updater 仅对打包产物生效），
 * 启动自检仅在生产构建（import.meta.env.PROD）执行；手动检查在 dev 下会得到
 * 服务端/签名错误并给出友好提示。
 */
import { releaseConfig } from '@/infrastructure/desktop/releaseConfig'
import { reactive } from 'vue'
import { check } from '@tauri-apps/plugin-updater'
import type { Update } from '@tauri-apps/plugin-updater'
import { relaunch } from '@tauri-apps/plugin-process'
import { ElMessage, ElMessageBox, ElNotification } from 'element-plus'

/** 更新器状态机：idle 空闲 → checking 检查中 → downloading 下载中 → ready 待重启 */
export type UpdaterStatus = 'idle' | 'checking' | 'downloading' | 'ready'

export interface UpdaterState {
  status: UpdaterStatus
  /** 下载进度百分比（0-100） */
  progress: number
  /** 已下载字节数 */
  downloadedBytes: number
  /** 更新包总字节数（服务端未返回时为 0） */
  totalBytes: number
  /** 发现的新版本号（如 0.2.0） */
  availableVersion: string
}

/** 模块级单例状态：侧栏与诊断页共享同一份更新状态 */
export const updaterState = reactive<UpdaterState>({
  status: 'idle',
  progress: 0,
  downloadedBytes: 0,
  totalBytes: 0,
  availableVersion: ''
})

/** 是否已存在待安装的 Update 对象（check() 返回后暂存，供下载安装复用） */
let pendingUpdate: Update | null = null

/** 进行中的 check（单飞）：并发/重复检查共享同一资格，反馈由首个调用决定 */
let checkInFlight: Promise<boolean> | null = null

/** 两个重启确认入口共用一个操作资格，结束后才允许重试 */
let relaunchInFlight: Promise<void> | null = null

/** 判定当前是否运行在 Tauri 桌面环境（浏览器调试时更新功能不可用） */
function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

/** ElMessageBox 拒绝值（'cancel'/'close'）属用户主动取消/关闭，不是插件失败 */
function isUserDismiss(reason: unknown): boolean {
  return reason === 'cancel' || reason === 'close'
}

/** 将插件抛出的错误翻译为用户可读的提示文案 */
export function friendlyUpdateError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const lower = raw.toLowerCase()
  if (
    lower.includes('network') ||
    lower.includes('connect') ||
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    lower.includes('send request')
  ) {
    return '网络连接失败，请检查网络后重试'
  }
  if (lower.includes('signature')) {
    return '更新包签名校验失败，为保障安全已中止安装'
  }
  if (lower.includes('404') || lower.includes('not found')) {
    return '更新服务暂不可用，请稍后重试'
  }
  if (lower.includes('permission') || lower.includes('denied')) {
    return '没有执行更新的系统权限，请以管理员身份运行后重试'
  }
  return `更新失败：${raw}`
}

/** 检查更新。
 *
 * @param options.silent 静默模式（启动自检）：发现新版本时以通知形式提示、
 *   不弹错误对话框；手动模式则完整反馈「已是最新/发现新版本/错误」。
 * @returns 是否发现新版本
 */
export async function checkForUpdate(options: { silent?: boolean } = {}): Promise<boolean> {
  if (!releaseConfig.updaterEnabled) return false
  const silent = options.silent === true
  if (!isTauriRuntime()) {
    if (!silent) ElMessage.warning('在线更新仅在桌面应用中可用')
    return Promise.resolve(false)
  }

  // 已有操作资格进行中（下载中/待重启）：不重复检查，也不覆盖状态与 descriptor
  if (updaterState.status === 'downloading' || updaterState.status === 'ready') {
    return Promise.resolve(false)
  }

  // 单飞：并发/重复检查共享同一资格；反馈与结果由首次已接受的调用决定
  if (checkInFlight) return checkInFlight
  const inFlight = runCheck(silent)
  checkInFlight = inFlight
  const release = () => {
    if (checkInFlight === inFlight) checkInFlight = null
  }
  void inFlight.then(release, release)
  return inFlight
}

/** 单次检查实现（仅由 checkForUpdate 经单飞资格调用） */
async function runCheck(silent: boolean): Promise<boolean> {
  updaterState.status = 'checking'
  try {
    const update = await check()
    // 旧检查等待期间安装已接管；迟到结果不能覆盖版本、descriptor 或反馈。
    if (updaterState.status !== 'checking') return false
    if (!update) {
      updaterState.availableVersion = ''
      pendingUpdate = null
      if (!silent) ElMessage.info('当前已是最新版本')
      return false
    }

    updaterState.availableVersion = update.version
    pendingUpdate = update

    if (silent) {
      // 启动静默模式：不打断操作，通知点击后进入安装确认
      ElNotification({
        title: '发现新版本',
        message: `v${update.version} 已发布，点击开始更新`,
        type: 'info',
        duration: 8000,
        onClick: () => {
          void installPendingUpdate()
        }
      })
    } else {
      const notes = (update.body || '').trim()
      const message = notes
        ? `最新版本 v${update.version}，是否现在更新？\n\n更新说明：\n${notes.slice(0, 300)}`
        : `最新版本 v${update.version}，是否现在更新？`
      try {
        await ElMessageBox.confirm(message, '发现新版本', {
          confirmButtonText: '立即更新',
          cancelButtonText: '暂不更新',
          type: 'info'
        })
      } catch (reason) {
        // 用户选择「暂不更新」/关闭：仍代表「发现新版本」，不报错、不下载，
        // pending 保留，idle 后可再检查或直接安装
        if (isUserDismiss(reason)) return true
        throw reason
      }
      void installPendingUpdate()
    }
    return true
  } catch (error) {
    console.warn('[useUpdater] 检查更新失败', error)
    if (!silent) ElMessage.error(friendlyUpdateError(error))
    return false
  } finally {
    // checking 状态收敛：未进入下载流程则回 idle（下载中/已就绪不由本流程改写）
    if (updaterState.status === 'checking') updaterState.status = 'idle'
  }
}

/** 下载并安装已发现的新版本（下载进度经 updaterState.progress 对外暴露） */
export async function installPendingUpdate(): Promise<void> {
  const update = pendingUpdate
  if (!update) return
  if (updaterState.status === 'downloading') {
    ElMessage.warning('更新正在下载中，请稍候')
    return
  }
  // 已安装待重启：不重复下载安装（ready 只能来自安装完成）
  if (updaterState.status === 'ready') return

  updaterState.status = 'downloading'
  updaterState.progress = 0
  updaterState.downloadedBytes = 0
  updaterState.totalBytes = 0

  try {
    await update.downloadAndInstall((event) => {
      switch (event.event) {
        case 'Started':
          updaterState.totalBytes = event.data.contentLength ?? 0
          break
        case 'Progress':
          updaterState.downloadedBytes += event.data.chunkLength
          updaterState.progress =
            updaterState.totalBytes > 0
              ? Math.min(100, Math.round((updaterState.downloadedBytes / updaterState.totalBytes) * 100))
              : 0
          break
        case 'Finished':
          updaterState.progress = 100
          break
      }
    })
  } catch (error) {
    console.warn('[useUpdater] 下载/安装更新失败', error)
    updaterState.status = 'idle'
    ElMessage.error(friendlyUpdateError(error))
    return
  }

  // 安装完成：ready 只能来自安装完成，随后询问重启
  updaterState.status = 'ready'
  pendingUpdate = null
  await promptRelaunch(update.version)
}

/** 真实重启：失败必须可见并保持 ready 可重试，不得误判为「用户稍后重启」 */
async function performRelaunch(): Promise<void> {
  try {
    await relaunch()
  } catch (error) {
    console.warn('[useUpdater] 重启应用失败', error)
    ElMessage.error(friendlyUpdateError(error))
  }
}

/** 同一重启操作包含确认和 SDK 调用，两个入口不得重复发起。 */
function withRelaunchOwnership(operation: () => Promise<void>): Promise<void> {
  if (relaunchInFlight) return relaunchInFlight
  const inFlight = operation()
  relaunchInFlight = inFlight
  const release = () => {
    if (relaunchInFlight === inFlight) relaunchInFlight = null
  }
  void inFlight.then(release, release)
  return inFlight
}

/** 安装完成后询问是否立即重启（passive 安装已完成，重启即切换新版本） */
async function promptRelaunch(version: string): Promise<void> {
  return withRelaunchOwnership(async () => {
    try {
      await ElMessageBox.confirm(`新版本 v${version} 已就绪，是否立即重启应用完成升级？`, '更新完成', {
        confirmButtonText: '立即重启',
        cancelButtonText: '稍后重启',
        type: 'success'
      })
    } catch (reason) {
      // 用户选择「稍后重启」：保持 ready 状态，状态栏入口可再次触发重启
      if (isUserDismiss(reason)) {
        ElMessage.info('新版本将在下次重启应用后生效')
        return
      }
      console.warn('[useUpdater] 重启确认失败', reason)
      ElMessage.error(friendlyUpdateError(reason))
      return
    }
    await performRelaunch()
  })
}

/** 状态栏「待重启」入口：再次确认后重启 */
export async function relaunchToUpdate(): Promise<void> {
  if (updaterState.status !== 'ready') return
  return withRelaunchOwnership(async () => {
    try {
      await ElMessageBox.confirm(
        `新版本 v${updaterState.availableVersion} 已安装，重启后生效。是否立即重启？`,
        '重启应用',
        { confirmButtonText: '立即重启', cancelButtonText: '取消', type: 'success' }
      )
    } catch (reason) {
      // 用户取消重启：保持现状（非插件失败）
      if (isUserDismiss(reason)) return
      console.warn('[useUpdater] 重启确认失败', reason)
      ElMessage.error(friendlyUpdateError(reason))
      return
    }
    await performRelaunch()
  })
}

/** 启动静默检查（仅生产构建执行；dev 下更新链路不可用，跳过） */
export function startupAutoCheck(): void {
  if (!import.meta.env.PROD || !releaseConfig.updaterEnabled) return
  // 延迟 3 秒：避免与料号库预热、首屏渲染争抢网络/主线程
  window.setTimeout(() => {
    void checkForUpdate({ silent: true })
  }, 3000)
}
