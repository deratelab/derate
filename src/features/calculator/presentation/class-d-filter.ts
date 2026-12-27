import { classDTopologies } from '@/domain/electrical'

export const classDFilters = {
  single: { name: '单端 SE', ...classDTopologies.single },
  differential: { name: '桥接 · 跨线电容', ...classDTopologies.differential },
  ground: { name: '桥接 · 对地电容', ...classDTopologies.ground },
  hybrid: { name: '桥接 · 混合', ...classDTopologies.hybrid }
} as const

export {
  classDResponse,
  referenceClassDParts,
  type ClassDTopology,
  type ClassDResponse
} from '@/domain/electrical'
