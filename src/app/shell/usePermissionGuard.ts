/**
 * 工具可用性守卫
 *
 * 工具台零鉴权（登录方案 B）：不校验登录态，仅按离线兼容性过滤。
 */
import { computed } from 'vue'
import type { ToolModule } from '@/types/tool'

/** 过滤当前模式下可用的工具列表 */
export function useFilteredTools(tools: ToolModule[]) {
  return computed(() => {
    return tools.filter((tool) => tool.offlineCompatible)
  })
}
