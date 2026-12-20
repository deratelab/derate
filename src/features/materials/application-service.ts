/**
 * 应用级唯一业务服务 owner。
 *
 * Worker / WorkbenchSession / MaterialApplication / FileService 随应用生命周期存在，首次使用时延迟创建。
 * 页面只订阅/解绑，普通导航不取消或释放运行任务；不建立第二状态 owner，
 * 也不用全路由缓存替代领域生命周期。
 * 应用退出（dispose）取消在途任务并保留迟到写保护；明确清空由 WorkbenchSession 的
 * generation / cancellations 拒绝迟到写，两者都不因普通导航触发。
 */
import { WorkbenchSession } from './workbench-session'
import { MaterialApplication, type BusinessContext } from './material-application'
import { createBusinessWorkerClient, type BusinessComputationPort } from './worker-client'
import { businessImportPort, saveBusinessExport } from '@/infrastructure/material-files/native'
import { FileService } from './files/client'
import { getCatalogApplication } from '@/features/catalog'
import { createManufacturerPolicySnapshot } from '@/domain/part-number/manufacturer-policy'
import { useDesktopSettingsStoreWithOut } from '@/features/settings/desktopSettings'

export interface MaterialService {
  readonly workspace: WorkbenchSession
  readonly computation: BusinessComputationPort & { dispose(): void }
  readonly application: MaterialApplication
  readonly files: FileService
  readonly saveSelectionExport: typeof saveBusinessExport
  /** 应用退出：取消在途任务、终止 Worker，保留迟到写守卫。 */
  dispose(): void
}

const EMPTY_FACTS: BusinessContext['facts'] = Object.freeze([])

function createService(): MaterialService {
  const settings = useDesktopSettingsStoreWithOut()
  settings.initialize()
  const workspace = new WorkbenchSession(() => ({
    revision: settings.revision,
    enabled: settings.config,
    preferred: settings.preferredManufacturers,
    columns: settings.selectionColumns
  }))
  const computation = createBusinessWorkerClient()
  const files = new FileService(businessImportPort)
  const catalog = getCatalogApplication()

  const application = new MaterialApplication(
    workspace,
    computation,
    (): BusinessContext => {
      const local = catalog.localProjectionForRun()
      return {
      facts: local?.facts ?? EMPTY_FACTS,
      catalogRules: local?.rules,
      policy: createManufacturerPolicySnapshot(
        settings.config,
        workspace.current.settings.revision
      ),
      preferredManufacturers: workspace.current.settings.preferred,
      // 唯一设置 owner：每次提交读取一次不可变偏好快照，不在此复制配置状态。
      recommendation: useDesktopSettingsStoreWithOut().recommendationSnapshot,
      recommendationNamespace: { kind: 'bundled' }
      }
    }
  )

  return {
    workspace,
    computation,
    application,
    files,
    saveSelectionExport: saveBusinessExport,
    dispose() {
      void application.dispose()
      workspace.dispose()
      computation.dispose()
      files.cancel()
    }
  }
}

let instance: MaterialService | null = null
let exitBound = false

/** 应用退出（窗口关闭）时取消在途任务并保留迟到写保护；普通路由导航不触发。 */
function bindAppExit(): void {
  if (exitBound || typeof window === 'undefined') return
  exitBound = true
  const release = () => disposeMaterialService()
  window.addEventListener('pagehide', release)
  window.addEventListener('beforeunload', release)
}

/** 延迟创建的唯一 owner；页面挂载/往返始终复用同一 Worker/WorkbenchSession/MaterialApplication。 */
export function getMaterialService(): MaterialService {
  if (!instance) {
    instance = createService()
    bindAppExit()
  }
  return instance
}

/** 应用退出或测试隔离时释放；之后再次访问才允许重建。 */
export function disposeMaterialService(): void {
  if (!instance) return
  instance.dispose()
  instance = null
}
