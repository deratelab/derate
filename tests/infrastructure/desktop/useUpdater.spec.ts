// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** 外部依赖 mock：updater / process / element-plus（vi.mock 会被提升，须经 vi.hoisted 创建） */
const {
  checkMock,
  downloadAndInstallMock,
  relaunchMock,
  messageInfoMock,
  messageWarningMock,
  messageErrorMock,
  boxConfirmMock,
  notificationMock
} = vi.hoisted(() => ({
  checkMock: vi.fn(),
  downloadAndInstallMock: vi.fn(),
  relaunchMock: vi.fn(),
  messageInfoMock: vi.fn(),
  messageWarningMock: vi.fn(),
  messageErrorMock: vi.fn(),
  boxConfirmMock: vi.fn(),
  notificationMock: vi.fn()
}))

vi.mock('@tauri-apps/plugin-updater', () => ({
  check: (...args: unknown[]) => checkMock(...(args as []))
}))
vi.mock('@tauri-apps/plugin-process', () => ({
  relaunch: (...args: unknown[]) => relaunchMock(...(args as []))
}))
vi.mock('element-plus', () => ({
  ElMessage: {
    info: messageInfoMock,
    warning: messageWarningMock,
    error: messageErrorMock
  },
  ElMessageBox: { confirm: boxConfirmMock },
  ElNotification: notificationMock
}))

import {
  checkForUpdate,
  friendlyUpdateError,
  installPendingUpdate,
  relaunchToUpdate,
  startupAutoCheck,
  updaterState
} from '@/composables/useUpdater'

/** 构造插件 check() 返回的 Update 对象 */
function makeUpdate(overrides: Partial<{ version: string; body: string }> = {}) {
  return {
    version: overrides.version ?? '0.2.0',
    body: overrides.body ?? '修复若干问题',
    downloadAndInstall: downloadAndInstallMock
  }
}

/** 可控 deferred：用于精确制造 check/download/relaunch 的并发交错 */
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** 注入 Tauri 运行时标记（jsdom 默认无 __TAURI_INTERNALS__） */
function markTauriRuntime() {
  Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true })
}

/** 移除 Tauri 运行时标记（类型安全的属性删除，不依赖 Window 索引签名） */
function clearTauriRuntime() {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__')
}

describe('useUpdater 在线更新', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_UPDATER_ENABLED', 'true')
    vi.resetAllMocks()
    markTauriRuntime()
    updaterState.status = 'idle'
    updaterState.progress = 0
    updaterState.downloadedBytes = 0
    updaterState.totalBytes = 0
    updaterState.availableVersion = ''
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    clearTauriRuntime()
  })

  it('friendlyUpdateError 按错误类别映射为用户可读文案', () => {
    expect(friendlyUpdateError(new Error('error sending request: network error'))).toContain(
      '网络连接失败'
    )
    expect(friendlyUpdateError(new Error('signature verification failed'))).toContain('签名校验失败')
    expect(friendlyUpdateError(new Error('HTTP status 404 not found'))).toContain('更新服务暂不可用')
    expect(friendlyUpdateError(new Error('access is denied'))).toContain('系统权限')
    expect(friendlyUpdateError(new Error('boom'))).toContain('boom')
  })

  it('非 Tauri 运行时（浏览器调试）手动检查给出不可用提示', async () => {
    clearTauriRuntime()
    const found = await checkForUpdate()
    expect(found).toBe(false)
    expect(messageWarningMock).toHaveBeenCalledWith('在线更新仅在桌面应用中可用')
    expect(checkMock).not.toHaveBeenCalled()
  })

  it('无新版本时手动检查提示已是最新', async () => {
    updaterState.availableVersion = '0.2.0'
    checkMock.mockResolvedValue(null)
    const found = await checkForUpdate()
    expect(found).toBe(false)
    expect(messageInfoMock).toHaveBeenCalledWith('当前已是最新版本')
    expect(updaterState.availableVersion).toBe('')
    expect(updaterState.status).toBe('idle')
  })

  it('检查失败（静默模式）不弹错误、返回 false', async () => {
    checkMock.mockRejectedValue(new Error('network error'))
    const found = await checkForUpdate({ silent: true })
    expect(found).toBe(false)
    expect(messageErrorMock).not.toHaveBeenCalled()
  })

  it('手动发现新版本 → 确认 → 下载安装 → 重启', async () => {
    const update = makeUpdate()
    checkMock.mockResolvedValue(update)
    boxConfirmMock.mockResolvedValue(undefined) // 两次 confirm（更新确认 / 重启确认）均通过
    downloadAndInstallMock.mockImplementation(async (cb: (e: unknown) => void) => {
      cb({ event: 'Started', data: { contentLength: 100 } })
      cb({ event: 'Progress', data: { chunkLength: 60 } })
      cb({ event: 'Finished' })
    })

    const found = await checkForUpdate()
    expect(found).toBe(true)
    expect(updaterState.availableVersion).toBe('0.2.0')
    expect(boxConfirmMock).toHaveBeenCalledTimes(1)

    // 等待异步安装链路走完（确认后自动触发 installPendingUpdate）
    await vi.waitFor(() => expect(relaunchMock).toHaveBeenCalled())
    expect(updaterState.progress).toBe(100)
    expect(updaterState.downloadedBytes).toBe(60)
    expect(updaterState.status).toBe('ready')
    expect(boxConfirmMock).toHaveBeenCalledTimes(2) // 第二次为「立即重启」确认
  })

  it('下载/安装失败时状态回 idle 并弹出分类错误提示', async () => {
    const update = makeUpdate()
    checkMock.mockResolvedValue(update)
    boxConfirmMock.mockResolvedValue(undefined)
    downloadAndInstallMock.mockRejectedValue(new Error('signature verification failed'))

    await checkForUpdate()
    await vi.waitFor(() =>
      expect(messageErrorMock).toHaveBeenCalledWith(expect.stringContaining('签名校验失败'))
    )
    expect(updaterState.status).toBe('idle')
    expect(relaunchMock).not.toHaveBeenCalled()
  })

  it('启动自检仅在生产构建执行（vitest 下 PROD=false 不触发）', () => {
    const setTimeoutSpy = vi.spyOn(window, 'setTimeout')
    startupAutoCheck()
    expect(setTimeoutSpy).not.toHaveBeenCalled()
    setTimeoutSpy.mockRestore()
  })

  /**
   * A02-2 操作所有权 / 并发 / 错误语义（AT-05）。
   * 以下用例来自冻结契约 §2 A02-2「冻结行为」；C3/C7 属既有保护，其他判别力见原始回滚证据。
   */
  it('does not check for updates manually or at startup in the public build', async () => {
    vi.stubEnv('VITE_UPDATER_ENABLED', 'false')
    vi.stubEnv('PROD', true)
    vi.useFakeTimers()
    try {
      startupAutoCheck()
      await vi.advanceTimersByTimeAsync(3000)
      await expect(checkForUpdate()).resolves.toBe(false)
      expect(checkMock).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  describe('操作所有权与错误语义（A02-2）', () => {
    it('C1 真实 relaunch 失败不得被误判为用户取消：给出 friendly 错误且保持 ready 可重试', async () => {
      checkMock.mockResolvedValue(makeUpdate({ version: '0.3.0' }))
      // 第一次 confirm（安装确认）通过；第二次 confirm（重启确认）也通过
      boxConfirmMock.mockResolvedValue(undefined)
      downloadAndInstallMock.mockResolvedValue(undefined)
      relaunchMock.mockRejectedValue(new Error('relaunch failed: 拒绝访问'))

      await checkForUpdate()
      await vi.waitFor(() => expect(relaunchMock).toHaveBeenCalled())

      // 真实失败必须可见（friendly 分类），不能静默成「稍后重启」
      await vi.waitFor(() => expect(messageErrorMock).toHaveBeenCalled())
      expect(messageErrorMock).toHaveBeenCalledWith(expect.stringContaining('拒绝访问'))
      // ready 保留：状态栏入口仍可重试
      expect(updaterState.status).toBe('ready')
    })

    it('C2 relaunchToUpdate 真实失败同样保留 ready 并给出 friendly 错误', async () => {
      updaterState.status = 'ready'
      updaterState.availableVersion = '0.3.0'
      boxConfirmMock.mockResolvedValue(undefined)
      relaunchMock.mockRejectedValue(new Error('relaunch failed: permission denied'))

      await relaunchToUpdate()

      expect(messageErrorMock).toHaveBeenCalledWith(expect.stringContaining('系统权限'))
      expect(updaterState.status).toBe('ready')
    })

    it.each(['cancel', 'close'])('C3 用户取消重启（%s）不算插件失败：不弹错误、保持 ready', async (dismiss) => {
      updaterState.status = 'ready'
      updaterState.availableVersion = '0.3.0'
      boxConfirmMock.mockRejectedValue(dismiss)
      relaunchMock.mockResolvedValue(undefined)

      await relaunchToUpdate()

      expect(messageErrorMock).not.toHaveBeenCalled()
      expect(relaunchMock).not.toHaveBeenCalled()
      expect(updaterState.status).toBe('ready')
    })

    it('C4 downloading 期间 check 返回 false 且不覆盖状态与 descriptor', async () => {
      updaterState.status = 'downloading'
      updaterState.progress = 42
      updaterState.availableVersion = '0.3.0'
      const checkGate = deferred<unknown>()
      checkMock.mockReturnValue(checkGate.promise)

      const found = await checkForUpdate()

      expect(found).toBe(false)
      expect(checkMock).not.toHaveBeenCalled()
      expect(updaterState.status).toBe('downloading')
      expect(updaterState.progress).toBe(42)
      expect(updaterState.availableVersion).toBe('0.3.0')
      checkGate.resolve(null)
    })

    it('C5 ready 期间 check 返回 false 且不覆盖状态与 descriptor', async () => {
      updaterState.status = 'ready'
      updaterState.availableVersion = '0.3.0'
      checkMock.mockResolvedValue(makeUpdate({ version: '0.4.0' }))

      const found = await checkForUpdate()

      expect(found).toBe(false)
      expect(checkMock).not.toHaveBeenCalled()
      expect(updaterState.status).toBe('ready')
      expect(updaterState.availableVersion).toBe('0.3.0')
    })

    it('C6 check 单飞：并发重复 check 共享同一资格，只触发一次插件检查', async () => {
      const gate = deferred<unknown>()
      checkMock.mockReturnValue(gate.promise)

      const p1 = checkForUpdate()
      const p2 = checkForUpdate()
      gate.resolve(null)
      const [r1, r2] = await Promise.all([p1, p2])

      expect(checkMock).toHaveBeenCalledTimes(1)
      expect(r1).toBe(false)
      expect(r2).toBe(false)
    })

    it('C7 install 不重复：downloading 中再次安装不产生第二次下载', async () => {
      checkMock.mockResolvedValue(makeUpdate())
      boxConfirmMock.mockResolvedValue(undefined)
      const dl = deferred<unknown>()
      downloadAndInstallMock.mockReturnValue(dl.promise)

      await checkForUpdate()
      await vi.waitFor(() => expect(downloadAndInstallMock).toHaveBeenCalledTimes(1))

      await installPendingUpdate()
      expect(downloadAndInstallMock).toHaveBeenCalledTimes(1)
      expect(messageWarningMock).toHaveBeenCalledWith('更新正在下载中，请稍候')
      dl.resolve(undefined)
      await vi.waitFor(() => expect(updaterState.status).toBe('ready'))
    })

    it.each(['cancel', 'close'])('C8 发现更新但用户拒绝安装（%s）：返回 true、不报错、不下载，仍可后续检查/操作', async (dismiss) => {
      checkMock.mockResolvedValue(makeUpdate({ version: '0.3.0' }))
      boxConfirmMock.mockRejectedValue(dismiss) // 用户在「是否现在更新」取消或关闭

      const found = await checkForUpdate()

      expect(found).toBe(true)
      expect(messageErrorMock).not.toHaveBeenCalled()
      expect(downloadAndInstallMock).not.toHaveBeenCalled()
      expect(updaterState.status).toBe('idle')
      // pending 保留：后续 install 仍可用同一 descriptor
      boxConfirmMock.mockResolvedValue(undefined)
      downloadAndInstallMock.mockResolvedValue(undefined)
      await installPendingUpdate()
      expect(downloadAndInstallMock).toHaveBeenCalledTimes(1)
    })

    it('C9 单飞资格下由首次调用的 silent 决定唯一反馈（第二次手动检查不重复提示）', async () => {
      const gate = deferred<unknown>()
      checkMock.mockReturnValue(gate.promise)

      // 首次为启动静默检查；并发的「手动检查」共享同一资格，不得额外弹提示
      const silentFirst = checkForUpdate({ silent: true })
      const manualSecond = checkForUpdate()
      gate.resolve(null)
      const [r1, r2] = await Promise.all([silentFirst, manualSecond])

      expect(checkMock).toHaveBeenCalledTimes(1)
      expect(r1).toBe(false)
      expect(r2).toBe(false)
      expect(messageInfoMock).not.toHaveBeenCalled()
    })
  })
})


// Closeout 独立反例：只从公开入口驱动真实单例，外部 SDK/UI 使用既有 mock。
describe('Closeout 操作交错与 Promise 兼容', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_UPDATER_ENABLED', 'true')
    vi.resetAllMocks()
    markTauriRuntime()
    updaterState.status = 'idle'
    updaterState.availableVersion = ''
  })
  afterEach(clearTauriRuntime)

  it('R1 两个重启入口重叠时只能有一个确认和一个实际 relaunch，失败后可重试', async () => {
    checkMock.mockResolvedValue(makeUpdate())
    downloadAndInstallMock.mockResolvedValue(undefined)
    const confirm = deferred<unknown>()
    boxConfirmMock.mockResolvedValueOnce(undefined).mockReturnValueOnce(confirm.promise)
    const restart = deferred<void>()
    relaunchMock.mockReturnValueOnce(restart.promise).mockResolvedValue(undefined)
    await checkForUpdate()
    await vi.waitFor(() => expect(boxConfirmMock).toHaveBeenCalledTimes(2))
    const repeated = relaunchToUpdate()
    expect(boxConfirmMock).toHaveBeenCalledTimes(2)
    confirm.resolve(undefined)
    await vi.waitFor(() => expect(relaunchMock).toHaveBeenCalledTimes(1))
    const duringRestart = relaunchToUpdate()
    expect(boxConfirmMock).toHaveBeenCalledTimes(2)
    restart.reject(new Error('permission denied'))
    await Promise.all([repeated, duringRestart])
    await vi.waitFor(() => expect(messageErrorMock).toHaveBeenCalledTimes(1))
    expect(updaterState.status).toBe('ready')
    boxConfirmMock.mockResolvedValue(undefined)
    await relaunchToUpdate()
    expect(relaunchMock).toHaveBeenCalledTimes(2)
  })

  it.each(['downloading', 'ready'] as const)('R2 旧 check 迟到结果不得覆盖新 %s 操作或安装版本', async (phase) => {
    const oldDownload = vi.fn().mockResolvedValue(undefined)
    const newDownload = vi.fn().mockResolvedValue(undefined)
    const install = deferred<void>()
    oldDownload.mockReturnValueOnce(install.promise)
    checkMock.mockResolvedValueOnce({ ...makeUpdate({ version: '0.2.0' }), downloadAndInstall: oldDownload })
    await checkForUpdate({ silent: true })
    const click = notificationMock.mock.calls[0][0].onClick as () => void
    const late = deferred<unknown>()
    checkMock.mockReturnValueOnce(late.promise)
    const checking = checkForUpdate({ silent: true })
    click()
    click() // 同一通知重复点击不能产生第二次安装
    expect(oldDownload).toHaveBeenCalledTimes(1)
    boxConfirmMock.mockRejectedValue('cancel')
    if (phase === 'ready') {
      install.resolve(undefined)
      await vi.waitFor(() => expect(updaterState.status).toBe('ready'))
    }
    late.resolve({ ...makeUpdate({ version: '9.9.9' }), downloadAndInstall: newDownload })
    expect(await checking).toBe(false)
    expect(updaterState.status).toBe(phase)
    expect(updaterState.availableVersion).toBe('0.2.0')
    expect(notificationMock).toHaveBeenCalledTimes(1)
    if (phase === 'downloading') install.resolve(undefined)
    await vi.waitFor(() => expect(updaterState.status).toBe('ready'))
    await installPendingUpdate()
    expect(newDownload).not.toHaveBeenCalled()
  })

  it('R3 Error(cancel) 是异常，只有 EP cancel/close 字符串可当用户取消', async () => {
    checkMock.mockResolvedValue(makeUpdate())
    boxConfirmMock.mockRejectedValue(new Error('cancel'))
    expect(await checkForUpdate()).toBe(false)
    expect(messageErrorMock).toHaveBeenCalledWith('更新失败：cancel')
    expect(downloadAndInstallMock).not.toHaveBeenCalled()
    updaterState.status = 'ready'
    boxConfirmMock.mockRejectedValue(new Error('close'))
    await relaunchToUpdate()
    expect(messageErrorMock).toHaveBeenLastCalledWith('更新失败：close')
    expect(relaunchMock).not.toHaveBeenCalled()
  })

  it('R4 同步反馈异常仍通过公开 Promise 拒绝，不变成同步 throw', async () => {
    clearTauriRuntime()
    messageWarningMock.mockImplementationOnce(() => { throw new Error('feedback failed') })
    await expect(checkForUpdate()).rejects.toThrow('feedback failed')
  })

  it('R5 check 异常反馈抛错后单飞资格释放，没有 finally 派生未处理拒绝', async () => {
    checkMock.mockRejectedValueOnce(new Error('network failed'))
    messageErrorMock.mockImplementationOnce(() => { throw new Error('error feedback failed') })
    await expect(checkForUpdate()).rejects.toThrow('error feedback failed')
    checkMock.mockResolvedValueOnce(null)
    expect(await checkForUpdate()).toBe(false)
    expect(checkMock).toHaveBeenCalledTimes(2)
  })
})
