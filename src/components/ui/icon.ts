/**
 * 工具图标工具
 *
 * 将工具注册表（types/tool.ts）中的 `ep:xxx` 图标名解析为
 * Element Plus 图标组件；解析失败时由调用方回退到名称首字符。
 */
import type { Component } from 'vue'
import {
  CollectionTag,
  Connection,
  Cpu,
  Filter,
  Grid,
  Headset,
  Link,
  Monitor,
  Odometer,
  OfficeBuilding,
  Reading,
  Search,
  Setting,
  Switch,
  SwitchButton,
  TrendCharts
} from '@element-plus/icons-vue'

/** Element Plus 图标注册表（key 为 `ep:` 前缀后的图标名） */
const EP_ICON_MAP: Readonly<Record<string, Component>> = {
  'collection-tag': CollectionTag,
  connection: Connection,
  cpu: Cpu,
  filter: Filter,
  grid: Grid,
  headset: Headset,
  link: Link,
  monitor: Monitor,
  odometer: Odometer,
  'office-building': OfficeBuilding,
  reading: Reading,
  search: Search,
  setting: Setting,
  switch: Switch,
  'switch-button': SwitchButton,
  'trend-charts': TrendCharts
}

/** `ep:` 前缀 */
const EP_PREFIX = 'ep:'

/**
 * 解析工具图标名 → Element Plus 图标组件。
 * 支持 `ep:xxx` 与裸组件名两种写法；未收录时返回 null。
 */
export function resolveToolIcon(icon: string): Component | null {
  if (!icon) return null
  const key = icon.startsWith(EP_PREFIX) ? icon.slice(EP_PREFIX.length) : icon
  return EP_ICON_MAP[key] ?? null
}

/** 图标回退文本（取名称首个可见字符） */
export function iconFallbackText(name: string): string {
  const trimmed = name.trim()
  return trimmed.charAt(0) || '?'
}
