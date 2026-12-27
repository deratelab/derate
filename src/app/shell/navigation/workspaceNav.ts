/**
 * 工作台导航投影（UI-1 §10.2）。
 *
 * 只把既有 `toolRegistry` 的结果投影为三个一级 Workspace；
 * **不新增第二套工具注册表**，不改 registry 顺序（Ctrl+1..5 仍指向原前五个工具）。
 *
 * active 状态由**实际匹配路由的 toolId/category** 派生，不独立保存 activeWorkspace。
 */
import type { InjectionKey, Ref } from 'vue'
import { tr } from '@/composables/useLocale'
import { translatedTool } from '@/app/router/tool-display'
import { ToolCategory, type ToolModule } from '@/types/tool'

/** 一级 Workspace 定义（冻结映射：category / 显示名 / 默认 tool id） */
export interface WorkspaceDef {
  /** 稳定标识（用默认 tool id，便于从路由派生 active） */
  id: string
  /** 侧栏显示名（只改显示名，不改 ToolCategory 全局标签） */
  label: string
  category: ToolCategory
  defaultToolId: string
  icon: string
  /** 该 Workspace 内的原工具（按 priority） */
  tools: ToolModule[]
}

/** 冻结的 Workspace 映射（顺序即侧栏展示顺序） */
const WORKSPACE_SPECS: ReadonlyArray<{
  id: string
  label: string
  category: ToolCategory
  defaultToolId: string
  icon: string
}> = [
  {
    id: 'part-selection',
    label: '物料选型',
    category: ToolCategory.PART_NUMBER,
    defaultToolId: 'part-selection',
    icon: 'ep:cpu'
  },
  {
    id: 'buck-calculator',
    label: '电路计算',
    category: ToolCategory.CIRCUIT_CALC,
    defaultToolId: 'buck-calculator',
    icon: 'ep:odometer'
  },
  {
    id: 'serial-port',
    label: '通讯调试',
    category: ToolCategory.COMMUNICATION,
    defaultToolId: 'serial-port',
    icon: 'ep:connection'
  }
]

/** 由可用工具构建三个 Workspace（缺少默认工具时仍保留入口，标为不可用）。 */
export function buildWorkspaces(availableTools: ToolModule[]): WorkspaceDef[] {
  const byCategory = new Map<ToolCategory, ToolModule[]>()
  for (const tool of availableTools) {
    const list = byCategory.get(tool.category) ?? []
    list.push(tool)
    byCategory.set(tool.category, list)
  }
  return WORKSPACE_SPECS.map((spec) => ({
    id: spec.id,
    label: spec.label,
    category: spec.category,
    defaultToolId: spec.defaultToolId,
    icon: spec.icon,
    tools: (byCategory.get(spec.category) ?? []).slice().sort((a, b) => a.priority - b.priority)
  }))
}

export interface ActiveNav {
  /** 命中的 Workspace id；未命中为 null */
  workspaceId: string | null
  /** 命中的 tool id；未命中为 null */
  toolId: string | null
}

/** 按 Router 已命中的注册路由解析 active，不把未注册子路径推断为 Workspace。 */
export function resolveActiveNav(availableTools: ToolModule[], routePath: string): ActiveNav {
  let matched: ToolModule | null = null
  for (const tool of availableTools) {
    if (routePath === tool.route) {
      matched = tool
      break
    }
  }
  if (!matched) return { workspaceId: null, toolId: null }
  const spec = WORKSPACE_SPECS.find((s) => s.category === matched!.category)
  return { workspaceId: spec ? spec.id : null, toolId: matched.id }
}

/** Workspace 默认目标路由（默认工具缺失时不可用 → null，不跳其他 Workspace）。 */
export function workspaceTargetRoute(workspace: WorkspaceDef): string | null {
  const tool = workspace.tools.find((t) => t.id === workspace.defaultToolId)
  return tool ? tool.route : null
}

/**
 * 电路计算画布内视觉分组定义（仅通过工具 ID 引用，与 toolRegistry 顺序彻底解耦）。
 *
 * 严禁据此重排 toolRegistry，确保 Ctrl+1..5（物料选型 / Buck / Boost / LC / RC）
 * 与 Ctrl+K 全量检索顺序不变。
 */
export interface CalculatorNavGroupSpec {
  id: string
  label: string
  items: ReadonlyArray<{ toolId: string; shortLabel: string }>
}

export interface CalculatorNavItem {
  toolId: string
  shortLabel: string
  name: string
  route: string
  description: string
}

export interface CalculatorNavGroup {
  id: string
  label: string
  items: CalculatorNavItem[]
}

export const CALCULATOR_CANVAS_GROUPS: ReadonlyArray<CalculatorNavGroupSpec> = [
  {
    id: 'power',
    label: '电源设计',
    items: [
      { toolId: 'buck-calculator', shortLabel: 'Buck' },
      { toolId: 'boost-calculator', shortLabel: 'Boost' },
      { toolId: 'ldo-calculator', shortLabel: 'LDO' }
    ]
  },
  {
    id: 'filter-snubber',
    label: '滤波与吸收',
    items: [
      { toolId: 'lc-filter-calculator', shortLabel: 'LC' },
      { toolId: 'class-d-lc-filter', shortLabel: 'Class-D' },
      { toolId: 'rc-snubber-calculator', shortLabel: 'RC 吸收' }
    ]
  },
  {
    id: 'resistor-network',
    label: '电阻网络',
    items: [{ toolId: 'resistor-network-calculator', shortLabel: '分压/限流/采样' }]
  }
]

/** 由可用工具按 ID 投影电路计算画布内分组导航（仅保留可用工具，不改注册表顺序）。 */
export function buildCalculatorNavGroups(availableTools: ToolModule[]): CalculatorNavGroup[] {
  const byId = new Map(availableTools.map((tool) => [tool.id, tool]))
  const groups: CalculatorNavGroup[] = []
  for (const spec of CALCULATOR_CANVAS_GROUPS) {
    const items: CalculatorNavItem[] = []
    for (const item of spec.items) {
      const tool = byId.get(item.toolId)
      if (!tool) continue
      const display = translatedTool(tool)
      items.push({
        toolId: tool.id,
        shortLabel:
          item.toolId === 'rc-snubber-calculator'
            ? tr(item.shortLabel, 'RC')
            : item.toolId === 'resistor-network-calculator'
              ? tr(item.shortLabel, 'Resistors')
              : item.shortLabel,
        name: display.name,
        route: tool.route,
        description: display.description
      })
    }
    if (items.length > 0) {
      groups.push({
        id: spec.id,
        label: tr(
          spec.label,
          (
            {
              power: 'Power',
              'filter-snubber': 'Filters',
              'resistor-network': 'Resistors'
            } as Record<string, string>
          )[spec.id] ?? spec.label
        ),
        items
      })
    }
  }
  return groups
}

export interface CalculatorNavDrawerContext {
  /** 是否处于半屏收起态（≤1080px），页头需显示内联目录触发按钮 */
  compact: Readonly<Ref<boolean>>
  /** 目录抽屉当前是否打开 */
  open: Readonly<Ref<boolean>>
  /** 切换目录抽屉开关 */
  toggle: () => void
  /** 关闭目录抽屉 */
  close: () => void
  /** 注册当前页头内联触发按钮，关闭抽屉时归还焦点 */
  registerTrigger: (el: HTMLButtonElement | null) => void
}

export const calculatorNavDrawerKey: InjectionKey<CalculatorNavDrawerContext> =
  Symbol('calculator-nav-drawer')

export { WORKSPACE_SPECS }
