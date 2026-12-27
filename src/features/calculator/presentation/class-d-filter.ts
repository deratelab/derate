import { t } from '@/composables/useLocale'
import { classDTopologies } from '@/domain/electrical'

export const classDFilters = {
  single: {
    get name() {
      return t('calculator.single-ended-se')
    },
    ...classDTopologies.single
  },
  differential: {
    get name() {
      return t('calculator.bridge-differential-capacitance')
    },
    ...classDTopologies.differential
  },
  ground: {
    get name() {
      return t('calculator.bridge-shunt-capacitance')
    },
    ...classDTopologies.ground
  },
  hybrid: {
    get name() {
      return t('calculator.bridge-mixed')
    },
    ...classDTopologies.hybrid
  }
} as const

export {
  classDResponse,
  referenceClassDParts,
  type ClassDTopology,
  type ClassDResponse
} from '@/domain/electrical'
