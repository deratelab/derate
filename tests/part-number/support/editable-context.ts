import { CONTEXT_FILES, expectNonEmptyArray, fail, readFixture } from './editable-source'
import { asObject, expectExactKeys, expectNonEmptyString, expectString, expectStringArray } from './editable-shape'

export interface ControlledEntry {
  partNumber: string
  manufacturer: string
  category: 'resistor' | 'mlcc' | 'inductor'
  series: string
  description: string
  keywords: string[]
  specs: Record<string, string>
}

const FACT_SETS_FILE = CONTEXT_FILES.factSets
const factSetsRoot = asObject(readFixture(CONTEXT_FILES.factSets), FACT_SETS_FILE, '(root)')
expectExactKeys(factSetsRoot, ['factSets'], ['factSets'], FACT_SETS_FILE, '(root)')
const factSetsObject = asObject(factSetsRoot.factSets, FACT_SETS_FILE, 'factSets')
if (Object.keys(factSetsObject).length === 0) fail(FACT_SETS_FILE, 'factSets', '至少需要一个事实集')

export const factSets: Readonly<Record<string, readonly ControlledEntry[]>> = Object.fromEntries(
  Object.entries(factSetsObject).map(([setName, value]) => {
    if (!/^[a-zA-Z][a-zA-Z0-9]*$/.test(setName)) {
      fail(FACT_SETS_FILE, `factSets.${setName}`, '事实集名称必须为字母开头的驼峰标识')
    }
    const entries = expectNonEmptyArray(value, FACT_SETS_FILE, `factSets.${setName}`).map((raw, index) => {
      const where = `factSets.${setName}[${index}]`
      const item = asObject(raw, FACT_SETS_FILE, where)
      expectExactKeys(
        item,
        ['partNumber', 'manufacturer', 'category', 'series', 'description', 'keywords', 'specs'],
        ['partNumber', 'manufacturer', 'category', 'specs'],
        FACT_SETS_FILE,
        where
      )
      const category = expectNonEmptyString(item.category, FACT_SETS_FILE, `${where}.category`)
      if (!['resistor', 'mlcc', 'inductor'].includes(category)) {
        fail(FACT_SETS_FILE, `${where}.category`, `未知品类 "${category}"`)
      }
      const specs = asObject(item.specs, FACT_SETS_FILE, `${where}.specs`)
      for (const [name, specValue] of Object.entries(specs)) {
        if (typeof specValue !== 'string') {
          fail(FACT_SETS_FILE, `${where}.specs.${name}`, '必须为字符串')
        }
      }
      const partNumber = expectNonEmptyString(item.partNumber, FACT_SETS_FILE, `${where}.partNumber`)
      return {
        partNumber,
        manufacturer: expectNonEmptyString(item.manufacturer, FACT_SETS_FILE, `${where}.manufacturer`),
        category: category as ControlledEntry['category'],
        series: 'series' in item ? expectString(item.series, FACT_SETS_FILE, `${where}.series`) : '',
        description: 'description' in item ? expectString(item.description, FACT_SETS_FILE, `${where}.description`) : partNumber,
        keywords: 'keywords' in item ? expectStringArray(item.keywords, FACT_SETS_FILE, `${where}.keywords`, true) : [],
        specs: specs as Record<string, string>
      }
    })
    return [setName, entries]
  })
)

const REPRESENTATIVE_FILE = CONTEXT_FILES.representativePns
const representativeRoot = asObject(
  readFixture(CONTEXT_FILES.representativePns),
  REPRESENTATIVE_FILE,
  '(root)'
)
expectExactKeys(representativeRoot, ['representativePns'], ['representativePns'], REPRESENTATIVE_FILE, '(root)')
const representativeObject = asObject(representativeRoot.representativePns, REPRESENTATIVE_FILE, 'representativePns')
expectExactKeys(representativeObject, ['R3', 'L3', 'L3B', 'M3'], ['R3', 'L3', 'L3B', 'M3'], REPRESENTATIVE_FILE, 'representativePns')
export const representativePns: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(representativeObject).map(
    ([key, value]) => [key, expectNonEmptyString(value, REPRESENTATIVE_FILE, `representativePns.${key}`)]
  )
)
