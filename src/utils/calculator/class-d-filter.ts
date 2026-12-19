import { positive } from './common'
import { calculateLc, calculateLcResponse } from './lc-filter'

export const classDFilters = {
  single: { name: '单端 SE', bridge: false, cg: true, cbtl: false },
  differential: { name: '桥接 · 跨线电容', bridge: true, cg: false, cbtl: true },
  ground: { name: '桥接 · 对地电容', bridge: true, cg: true, cbtl: false },
  hybrid: { name: '桥接 · 混合', bridge: true, cg: true, cbtl: true }
} as const
export type ClassDTopology = keyof typeof classDFilters

function topologyFields(topology: ClassDTopology) {
  if (!Object.prototype.hasOwnProperty.call(classDFilters, topology))
    throw new Error('未知 Class-D 滤波接法')
  return classDFilters[topology]
}

/** SI units. In a symmetric bridge, use one physical arm and half the speaker resistance. */
export function referenceClassDParts(
  topology: ClassDTopology,
  load: number,
  frequency: number,
  q: number
) {
  const mode = topologyFields(topology)
  const r = positive(positive(load, '设计负载') / (mode.bridge ? 2 : 1), '等效设计负载')
  const omega = positive(2 * Math.PI * positive(frequency, '目标特征频率'), '角频率')
  positive(q, '目标 Q')
  const l = positive(r / omega / q, '参考电感')
  const c = positive(q / omega / r, '参考等效电容')
  // Workbook D35/D37: hybrid uses one Cg per arm, Cg = 0.2 × Cbtl.
  const cbtl = mode.cbtl ? positive(c / (topology === 'hybrid' ? 2.2 : 2), '跨线电容') : null
  const cg = mode.cg ? (cbtl === null ? c : positive(cbtl / 5, '对地电容')) : null
  return { l, cg, cbtl }
}

export function classDResponse(
  topology: ClassDTopology,
  l: number,
  cg: number,
  cbtl: number,
  load: number
) {
  const mode = topologyFields(topology)
  const c =
    (mode.cg ? positive(cg, '每臂对地电容') : 0) + (mode.cbtl ? 2 * positive(cbtl, '跨线电容') : 0)
  const network = calculateLc({ mode: 'calc-fc', fc: 0, l, c, z: 0 })
  const resistance = positive(
    positive(load, '扬声器负载') / (mode.bridge ? 2 : 1),
    '等效扬声器负载'
  )
  const response = calculateLcResponse(network, resistance)
  return { ...response, q: positive(1 / response.dampingTerm, '实际 Q'), load }
}

export type ClassDResponse = ReturnType<typeof classDResponse>
