import { expect, it } from 'vitest'
import { toolRegistry } from '@/app/router/registry'
import { DEFAULT_TOOL_ROUTE } from '@/app/router/paths'
import { SETTINGS_ENTRY, SETTINGS_SECTIONS } from '@/app/router/settings-navigation'

it('无浏览器环境可读取导航声明，工具顺序、深链和公开设置入口稳定', () => {
  expect(DEFAULT_TOOL_ROUTE).toBe('/tools/part-number/selector')
  expect(toolRegistry.map(({ id, route }) => [id, route])).toEqual([
    ['part-selection', '/tools/part-number/selector'],
    ['buck-calculator', '/tools/circuit-calc/buck'],
    ['boost-calculator', '/tools/circuit-calc/boost'],
    ['lc-filter-calculator', '/tools/circuit-calc/lc-filter'],
    ['rc-snubber-calculator', '/tools/circuit-calc/rc-snubber'],
    ['class-d-lc-filter', '/tools/circuit-calc/class-d-lc'],
    ['ldo-calculator', '/tools/circuit-calc/ldo'],
    ['resistor-network-calculator', '/tools/circuit-calc/resistor-network'],
    ['serial-port', '/tools/communication/serial-port']
  ])
  expect(toolRegistry.every((tool) => typeof tool.component === 'function')).toBe(true)
  expect(SETTINGS_ENTRY).toMatchObject({ route: '/tools/settings', defaultModule: 'manufacturers' })
  expect(SETTINGS_SECTIONS.map(({ id }) => id)).toEqual([
    'manufacturers', 'manufacturer-preferences', 'catalog-maintenance', 'managed-mcp', 'diagnostics', 'shortcuts'
  ])
  expect(SETTINGS_SECTIONS.find(({ id }) => id === 'managed-mcp')?.label).toBe('受管 MCP')
  expect(SETTINGS_SECTIONS.find(({ id }) => id === 'catalog-maintenance')?.label).toBe('本地器件库')
})
