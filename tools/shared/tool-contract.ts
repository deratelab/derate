export type JsonRecord = Record<string, unknown>
export const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
export const hasOnlyKeys = (value: JsonRecord, keys: readonly string[]) =>
  Object.keys(value).every(key => keys.includes(key))
export const hasExactKeys = (value: JsonRecord, keys: readonly string[]) =>
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
export const isUint = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
export function assertActive(
  context: { readonly signal: { readonly aborted: boolean }; readonly deadline: number },
  now: () => number = () => performance.now()
): void {
  if (context.signal.aborted) throw new Error('cancelled')
  if (!(now() < context.deadline)) throw new Error('timeout')
}
export const PASSIVE_CATEGORIES = ['resistor', 'mlcc', 'inductor'] as const
export const ALL_CATEGORIES = [...PASSIVE_CATEGORIES, 'mcu', 'dcdc', 'ldo', 'charger'] as const
export const MCP_MATCH_MAX_PARTS = 200
export const CALCULATOR_INPUTS = {
  buck: ['vin', 'vout', 'iout', 'fsw', 'deltaIl', 'deltaVout', 'deltaVin', 'vref'],
  boost: ['vinMin', 'vinMax', 'vout', 'iout', 'fsw', 'deltaIl', 'deltaVout', 'vref'],
  snubber: ['fr', 'cp', 'vpeak', 'vdc', 'fsw']
} as const
export const POWER_FILTER_KEYS = [
  'inputMin', 'inputMax', 'outputVoltage', 'outputMode', 'outputCurrent', 'topology', 'maxDropout', 'dropoutTemperature'
] as const
