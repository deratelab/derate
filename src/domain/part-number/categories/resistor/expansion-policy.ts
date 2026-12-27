import type { ResistorSpec } from './spec'
import { parsePower } from '@/shared/units/component-units'
import { getPower } from '../../package-config'
/** GR 命名规则合法封装（规格可还原为有效 GR 编码的判定；含 1812——包装码 T4） */
export const GR_SIZE_REGEX = /^(0105|0201|0402|0603|0805|1206|1210|1812|2010|2512)$/

/**
 * 电阻模糊搜索「维度展开」默认集：
 * - 封装集：0402 为默认基准 + 0201/0603 常见，按 0402 → 0201 → 0603 优先序；
 * - 精度集：±1%(F) / ±5%(J) 两种最常见精度，按 1% → 5% 优先序。
 */
const RESISTOR_DEFAULT_PACKAGES = ['0402', '0201', '0603'] as const
export const RESISTOR_DEFAULT_TOLERANCES = ['±1%', '±5%'] as const

/**
 * 功率需求动态扩充的封装候选池（GR 命名规则合法封装，01005 不提供电阻封装下拉，不纳入）。
 */
const GR_PACKAGE_POOL: readonly string[] = [
  '0201',
  '0402',
  '0603',
  '0805',
  '1206',
  '1210',
  '1812',
  '2010',
  '2512'
]

/**
 * 电阻维度展开封装集（额定功率 ≥ 需求功率）：
 * - 用户指定封装 → 仅该封装（既有行为）；
 * - 未指定封装且无功率需求 → 默认集 0402/0201/0603（既有行为）；
 * - 未指定封装且指定需求功率（spec.power>0）→ 封装集 = 额定功率 ≥ 需求功率的封装，
 *   按额定功率升序；满足集为空 → 回退默认集。
 */
export function resolveExpansionPackages(spec: ResistorSpec): readonly string[] {
  if (spec.package_) return [spec.package_]
  if (spec.power > 0) {
    const satisfying = GR_PACKAGE_POOL.filter((p) => {
      const rated = getPower(p, spec.resistance)
      return rated ? parsePower(rated) >= spec.power : false
    }).sort(
      (a, b) => parsePower(getPower(a, spec.resistance)) - parsePower(getPower(b, spec.resistance))
    )
    if (satisfying.length > 0) return satisfying
    return RESISTOR_DEFAULT_PACKAGES
  }
  return [...RESISTOR_DEFAULT_PACKAGES]
}
