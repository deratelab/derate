import type { ComputedRef } from 'vue'
import type { MaterialService } from '@/features/materials/application-service'
import type { materialSessionView } from './sessionView'
import type { UiRun } from './panels/ui-run'

/** 页面提供现有会话与执行边界。反馈过期只抑制提示，会话代次变化才使导入失效。 */
export interface SelectionActions {
  sessionView: ReturnType<typeof materialSessionView>
  application: MaterialService['application']
  busy: ComputedRef<boolean>
  act(
    action: (isCurrent: () => boolean, isSessionCurrent: () => boolean) => Promise<void>,
    onError?: (reason: string) => void,
    channel?: 'global' | 'bom'
  ): Promise<void>
  loadRun(rowId: string): Promise<UiRun>
  currentRun(run: UiRun): UiRun
}
