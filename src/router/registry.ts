import { ToolCategory, type ToolModule } from '@/types/tool'

/** 工具与设置共用的导航声明。读取元数据不创建 Router 或浏览器历史。 */
export const DEFAULT_TOOL_ROUTE = '/tools/part-number/selector'
export const MATERIAL_TOOL_ROUTE_NAME = 'Tool_part-selection'

// Ctrl+1..5 按离线工具的注册顺序投影，组件仅在进入路由时加载。
export const toolRegistry: ToolModule[] = [
  // ═══════════════════════════════════════════════════════
  // 料号解析 (PART_NUMBER)
  // ═══════════════════════════════════════════════════════
  {
    id: 'part-selection',
    name: '电子物料选型',
    icon: 'ep:search',
    route: DEFAULT_TOOL_ROUTE,
    description: '电阻/电感/电容三模块选型：解析 / 规格匹配 / BOM 批量匹配（本地导出）',
    category: ToolCategory.PART_NUMBER,
    offlineCompatible: true,
    priority: 10,
    features: ['offline', 'excel'],
    component: () => import('@/views/tools/part-number/PartSelectionTool.vue')
  },

  // ═══════════════════════════════════════════════════════
  // 电路计算 (CIRCUIT_CALC)
  // ═══════════════════════════════════════════════════════
  {
    id: 'buck-calculator',
    name: 'Buck 计算器',
    icon: 'ep:odometer',
    route: '/tools/circuit-calc/buck',
    description: 'DCDC Buck 降压电路参数计算：电感/电容/反馈电阻',
    category: ToolCategory.CIRCUIT_CALC,
    offlineCompatible: true,
    priority: 20,
    features: ['offline'],
    component: () => import('@/views/tools/circuit-calc/BuckCalculator.vue')
  },
  {
    id: 'boost-calculator',
    name: 'Boost 计算器',
    icon: 'ep:trend-charts',
    route: '/tools/circuit-calc/boost',
    description: 'DCDC Boost 升压电路参数计算：占空比/电感/电容',
    category: ToolCategory.CIRCUIT_CALC,
    offlineCompatible: true,
    priority: 21,
    features: ['offline'],
    component: () => import('@/views/tools/circuit-calc/BoostCalculator.vue')
  },
  {
    id: 'lc-filter-calculator',
    name: 'LC 滤波器',
    icon: 'ep:filter',
    route: '/tools/circuit-calc/lc-filter',
    description: 'LC 特征频率与元件值互算、带载低通频响',
    category: ToolCategory.CIRCUIT_CALC,
    offlineCompatible: true,
    priority: 22,
    features: ['offline'],
    component: () => import('@/views/tools/circuit-calc/LcFilterCalculator.vue')
  },
  {
    id: 'rc-snubber-calculator',
    name: 'RC 吸收电路',
    icon: 'ep:switch',
    route: '/tools/circuit-calc/rc-snubber',
    description: 'RC Snubber 吸收电路 R/C 值计算',
    category: ToolCategory.CIRCUIT_CALC,
    offlineCompatible: true,
    priority: 23,
    features: ['offline'],
    component: () => import('@/views/tools/circuit-calc/RcSnubberCalculator.vue')
  },
  {
    id: 'class-d-lc-filter',
    name: 'Class-D 音频 LC',
    icon: 'ep:headset',
    route: '/tools/circuit-calc/class-d-lc',
    description: '扬声器输出滤波器选值与多负载幅频比较',
    category: ToolCategory.CIRCUIT_CALC,
    offlineCompatible: true,
    priority: 25,
    features: ['offline'],
    component: () => import('@/views/tools/circuit-calc/ClassDFilterDesigner.vue')
  },
  {
    id: 'ldo-calculator',
    name: 'LDO 功耗与热耗散',
    icon: 'ep:switch-button',
    route: '/tools/circuit-calc/ldo',
    description: '固定/可调 LDO 压差、功耗、结温与外围电容/分压电阻计算',
    category: ToolCategory.CIRCUIT_CALC,
    offlineCompatible: true,
    priority: 26,
    features: ['offline'],
    component: () => import('@/views/tools/circuit-calc/LdoCalculator.vue')
  },
  {
    id: 'resistor-network-calculator',
    name: '分压/限流/采样电阻',
    icon: 'ep:grid',
    route: '/tools/circuit-calc/resistor-network',
    description: '分压网络、限流与电流采样电阻的 E24/E96 标准值及功耗降额计算',
    category: ToolCategory.CIRCUIT_CALC,
    offlineCompatible: true,
    priority: 27,
    features: ['offline'],
    component: () => import('@/views/tools/circuit-calc/ResistorNetworkCalculator.vue')
  },

  // ═══════════════════════════════════════════════════════
  // 通讯工具 (COMMUNICATION)
  // ═══════════════════════════════════════════════════════
  {
    id: 'serial-port',
    name: '串口调试',
    icon: 'ep:connection',
    route: '/tools/communication/serial-port',
    description: '串口通讯调试：扫描/打开/收发数据/Hex 显示',
    category: ToolCategory.COMMUNICATION,
    offlineCompatible: true,
    priority: 30,
    features: ['offline', 'hardware'],
    component: () => import('@/views/tools/SerialPortTool.vue')
  }
]

// 设置是独立系统页面，不占用工具序号。
export const SETTINGS_ENTRY = {
  route: '/tools/settings',
  name: 'DesktopSettings',
  label: '设置',
  title: '全局设置',
  icon: 'ep:setting',
  defaultModule: 'manufacturers'
} as const

export const SETTINGS_SECTIONS = [
  { id: 'manufacturers', label: '厂家管理', keywords: '厂家 准入' },
  { id: 'manufacturer-preferences', label: '厂家偏好', keywords: '偏好 推荐' },
  { id: 'catalog-maintenance', label: '本地器件库', keywords: 'Catalog 元器件库 数据包 ZIP 导入 重置 Seed' },
  { id: 'diagnostics', label: '诊断信息', keywords: '诊断 日志' },
  { id: 'shortcuts', label: '快捷键', keywords: '快捷键 键盘 速查' }
] as const
