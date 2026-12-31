import { CHIP_EIA_METRIC_PAIRS, MLCC_1808_METRIC, MLCC_PACKAGE_OPTIONS } from '@/shared/units'

const PLAIN_EIA_FOOTPRINT = new RegExp(
  `^(?:(?:[^:]+:)?(?:EIA[-\\s]*|([RCL])[-_]?)?)?(${MLCC_PACKAGE_OPTIONS.join('|')})(?:[-_]?([RCL]))?$`,
  'i'
)
export function sizedFootprint(value: string, category?: string): string | undefined {
  const paired = /(?:^|:)([RCL])_(\d{4,5})_(\d{4})Metric(?:$|_)/i.exec(value)
  if (paired) {
    if (paired[2] === '1808')
      return paired[1].toUpperCase() === 'C' &&
        (!category || category === 'mlcc') &&
        paired[3] === MLCC_1808_METRIC
        ? '1808'
        : undefined
    if (
      paired[2] === '2220' &&
      (paired[1].toUpperCase() !== 'C' || (category && category !== 'mlcc'))
    )
      return undefined
    return CHIP_EIA_METRIC_PAIRS.get(paired[2]) === paired[3] ? paired[2] : undefined
  }
  const metric = /^(CAPC|RESC)(\d{4})X\d+N$/i.exec(value)
  if (metric) {
    if (metric[2] === MLCC_1808_METRIC || metric[2] === CHIP_EIA_METRIC_PAIRS.get('2220'))
      return metric[1].toUpperCase() === 'CAPC' && (!category || category === 'mlcc')
        ? metric[2] === MLCC_1808_METRIC
          ? '1808'
          : '2220'
        : undefined
    return [...CHIP_EIA_METRIC_PAIRS].find(([, code]) => code === metric[2])?.[0]
  }
  const inductor = /^([0-9]+(?:\.[0-9]+)?)\s*[x×]\s*([0-9]+(?:\.[0-9]+)?)\s*(?:mm)?$/i.exec(value)
  if (inductor) return `${inductor[1]}x${inductor[2]}mm`
  const plain = PLAIN_EIA_FOOTPRINT.exec(value)
  if (!plain) return undefined
  if (
    ['1808', '2220'].includes(plain[2]) &&
    ((category && category !== 'mlcc') ||
      [plain[1], plain[3]].some((prefix) => prefix && prefix.toUpperCase() !== 'C'))
  )
    return undefined
  return plain[2]
}
