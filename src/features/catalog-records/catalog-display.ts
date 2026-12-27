/**
 * Catalog 1.0 纯展示层格式化工具（只读投影）。
 *
 * - 统一处理本地时间格式化、关联文档编号/修订号拼接、原始规范字段提取，
 *   以及按 displayFields 顺序提取核心展示参数；
 * - 仅服务 UI 展示，不改动任何底层规格值、匹配评分、信任边界或导出契约。
 */
import type {
  CatalogCustomParameter,
  CatalogSchemaKey,
  LocalCatalogRecord
} from '@/features/catalog-records/local-catalog'
import { canonicalPackageCode } from '@/shared/units/component-units'

export function isIcSchemaKey(key: string): boolean {
  return key === 'mcu' || key === 'dcdc' || key === 'ldo' || key === 'charger'
}

/** 将 UTC ISO 时间戳格式化为本地时区可读时间；非法文本原样兜底。 */
export function formatLocalDateTime(iso: string | null | undefined): string {
  const text = (iso ?? '').trim()
  if (!text) return ''
  const date = new Date(text)
  if (Number.isNaN(date.getTime())) return text
  const pad = (n: number) => String(n).padStart(2, '0')
  const y = date.getFullYear()
  const m = pad(date.getMonth() + 1)
  const d = pad(date.getDate())
  const hh = pad(date.getHours())
  const mm = pad(date.getMinutes())
  const ss = pad(date.getSeconds())
  const offsetMin = -date.getTimezoneOffset()
  const sign = offsetMin >= 0 ? '+' : '-'
  const absMin = Math.abs(offsetMin)
  const oh = pad(Math.floor(absMin / 60))
  const om = pad(absMin % 60)
  const tz = om === '00' ? `UTC${sign}${oh}` : `UTC${sign}${oh}:${om}`
  return `${y}-${m}-${d} ${hh}:${mm}:${ss} (${tz})`
}

/** 拼接文档编号与修订号；任一项为空时省略分隔符，两项皆空返回空串。 */
export function formatDocumentMeta(doc: { docNo?: unknown; revision?: unknown }): string {
  return [doc.docNo, doc.revision]
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean)
    .join(' / ')
}

function recordSection(value: unknown): Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

// Keep the exact field path used by evidence, including user-defined suffixes.
export function rawCatalogParameters(
  record: Readonly<Record<string, unknown>>
): Array<{ field: string; value: string }> {
  const physical = recordSection(record.physical)
  const rawSpecs = recordSection(record.specs)
  const customParams = Array.isArray(rawSpecs.customParams)
    ? (rawSpecs.customParams as readonly CatalogCustomParameter[])
    : []
  const specsEntries = Object.entries(rawSpecs).filter(([key]) => key !== 'customParams')
  return [
    ...Object.entries(physical).map(([key, value]) => ({
      field: 'physical.' + key,
      value: String(value)
    })),
    ...specsEntries.map(([key, value]) => ({
      field: 'specs.' + key,
      value: String(value)
    })),
    ...customParams.map(({ key, label, value, unit }) => ({
      field: 'specs.customParams.' + key,
      value: label + ' · ' + value + (unit ? ' ' + unit : '')
    }))
  ]
}

export interface CatalogDisplayFieldRow {
  key: string
  label: string
  value: string
}

const DEFAULT_DISPLAY_FIELDS: Record<CatalogSchemaKey, readonly string[]> = {
  resistor: [
    'part.packageCode',
    'specs.resistanceOhm',
    'specs.tolerancePercent',
    'specs.ratedPowerW'
  ],
  mlcc: ['part.packageCode', 'specs.capacitanceF', 'specs.ratedVoltageV', 'specs.dielectric'],
  inductor: ['part.packageCode', 'specs.inductanceH', 'specs.ratedCurrentA', 'specs.dcrOhm'],
  mcu: [
    'part.packageCode',
    'specs.coreArchitecture',
    'specs.flashBytes',
    'specs.sramBytes',
    'specs.maxFrequencyHz'
  ],
  dcdc: [
    'part.packageCode',
    'specs.topology',
    'specs.inputVoltageMaxV',
    'specs.outputVoltageMinV',
    'specs.outputVoltageMaxV',
    'specs.outputCurrentMaxA'
  ],
  ldo: [
    'part.packageCode',
    'specs.inputVoltageMaxV',
    'specs.outputVoltageV',
    'specs.outputCurrentTypA',
    'specs.dropoutTypV'
  ],
  charger: [
    'part.packageCode',
    'specs.batteryChemistry',
    'specs.cellCount',
    'specs.chargeCurrentMaxA',
    'specs.terminationVoltageV',
    'specs.powerPath'
  ]
}

const FIELD_LABELS: Record<string, string> = {
  'part.packageCode': '封装',
  'part.lifecycleStatus': '生命周期',
  'part.rohsStatus': 'RoHS',
  'part.mslLevel': 'MSL 等级',
  'part.reachStatus': 'REACH',
  'part.qualificationGrade': '认证等级',
  'physical.lengthMm': '长度',
  'physical.widthMm': '宽度',
  'physical.heightMm': '高度',
  'physical.pitchMm': '引脚间距',
  'physical.pinCount': '引脚数',
  'physical.operatingMinC': '最低工作温度',
  'physical.operatingMaxC': '最高工作温度',
  'physical.operatingTemperatureReference': '温度基准',
  'specs.resistanceOhm': '阻值',
  'specs.tolerancePercent': '允差',
  'specs.ratedPowerW': '额定功率',
  'specs.tcrPpmPerC': '温度系数',
  'specs.capacitanceF': '容值',
  'specs.ratedVoltageV': '额定电压',
  'specs.dielectric': '介质',
  'specs.inductanceH': '电感量',
  'specs.dcrOhm': '直流电阻',
  'specs.ratedCurrentA': '额定电流',
  'specs.saturationCurrentA': '饱和电流',
  'specs.coreArchitecture': '内核架构',
  'specs.flashBytes': 'Flash 容量',
  'specs.sramBytes': 'SRAM 容量',
  'specs.maxFrequencyHz': '最高主频',
  'specs.supplyVoltageV': '工作电压',
  'specs.supplyVoltageMinV': '工作电压下限',
  'specs.supplyVoltageMaxV': '工作电压上限',
  'specs.gpioCount': 'GPIO 数量',
  'specs.adcCount': 'ADC 数量',
  'specs.adcChannels': 'ADC 通道数',
  'specs.adcResolutionBits': 'ADC 分辨率',
  'specs.topology': '拓扑结构',
  'specs.inputVoltageMinV': '输入电压下限',
  'specs.inputVoltageMaxV': '输入电压上限',
  'specs.outputVoltageV': '固定输出电压',
  'specs.outputVoltageMinV': '可调输出电压下限',
  'specs.outputVoltageMaxV': '可调输出电压上限',
  'specs.outputCurrentMaxA': '输出电流上限',
  'specs.outputCurrentTypA': '典型输出电流',
  'specs.outputMode': '输出模式',
  'specs.testInputVoltageV': '参考工况输入电压',
  'specs.testOutputVoltageV': '参考工况输出电压',
  'specs.testTemperatureC': '参考工况温度',
  'specs.dropoutTypV': '典型压差',
  'specs.dropoutTestCurrentA': '压差测试电流',
  'specs.dropoutTestOutputVoltageV': '压差测试输出电压',
  'specs.dropoutTestTemperatureC': '压差测试温度',
  'specs.batteryChemistry': '电池体系',
  'specs.cellCount': '电池节数',
  'specs.chargeCurrentMaxA': '充电电流上限',
  'specs.terminationVoltageV': '终止电压',
  'specs.powerPath': '集成电源路径'
}

const OPTION_LABELS: Record<string, Record<string, string>> = {
  'physical.operatingTemperatureReference': {
    ambient: '环境温度 (Ta)',
    junction: '结温 (Tj)',
    case: '壳温 (Tc)'
  },
  'specs.topology': {
    buck: '降压 (Buck)',
    boost: '升压 (Boost)',
    buck_boost: '升降压 (Buck-Boost)'
  },
  'specs.outputMode': {
    fixed: '固定输出',
    adjustable: '可调输出'
  },
  'specs.batteryChemistry': {
    li_ion: '锂离子 (Li-Ion)',
    li_polymer: '锂聚合物 (Li-Po)',
    lifepo4: '磷酸铁锂 (LiFePO4)'
  },
  'specs.powerPath': {
    present: '支持',
    absent: '不支持'
  }
}

const COMPLIANCE_LABELS: Record<string, string> = {
  compliant: '符合',
  non_compliant: '不符合',
  unknown: '未知'
}

const QUALIFICATION_LABELS: Record<string, string> = {
  'AEC-Q100': 'AEC-Q100',
  'AEC-Q200': 'AEC-Q200',
  'AEC-Q101': 'AEC-Q101',
  industrial: '工业级',
  commercial: '商规',
  unknown: '未知'
}

const LIFECYCLE_LABELS: Record<string, string> = {
  unknown: '未知',
  active: '在产',
  nrnd: '不推荐新设计',
  eol: '停产中',
  obsolete: '已停产'
}

export function catalogLifecycleLabel(status: unknown): string {
  return typeof status === 'string' && LIFECYCLE_LABELS[status] ? LIFECYCLE_LABELS[status] : '未知'
}

export function catalogQualificationLabel(grade: unknown): string {
  if (typeof grade !== 'string' || !grade.trim()) return ''
  return QUALIFICATION_LABELS[grade] ?? grade
}

function formatScaled(
  value: number,
  scales: readonly (readonly [string, number])[],
  precision = 4
): string {
  if (value === 0) return `0${scales[scales.length - 1][0]}`
  const match = scales.find(([, factor]) => Math.abs(value) >= factor) ?? scales[scales.length - 1]
  const [unit, factor] = match
  const raw = (value / factor).toFixed(precision).replace(/\.?0+$/, '')
  return `${raw === '-0' ? '0' : raw}${unit}`
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 && bytes % (1024 * 1024) === 0) return `${bytes / (1024 * 1024)}MB`
  if (bytes >= 1024 && bytes % 1024 === 0) return `${bytes / 1024}KB`
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2).replace(/\.?0+$/, '')}MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(2).replace(/\.?0+$/, '')}KB`
  return `${bytes}B`
}

function formatNumericField(path: string, value: number): string {
  if (!Number.isFinite(value)) return String(value)
  switch (path) {
    case 'specs.resistanceOhm':
    case 'specs.dcrOhm':
      return formatScaled(value, [
        ['MΩ', 1e6],
        ['kΩ', 1e3],
        ['Ω', 1],
        ['mΩ', 1e-3]
      ])
    case 'specs.capacitanceF':
      return formatScaled(value, [
        ['F', 1],
        ['mF', 1e-3],
        ['µF', 1e-6],
        ['nF', 1e-9],
        ['pF', 1e-12]
      ])
    case 'specs.inductanceH':
      return formatScaled(value, [
        ['H', 1],
        ['mH', 1e-3],
        ['µH', 1e-6],
        ['nH', 1e-9]
      ])
    case 'specs.tolerancePercent':
      return `±${Number(value.toFixed(3))}%`
    case 'specs.ratedPowerW': {
      const fractions: Record<string, string> = {
        '0.5': '1/2W',
        '0.25': '1/4W',
        '0.125': '1/8W',
        '0.1': '1/10W',
        '0.0625': '1/16W',
        '0.05': '1/20W',
        '0.03125': '1/32W'
      }
      return fractions[String(value)] ?? `${value}W`
    }
    case 'specs.tcrPpmPerC':
      return `${value} ppm/°C`
    case 'specs.flashBytes':
    case 'specs.sramBytes':
      return formatBytes(value)
    case 'specs.maxFrequencyHz':
      return formatScaled(
        value,
        [
          ['GHz', 1e9],
          ['MHz', 1e6],
          ['kHz', 1e3],
          ['Hz', 1]
        ],
        3
      )
    case 'specs.ratedCurrentA':
    case 'specs.saturationCurrentA':
    case 'specs.outputCurrentMaxA':
    case 'specs.outputCurrentTypA':
    case 'specs.chargeCurrentMaxA':
    case 'specs.dropoutTestCurrentA':
      return formatScaled(
        value,
        [
          ['A', 1],
          ['mA', 1e-3],
          ['µA', 1e-6]
        ],
        3
      )
    case 'specs.dropoutTypV':
      return formatScaled(
        value,
        [
          ['V', 1],
          ['mV', 1e-3]
        ],
        3
      )
    case 'specs.ratedVoltageV':
    case 'specs.supplyVoltageV':
    case 'specs.supplyVoltageMinV':
    case 'specs.supplyVoltageMaxV':
    case 'specs.inputVoltageMinV':
    case 'specs.inputVoltageMaxV':
    case 'specs.outputVoltageV':
    case 'specs.outputVoltageMinV':
    case 'specs.outputVoltageMaxV':
    case 'specs.testInputVoltageV':
    case 'specs.testOutputVoltageV':
    case 'specs.dropoutTestOutputVoltageV':
    case 'specs.terminationVoltageV':
      return `${Number(value.toFixed(4))}V`
    case 'specs.cellCount':
      return `${value} 节`
    case 'specs.adcResolutionBits':
      return `${value} bit`
    case 'physical.lengthMm':
    case 'physical.widthMm':
    case 'physical.heightMm':
    case 'physical.pitchMm':
      return `${Number(value.toFixed(4))} mm`
    case 'physical.operatingMinC':
    case 'physical.operatingMaxC':
    case 'specs.testTemperatureC':
    case 'specs.dropoutTestTemperatureC':
      return `${Number(value.toFixed(2))} °C`
    default:
      return String(value)
  }
}

export function catalogFieldLabel(path: string): string {
  return FIELD_LABELS[path] ?? path
}

/**
 * 按 record.displayFields 声明顺序解析核心参数列表；
 * 若 displayFields 缺省或空，按当前品类默认核心字段顺序回退。
 * 未填写的字段自动跳过，绝不伪造默认值。
 */
export function resolveCatalogDisplayFields(record: LocalCatalogRecord): CatalogDisplayFieldRow[] {
  const declared = record.displayFields
  const paths =
    Array.isArray(declared) && declared.length > 0
      ? (declared as readonly string[])
      : DEFAULT_DISPLAY_FIELDS[record.schemaKey]
  const specs = recordSection(record.specs)
  const physical = recordSection(record.physical)
  const customList: readonly CatalogCustomParameter[] = Array.isArray(specs.customParams)
    ? (specs.customParams as readonly CatalogCustomParameter[])
    : []
  const customByKey = new Map(customList.map((item) => [item.key, item]))
  const seen = new Set<string>()
  const rows: CatalogDisplayFieldRow[] = []

  for (const path of paths) {
    if (typeof path !== 'string' || !path.trim() || seen.has(path)) continue
    seen.add(path)

    if (path.startsWith('specs.customParams.')) {
      const customKey = path.slice('specs.customParams.'.length)
      const item = customByKey.get(customKey)
      if (!item || !item.value) continue
      const formatted = item.unit ? `${item.value} ${item.unit}` : item.value
      rows.push({ key: path, label: item.label || customKey, value: formatted })
      continue
    }

    if (path.startsWith('part.')) {
      const label = catalogFieldLabel(path)
      let value = ''
      if (path === 'part.packageCode') {
        value =
          typeof record.packageCode === 'string' && record.packageCode
            ? canonicalPackageCode(record.packageCode).replace(/^JEDEC-/i, '')
            : ''
      } else if (path === 'part.lifecycleStatus') {
        value =
          typeof record.lifecycleStatus === 'string'
            ? (LIFECYCLE_LABELS[record.lifecycleStatus] ?? '')
            : ''
      } else if (path === 'part.qualificationGrade') {
        value = catalogQualificationLabel(record.qualificationGrade)
      } else if (path === 'part.rohsStatus') {
        value =
          typeof record.rohsStatus === 'string' && record.rohsStatus
            ? (COMPLIANCE_LABELS[record.rohsStatus] ?? record.rohsStatus)
            : ''
      } else if (path === 'part.reachStatus') {
        value =
          typeof record.reachStatus === 'string' && record.reachStatus
            ? (COMPLIANCE_LABELS[record.reachStatus] ?? record.reachStatus)
            : ''
      } else if (path === 'part.mslLevel') {
        value =
          typeof record.mslLevel === 'string' && record.mslLevel
            ? record.mslLevel === 'na'
              ? '不适用'
              : `MSL ${record.mslLevel}`
            : ''
      }
      if (value) rows.push({ key: path, label, value })
      continue
    }

    if (path.startsWith('specs.') || path.startsWith('physical.')) {
      const [section, field] = path.split('.', 2)
      const raw = section === 'specs' ? specs[field] : physical[field]
      if (raw === null || raw === undefined || raw === '') continue
      const label = catalogFieldLabel(path)
      let value: string
      if (typeof raw === 'number') {
        value = formatNumericField(path, raw)
      } else if (typeof raw === 'string') {
        value = OPTION_LABELS[path]?.[raw] ?? raw
      } else {
        value = JSON.stringify(raw)
      }
      rows.push({ key: path, label, value })
    }
  }
  return rows
}
