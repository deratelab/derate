const inchToMetric = new Map([
  ['01005', '0402'],
  ['0201', '0603'],
  ['0402', '1005'],
  ['0603', '1608'],
  ['0805', '2012'],
  ['1206', '3216'],
  ['1210', '3225'],
  ['1812', '4532'],
  ['2010', '5025'],
  ['2220', '5750'],
  ['2512', '6432']
])
const PLAIN_EIA_FOOTPRINT =
  /^(?:(?:[^:]+:)?(?:EIA[-\s]*|[RCL][-_]?)?)?(01005|0201|0402|0603|0805|1206|1210|1812|2010|2220|2512)(?:[-_]?[RCL])?$/i
export function sizedFootprint(value: string): string | undefined {
  const paired = /(?:^|:)[RCL]_(\d{4,5})_(\d{4})Metric(?:$|_)/i.exec(value)
  if (paired) return inchToMetric.get(paired[1]) === paired[2] ? paired[1] : undefined
  const metric = /^(?:CAPC|RESC)(\d{4})X\d+N$/i.exec(value)
  if (metric) return [...inchToMetric].find(([, code]) => code === metric[1])?.[0]
  const inductor = /^([0-9]+(?:\.[0-9]+)?)\s*[x×]\s*([0-9]+(?:\.[0-9]+)?)\s*(?:mm)?$/i.exec(value)
  if (inductor) return `${inductor[1]}x${inductor[2]}mm`
  const plainEia = PLAIN_EIA_FOOTPRINT.exec(value)
  if (plainEia) return plainEia[1]
  return undefined
}
