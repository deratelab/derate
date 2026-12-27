import { normalizeCategoryLookupKey } from '@/domain/part-number/category-labels'

/** BOM 字段角色（列名 → 语义；未登记列名为 `unknown`） */
export type BomFieldRole =
  | 'category'
  | 'series'
  | 'manufacturer'
  | 'quantity'
  | 'lineNumber'
  | 'referenceDesignator'
  | 'itemNumber'
  | 'manufacturerPartNumber'
  | 'package'
  | 'value'
  | 'tolerance'
  | 'power'
  /** 无修饰 current / 电流 → `effectiveCurrentLimit` */
  | 'current'
  /** `Irated` / 额定电流 → `ratedCurrent` */
  | 'ratedCurrent'
  /** `Isat` / 饱和电流 → `saturationCurrent` */
  | 'saturationCurrent'
  /** `Irms` / 温升电流 → `rmsCurrent` */
  | 'rmsCurrent'
  | 'dcr'
  | 'dielectric'
  | 'voltage'
  | 'tcr'
  | 'temperature'
  | 'compliance'
  | 'description'
  | 'remark'
  | 'unknown'

/** 类别同义词（唯一权威表已归 `category-detect.ts`；本模块经 `matchCategoryName` 复用，不另立表） */

/** 列名别名（键为归一化后的列名；只做精确匹配，避免跨字段解释） */
const FIELD_ROLE_ALIASES: ReadonlyArray<[BomFieldRole, readonly string[]]> = [
  ['category', ['category', 'type', '类别', '类型', '元件类别', '物料类别', '物料类型']],
  ['series', ['series', '系列', '产品系列', '厂商系列']],
  [
    'manufacturer',
    [
      'manufacturer',
      'mfr',
      'brand',
      'vendor',
      'maker',
      '厂商',
      '品牌',
      '制造商',
      '生产厂家',
      '厂家'
    ]
  ],
  ['quantity', ['quantity', 'qty', 'pcs', 'count', 'amount', '数量', '用量']],
  ['lineNumber', ['linenumber', 'line', 'no', 'seq', 'index', 'row', '行号', '序号', '项次']],
  [
    'referenceDesignator',
    ['referencedesignator', 'refdes', 'designator', 'reference', '位号', '元件位号', '元件编号']
  ],
  [
    'itemNumber',
    ['itemnumber', 'itemno', 'item', '物料编号', '物料号', '料号', '物料编码', '编号']
  ],
  [
    'manufacturerPartNumber',
    [
      'manufacturerpartnumber',
      'mpn',
      'mfrpartnumber',
      'mfrpn',
      '厂商料号',
      '制造商料号',
      '厂商型号',
      '厂牌料号'
    ]
  ],
  ['package', ['package', 'size', 'footprint', '封装', '尺寸', '封装尺寸', '规格尺寸']],
  [
    'value',
    [
      'value',
      'resistance',
      'inductance',
      'capacitance',
      'resistorvalue',
      '阻值',
      '电阻值',
      '感值',
      '电感值',
      '容值',
      '电容值',
      '标称值',
      '规格值',
      '参数'
    ]
  ],
  ['tolerance', ['tolerance', 'precision', 'tol', '精度', '公差', '误差']],
  ['power', ['power', 'wattage', 'ratedpower', '功率', '额定功率']],
  ['current', ['current', '电流']],
  ['ratedCurrent', ['ratedcurrent', 'irated', '额定电流']],
  ['saturationCurrent', ['saturationcurrent', 'isat', '饱和电流']],
  ['rmsCurrent', ['rmscurrent', 'irms', '温升电流', '热额定电流']],
  ['dcr', ['dcr', 'dccr', '直流电阻']],
  ['dielectric', ['dielectric', '介质', '材质', '电介质']],
  ['voltage', ['voltage', 'ratedvoltage', '耐压', '额定电压', '工作电压', '电压']],
  ['tcr', ['tcr', 'temperaturecoefficient', '温度系数', '电阻温度系数']],
  [
    'temperature',
    ['temperature', 'temperaturerange', 'operatingtemperature', '温度', '温度范围', '工作温度']
  ],
  ['compliance', ['compliance', 'rohs', 'rosh', '环保', '认证', '无铅']],
  [
    'description',
    [
      'description',
      'desc',
      'spec',
      'specs',
      'specification',
      'detail',
      'details',
      '描述',
      '规格',
      '规格描述',
      '详细信息',
      '物料描述',
      '名称'
    ]
  ],
  ['remark', ['remark', 'remarks', 'note', 'notes', 'comment', 'comments', '备注', '注释']]
]

const FIELD_ROLE_BY_ALIAS: ReadonlyMap<string, BomFieldRole> = new Map(
  FIELD_ROLE_ALIASES.flatMap(([role, aliases]) =>
    aliases.map((alias) => [normalizeCategoryLookupKey(alias), role] as const)
  )
)

/** 列名 → 字段角色（未登记为 `unknown`）；列名词形归一化复用类别查找同一实现 */
export function resolveBomFieldRole(name: string): BomFieldRole {
  return FIELD_ROLE_BY_ALIAS.get(normalizeCategoryLookupKey(name)) ?? 'unknown'
}
