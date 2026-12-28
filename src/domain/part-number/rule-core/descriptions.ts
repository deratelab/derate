import type { ManufacturerRule } from '../types'

// Shared by the executable definitions and the settings page, which needs no decoders.
export const ruleDescriptions = {
  'murata-lqh': { manufacturer: 'Murata (村田)', category: 'inductor', series: 'LQH 绕线功率电感' },
  'murata-lqw': { manufacturer: 'Murata (村田)', category: 'inductor', series: 'LQW 绕线高频电感' },
  'murata-general-inductor': {
    manufacturer: 'Murata (村田)',
    category: 'inductor',
    series: '通用料号'
  },
  'tdk-vls': { manufacturer: 'TDK', category: 'inductor', series: 'VLS 金属功率电感' },
  'tdk-clf': { manufacturer: 'TDK', category: 'inductor', series: 'CLF 绕线功率电感' },
  'tdk-spm': { manufacturer: 'TDK', category: 'inductor', series: 'SPM 大电流功率电感' },
  'wurth-we': { manufacturer: 'Würth Elektronik', category: 'inductor', series: 'WE 系列功率电感' },
  'sunlord-swpa': { manufacturer: 'Sunlord (顺络)', category: 'inductor', series: 'SWPA 功率电感' },
  'scientic-skfb': { manufacturer: 'Scientic', category: 'inductor', series: 'SKFB' },
  'rc-reel-series': {
    manufacturer: 'Yageo (国巨)',
    category: 'resistor',
    series: 'RC 厚膜 (卷盘 07/13)'
  },
  'uniohm-std': {
    manufacturer: 'UniOhm (厚声)',
    category: 'resistor',
    series: '厚膜电阻 (标准料号)'
  },
  'yageo-rl': { manufacturer: 'Yageo (国巨)', category: 'resistor', series: 'RL 精密厚膜' },
  'ms-metal-strip': {
    manufacturer: 'UniOhm (厚声)',
    category: 'resistor',
    series: '金属模压/合金 (Metal Strip)'
  },
  'uniohm-cs': { manufacturer: 'UniOhm (厚声)', category: 'resistor', series: 'CS 合金/低阻' },
  'cr-13-series': { manufacturer: 'LIZ (丽智电子)', category: 'resistor', series: 'CR 贴片电阻' },
  'dingsheng-gr': { manufacturer: 'GaintOhm (鼎声)', category: 'resistor', series: 'GR 厚膜电阻' },
  'dingsheng-ag': {
    manufacturer: 'GaintOhm (鼎声)',
    category: 'resistor',
    series: 'AG 车规级厚膜电阻'
  },
  'yageo-rc': { manufacturer: 'Yageo (国巨)', category: 'resistor', series: 'RC/AC 厚膜电阻' },
  uniohm: { manufacturer: 'UniOhm (厚声)', category: 'resistor', series: '厚膜电阻' },
  'samsung-rc': { manufacturer: 'Samsung (三星)', category: 'resistor', series: 'RC 厚膜电阻' },
  'vishay-crcw': { manufacturer: 'Vishay', category: 'resistor', series: 'CRCW 厚膜' },
  fenghua: { manufacturer: 'Fenghua (风华高科)', category: 'resistor', series: '厚膜电阻' },
  ralec: { manufacturer: 'Ralec (旺诠)', category: 'resistor', series: 'RTT 厚膜' },
  walsin: { manufacturer: 'Walsin (华新科)', category: 'resistor', series: 'WR 厚膜' },
  cctc: { manufacturer: 'CCTC (三环)', category: 'resistor', series: 'TC 厚膜' },
  'murata-grm': { manufacturer: 'Murata (村田)', category: 'mlcc', series: 'GRM 通用MLCC' },
  'samsung-cl': { manufacturer: 'Samsung (三星)', category: 'mlcc', series: 'CL 通用MLCC' },
  'tdk-c': { manufacturer: 'TDK', category: 'mlcc', series: 'C 通用MLCC' },
  'yageo-cc': { manufacturer: 'Yageo (国巨)', category: 'mlcc', series: 'CC 通用MLCC' },
  'cctc-mlcc': { manufacturer: 'CCTC (三环)', category: 'mlcc', series: 'TCC' }
} as const satisfies Record<string, Pick<ManufacturerRule, 'manufacturer' | 'category' | 'series'>>

export function describeRule(id: keyof typeof ruleDescriptions) {
  return { id, ...ruleDescriptions[id] }
}

export const cctcDielectrics = Object.freeze(['C0G', 'X7R', 'X6T', 'X5R', 'X7S', 'X7T', 'X6S'])
