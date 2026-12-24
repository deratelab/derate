import type { CatalogBatchRequest, CatalogBatchResult } from './catalog-bridge'
import { businessTool } from './business-tools'
import { bomTool } from './bom-tool'
import { catalogTool } from './catalog-tools'
import { boundedToolError, type ToolContext, type ToolDefinition } from './protocol'

type Json = Record<string, unknown>
export type ReadCatalog = (request: CatalogBatchRequest) => Promise<CatalogBatchResult>
const integer = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER }
const text = { type: 'string', minLength: 1, maxLength: 512 }
const categories = { enum: ['resistor', 'mlcc', 'inductor'] }
const closed = (properties: Json, required: string[] = []): Json =>
  ({ type: 'object', properties, required, additionalProperties: false })
const choice = (...variants: Json[]): Json => ({ type: 'object', oneOf: variants })
const numbers = (keys: string[]): Json =>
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
    description: 'Calculate a Buck, Boost or RC snubber circuit from explicit numeric inputs. Read-only engineering estimate.',
    inputSchema: choice(
      calculator('buck', ['vin','vout','iout','fsw','deltaIl','deltaVout','deltaVin','vref']),
      calculator('boost', ['vinMin','vinMax','vout','iout','fsw','deltaIl','deltaVout','vref']),
      calculator('snubber', ['fr','cp','vpeak','vdc','fsw'])
    )
  },
  {
    name: 'parse_part_number',
    description: 'Parse a passive part number or match caller-supplied candidates. Rules are unverified and never confer selection authority.',
    inputSchema: choice(
      closed({ partNumber: text, category: categories }, ['partNumber']),
      closed({ category: categories, coreValue: { type: 'number' }, package: { type: 'string', maxLength: 32 },
        partNumbers: { type: 'array', minItems: 1, maxItems: 200, items: text }
      }, ['category','coreValue','partNumbers'])
    )
  },
  {
    name: 'catalog_overview',
    description: 'Show the generation, mounted package summaries and effective counts of the explicitly configured read-only local Catalog.',
    inputSchema: closed({})
  },
  {
    name: 'catalog_query',
    description: 'Look up exact Catalog identities, page effective records, or scan DC-DC/LDO specifications. Coverage is bounded; records never grant MCP trust.',
    inputSchema: choice(
      closed({ generation, mode: { const: 'lookup' }, partKeys: { type: 'array', minItems: 1, maxItems: 50,
        items: { type: 'string', minLength: 3, maxLength: 1085 } } }, ['generation','mode','partKeys']),
      closed({ generation, mode: { const: 'page' }, offset: integer,
        limit: { type: 'integer', minimum: 1, maximum: 50 } }, ['generation','mode','offset','limit']),
      closed({ generation, mode: { const: 'power_filter' }, category: { enum: ['dcdc','ldo'] },
        fields: powerFields, offset: integer }, ['generation','mode','category','fields'])
    )
  },
  {
    name: 'bom_precheck',
    description: 'Precheck at most 100 BOM rows, optionally with read-only Catalog risks. Does not make purchasing decisions or change any row.',
    inputSchema: choice(
      closed({ lines: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'string' } },
        includeLocalCatalogRisks: { type: 'boolean' }, generation }, ['lines']),
      closed({ rows: { type: 'array', minItems: 1, maxItems: 100,
        items: closed({ fields: { type: 'array', items: closed({ name: { type: 'string' }, value: { type: 'string' } }, ['name','value']) },
          category: categories }, ['fields']) }, includeLocalCatalogRisks: { type: 'boolean' }, generation }, ['rows'])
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
