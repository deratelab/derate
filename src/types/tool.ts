/**
 * 桌面工具注册类型定义
 *
 * 每个工具声明自己的：名称、图标、路由、离线兼容性、功能特性等。
 * 系统按离线兼容性过滤可用工具（工具台零鉴权，不校验登录态）。
 */

// ═══════════════════════════════════════════════════════════
// 工具分类
// ═══════════════════════════════════════════════════════════

/** 工具分类枚举 */
export enum ToolCategory {
  /** 料号解析 — 电感/电阻/MLCC 料号规则解析与批量转换 */
  PART_NUMBER = 'part-number',
  /** 电路计算 — DCDC/LC/RC 等电源电路计算工具 */
  CIRCUIT_CALC = 'circuit-calc',
  /** 通讯工具 — 串口/IIC/Modbus 等硬件通讯调试 */
  COMMUNICATION = 'communication'
}

/** 分类中文名映射 */
export const TOOL_CATEGORY_LABELS: Record<ToolCategory, string> = {
  [ToolCategory.PART_NUMBER]: '料号解析',
  [ToolCategory.CIRCUIT_CALC]: '电路计算',
  [ToolCategory.COMMUNICATION]: '通讯工具'
}

/** 分类排序权重（数字越小越靠前） */
export const TOOL_CATEGORY_ORDER: Record<ToolCategory, number> = {
  [ToolCategory.PART_NUMBER]: 0,
  [ToolCategory.CIRCUIT_CALC]: 1,
  [ToolCategory.COMMUNICATION]: 2
}

// ═══════════════════════════════════════════════════════════
// 工具模块定义
// ═══════════════════════════════════════════════════════════

/**
 * 工具功能特性标签
 *
 * 注意：桌面工具台「零价格、零鉴权」，已删除 'price' 与 'auth-required' 两成员。
 * 价格查询/导出与登录鉴权归属 front 后台 Web，不在桌面工具台能力边界内。
 */
export type ToolFeature = 'excel' | 'offline' | 'hardware'

/** 工具模块定义 */
export interface ToolModule {
  /** 工具唯一标识 */
  id: string
  /** 显示名称 */
  name: string
  /** 图标类名（Element Plus icon 或 ep: 前缀） */
  icon: string
  /** 路由路径 */
  route: string
  /** 工具描述 */
  description: string
  /** 工具分类 */
  category: ToolCategory
  /** 是否兼容离线模式 */
  offlineCompatible: boolean
  /** 排序优先级（数字越小越靠前，默认 99） */
  priority: number
  /** 功能特性标签 */
  features: ToolFeature[]
  /** 组件（懒加载） */
  component: () => Promise<unknown>
}

// ═══════════════════════════════════════════════════════════
// 运行时类型
// ═══════════════════════════════════════════════════════════

/** 运行时模式 */
export type AppMode = 'online' | 'offline'
