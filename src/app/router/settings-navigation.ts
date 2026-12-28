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
  {
    id: 'catalog-maintenance',
    label: '本地器件库',
    keywords: 'Catalog 元器件库 数据包 ZIP 导入 重置 Seed'
  },
  { id: 'managed-mcp', label: 'MCP 服务', keywords: 'MCP AI Node 客户端 本地工具 managed client' },
  { id: 'diagnostics', label: '诊断信息', keywords: '诊断 日志' },
  { id: 'shortcuts', label: '快捷键', keywords: '快捷键 键盘 速查' }
] as const
