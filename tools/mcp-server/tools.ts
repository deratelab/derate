import type { CatalogBatchRequest, CatalogBatchResult } from './catalog-bridge'
import { businessTool } from './business-tools'
import { bomTool } from './bom-tool'
import { catalogTool } from './catalog-tools'
import { boundedToolError, type ToolContext, type ToolDefinition } from './protocol'

type Json = Record<string, unknown>
export type ReadCatalog = (request: CatalogBatchRequest) => Promise<CatalogBatchResult>
const integer = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER }
const text = { type: 'string', minLength: 1, maxLength: 512 }
const categories = { type: 'string', enum: ['resistor', 'mlcc', 'inductor'] }
const allCategories = { type: 'string', enum: [...categories.enum, 'mcu', 'dcdc', 'ldo', 'charger'] }
const closed = (properties: Json, required: string[] = []) =>
  ({ type: 'object', properties, required, additionalProperties: false })
// Some clients only expose top-level properties to the model. Keep the
// mutually exclusive branches for validators that support the full schema.
function choice(...variants: ReturnType<typeof closed>[]): Json {
  const properties: Json = {}
  for (const variant of variants) Object.assign(properties, variant.properties)
  for (const key of ['calculator', 'mode']) {
    if (key in properties) properties[key] = {
      type: 'string', enum: variants.map(v => (v.properties[key] as Json).const)
    }
  }
  if ('input' in properties) {
    const inputs = variants.map(v => v.properties.input as ReturnType<typeof closed>)
    properties.input = closed(Object.assign({}, ...inputs.map(input => input.properties)))
  }
  const required = variants[0].required.filter(key => variants.every(v => v.required.includes(key)))
  return { ...closed(properties, required), oneOf: variants }
}
const numbers = (keys: string[]) =>
  closed(Object.fromEntries(keys.map(key => [key, { type: 'number' }])), keys)
const calculator = (id: string, keys: string[]) => closed({
  calculator: { const: id }, input: numbers(keys)
}, ['calculator', 'input'])
const generation = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER }
const powerFields = closed(Object.fromEntries([
  'inputMin','inputMax','outputVoltage','outputMode','outputCurrent','topology','maxDropout','dropoutTemperature'
].map(key => [key, { type: 'string' }])))

export const toolDefinitions: readonly ToolDefinition[] = [
  {
    name: 'calculate_circuit',
    description: 'Calculate a Buck, Boost or RC snubber circuit from explicit SI numeric inputs. Read-only engineering estimate only; do not claim component selection, catalog verification, or procurement approval.',
    inputSchema: choice(
      calculator('buck', ['vin','vout','iout','fsw','deltaIl','deltaVout','deltaVin','vref']),
      calculator('boost', ['vinMin','vinMax','vout','iout','fsw','deltaIl','deltaVout','vref']),
      calculator('snubber', ['fr','cp','vpeak','vdc','fsw'])
    )
  },
  {
    name: 'parse_part_number',
    description: 'Parse one partNumber (with optional category) or match candidate partNumbers against category, coreValue and optional package. Rule output always has skuVerified: false and never checks the local Catalog. Do not claim a part exists, is verified, or is purchasable from rule results alone.',
    inputSchema: choice(
      closed({ partNumber: text, category: categories }, ['partNumber']),
      closed({ category: categories, coreValue: { type: 'number' }, package: { type: 'string', maxLength: 32 },
        partNumbers: { type: 'array', minItems: 1, maxItems: 200, items: text }
      }, ['category','coreValue','partNumbers'])
    )
  },
  {
    name: 'catalog_overview',
    description: 'Read the current generation, mounted package summaries and effective counts from the configured read-only local Catalog. Records with origin "embedded" are built-in virtual references and are not purchasable. Verified counts and desktopMountUsage are observations only, not procurement or selection authority.',
    inputSchema: closed({})
  },
  {
    name: 'catalog_query',
    description: 'Query the configured read-only local Catalog using generation from catalog_overview (lookup by partKeys, page by offset/limit, or power_filter for dcdc/ldo). Exclude recordStatus "tombstone", treat origin "embedded" as non-purchasable, and never imply ordering or automatic selection when canAutoSelectViaMcp is false. When complete is false or uncheckedCount > 0 do not claim absence or catalog-wide safety, and when evidenceIncluded is false do not claim original datasheets were verified.',
    inputSchema: choice(
      closed({ generation, mode: { const: 'lookup' }, partKeys: { type: 'array', minItems: 1, maxItems: 50,
        items: { type: 'string', minLength: 3, maxLength: 1085 } } }, ['generation','mode','partKeys']),
      closed({ generation, mode: { const: 'page' }, offset: integer,
        limit: { type: 'integer', minimum: 1, maximum: 50 } }, ['generation','mode','offset','limit']),
      closed({ generation, mode: { const: 'power_filter' }, category: { type: 'string', enum: ['dcdc','ldo'] },
        fields: powerFields, offset: integer }, ['generation','mode','category','fields'])
    )
  },
  {
    name: 'bom_precheck',
    description: 'Precheck up to 100 BOM lines or structured rows; set includeLocalCatalogRisks to true to check local Catalog risks using manufacturer and manufacturerPartNumber identities. Read-only precheck with no file edits or purchasing decisions. When complete is false or catalogStatus is not "checked", do not claim the full BOM is risk-free.',
    inputSchema: choice(
      closed({ lines: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'string', minLength: 1 } },
        includeLocalCatalogRisks: { type: 'boolean' }, generation }, ['lines']),
      closed({ rows: { type: 'array', minItems: 1, maxItems: 100,
        items: closed({ fields: { type: 'array', minItems: 1, maxItems: 256,
          items: closed({ name: { type: 'string', minLength: 1 }, value: { type: 'string' } }, ['name','value']) },
          category: allCategories }, ['fields']) }, includeLocalCatalogRisks: { type: 'boolean' }, generation }, ['rows'])
    )
  }
]

export async function runTool(name: string, args: Json, context: ToolContext, read: ReadCatalog): Promise<Json> {
  switch (name) {
    case 'calculate_circuit':
    case 'parse_part_number':
      return businessTool(name, args, context)
    case 'catalog_overview':
    case 'catalog_query':
      return catalogTool(name, args, context, read)
    case 'bom_precheck':
      return bomTool(args, context, read)
    default:
      return boundedToolError(name, 'invalid-input')
  }
}
