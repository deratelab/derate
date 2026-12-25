import { plainMessageAt, t, type PlainLocaleMessageKey } from '@/composables/useLocale'

const toolDisplay: Readonly<Record<string, readonly [PlainLocaleMessageKey, PlainLocaleMessageKey]>> = {
  "part-selection": [
    "app.tool-part-selection-name",
    "app.tool-part-selection-description"
  ],
  "buck-calculator": [
    "app.tool-buck-calculator-name",
    "app.tool-buck-calculator-description"
  ],
  "boost-calculator": [
    "app.tool-boost-calculator-name",
    "app.tool-boost-calculator-description"
  ],
  "lc-filter-calculator": [
    "app.tool-lc-filter-calculator-name",
    "app.tool-lc-filter-calculator-description"
  ],
  "rc-snubber-calculator": [
    "app.tool-rc-snubber-calculator-name",
    "app.tool-rc-snubber-calculator-description"
  ],
  "class-d-lc-filter": [
    "app.tool-class-d-lc-filter-name",
    "app.tool-class-d-lc-filter-description"
  ],
  "ldo-calculator": [
    "app.tool-ldo-calculator-name",
    "app.tool-ldo-calculator-description"
  ],
  "resistor-network-calculator": [
    "app.tool-resistor-network-calculator-name",
    "app.tool-resistor-network-calculator-description"
  ],
  "serial-port": [
    "app.tool-serial-port-name",
    "app.tool-serial-port-description"
  ],
  "desktop-settings": [
    "app.settings",
    "app.tool-desktop-settings-description"
  ],
  "manufacturers": [
    "app.tool-manufacturers-name",
    "app.settings"
  ],
  "manufacturer-preferences": [
    "app.tool-manufacturer-preferences-name",
    "app.settings"
  ],
  "catalog-maintenance": [
    "app.tool-catalog-maintenance-name",
    "app.settings"
  ],
  "managed-mcp": [
    "settings.mcp-title",
    "app.settings"
  ],
  "diagnostics": [
    "app.tool-diagnostics-name",
    "app.settings"
  ],
  "shortcuts": [
    "app.tool-shortcuts-name",
    "app.settings"
  ],
  "theme-light": [
    "app.tool-theme-light-name",
    "app.tool-theme-light-description"
  ],
  "theme-dark": [
    "app.tool-theme-dark-name",
    "app.tool-theme-light-description"
  ],
  "theme-system": [
    "app.tool-theme-system-name",
    "app.tool-theme-light-description"
  ],
  "buck-ripple-estimator": [
    "app.tool-buck-ripple-estimator-name",
    "app.tool-buck-ripple-estimator-description"
  ],
  "boost-ripple-estimator": [
    "app.tool-boost-ripple-estimator-name",
    "app.tool-boost-ripple-estimator-description"
  ]
}

export function translatedTool<T extends { id: string; name: string; description: string }>(entry: T): T {
  const display = toolDisplay[entry.id]
  return display ? { ...entry, name: t(display[0]), description: t(display[1]) } : entry
}

export function searchToolText(entry: {id: string; name: string; description: string; keywords?: string}): readonly (string | undefined)[] {
  return [
    entry.name,
    entry.description,
    entry.keywords,
    ...(toolDisplay[entry.id]?.flatMap(key => [plainMessageAt('zh-CN', key), plainMessageAt('en-US', key)]) ?? [])
  ]
}
