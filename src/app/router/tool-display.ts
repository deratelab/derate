import { locale } from '@/composables/useLocale'

const englishDisplay: Readonly<Record<string, readonly [string, string]>> = {
  "part-selection": [
    "Electronic part selection",
    "Resistor, inductor and capacitor selection: parsing, specification matching and batch BOM (local export)"
  ],
  "buck-calculator": [
    "Buck calculator",
    "Buck converter parameters: inductor, capacitor and feedback resistor"
  ],
  "boost-calculator": [
    "Boost calculator",
    "Boost converter parameters: duty cycle, inductor and capacitor"
  ],
  "lc-filter-calculator": [
    "LC filter",
    "LC frequency and component values; loaded low-pass response"
  ],
  "rc-snubber-calculator": [
    "RC snubber",
    "Calculate RC snubber resistor and capacitor"
  ],
  "class-d-lc-filter": [
    "Class-D audio LC",
    "Speaker output filter design and loaded frequency response"
  ],
  "ldo-calculator": [
    "LDO power and thermal dissipation",
    "Fixed and adjustable LDO dropout, power, junction temperature and peripheral components"
  ],
  "resistor-network-calculator": [
    "Divider / limiter / sense resistor",
    "E24/E96 resistor networks and power derating"
  ],
  "serial-port": [
    "Serial communication",
    "Scan, open, send, receive and view Hex serial data"
  ],
  "desktop-settings": [
    "Settings",
    "Local desktop workbench settings"
  ],
  "manufacturers": [
    "Manufacturers",
    "Settings"
  ],
  "manufacturer-preferences": [
    "Manufacturer preferences",
    "Settings"
  ],
  "catalog-maintenance": [
    "Local Catalog",
    "Settings"
  ],
  "diagnostics": [
    "Diagnostics",
    "Settings"
  ],
  "shortcuts": [
    "Shortcuts",
    "Settings"
  ],
  "theme-light": [
    "Light theme",
    "Change appearance"
  ],
  "theme-dark": [
    "Dark theme",
    "Change appearance"
  ],
  "theme-system": [
    "System theme",
    "Change appearance"
  ],
  "buck-ripple-estimator": [
    "Buck ripple estimation",
    "Estimate output ripple with capacitor and ESR"
  ],
  "boost-ripple-estimator": [
    "Boost ripple estimation",
    "Estimate output ripple with capacitor and ESR"
  ]
}

export function translatedTool<T extends { id: string; name: string; description: string }>(entry: T): T {
  const display = englishDisplay[entry.id]
  return locale.value === 'en-US' && display ? { ...entry, name: display[0], description: display[1] } : entry
}

export function searchToolText(entry: {id: string; name: string; description: string; keywords?: string}): readonly (string | undefined)[] {
  return [entry.name, entry.description, entry.keywords, ...englishDisplay[entry.id] ?? []]
}
