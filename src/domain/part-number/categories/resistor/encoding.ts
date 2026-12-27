/** GR/AG 纯编码与精度展示；规则与封装配置保持唯一来源。 */
import { getSpq } from '../../package-config'
import { GR_TOLERANCE_GENERATION_TEXT_TO_CODE } from '../../rules/resistor/gr-tolerance'

/**
 * 精度文本 → GR 编码字母（生成集合内的逆映射，与 category 的 GR 精度码表同源）。
 * 供规格匹配精度下拉显示带编码后缀（如 "±1% (F)"）与生成链路统一使用（实测反馈问题 4-2）。
 * 注意：`±0.1%` 已是官方码 `B`，但**不在生成集合内**（放宽需单独授权），故此处仍无对应项。
 */
export const GR_TOL_CODE_BY_TEXT: Readonly<Record<string, string>> =
  GR_TOLERANCE_GENERATION_TEXT_TO_CODE

/** 精度选项显示标签：有 GR 码的带后缀（"±1% (F)"），无 GR 码的原样返回（value 仍用纯文本 ±1%） */
export function toleranceDisplayLabel(tolerance: string): string {
  const code = GR_TOL_CODE_BY_TEXT[tolerance]
  return code ? `${tolerance} (${code})` : tolerance
}

/**
 * 精度文本 → GR 编码字符（D-1 修复）。
 *
 * 单一映射来源：与精度下拉标签 `toleranceDisplayLabel` 共用 `GR_TOL_CODE_BY_TEXT`，
 * 不再按 `includes` 子串顺序推断，避免「展示编码」与「生成料号编码」两套规则漂移。
 * 原实现 `includes('0.5')→D / includes('1')→F / includes('5')→J / 其它 F` 会把
 * `±10%`（命中 includes('1')）与 `±2%`（落默认值）都映射为 F，与下拉标签显示的 K / G 矛盾。
 * 生成集合外的精度返回 null；不得静默降级为 F(±1%)。
 * `±0.1%` 虽已是官方码 `B`，但不在生成集合内（放宽需单独授权），故仍返回 null。
 */
export function tolToGRCode(tolerance: string): string | null {
  return GR_TOL_CODE_BY_TEXT[tolerance] ?? null
}

/** 封装 → GR 包装码段（T + SPQ 编带代码；SPQ 为 package-config 唯一权威来源，实测反馈问题 3）：
 *  0201/0100/0105→B→'TB'、0402→A→'TA'、0603/0805/1206/1210→5→'T5'、1812/2010/2512→4→'T4'。
 *  未知封装（配置表无 SPQ）兜底 'T5'（历史默认）。 */
export function getPackageCode(size: string): string {
  const spq = getSpq(size)
  return spq ? `T${spq}` : 'T5'
}
