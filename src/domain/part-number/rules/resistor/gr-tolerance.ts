/**
 * 鼎声 GR / AG 精度码的**唯一**映射定义：parser（`rules/resistor/index.ts`）与
 * consumer（`categories/resistor/encoding.ts`）共同引用本模块，
 * 避免两侧各持一套码表而再次漂移。
 *
 * 三个集合**必须分别表达**，不得互相伪装：
 *
 * 1. `GR_TOLERANCE_OFFICIAL` —— 官方 grammar。逐字取自 `QA-SP-001` Version N
 *    印刷页 1 `MANUFACTURER PART NO` 的 Tol. 行：`B=±0.1% / D=±0.5% / F=±1% / J=±5%`。
 *    Series Import 的 adapter / corpus 只按本集合断言「官方支持」。
 * 2. `GR_TOLERANCE_LEGACY_COMPAT` —— 运行时兼容集合。SI-1 基线即接受的码，
 *    **该来源的 Tol. 行未列出**。保留兼容解析是为了不破坏既有行为；
 *    不得据此把它当作官方支持。
 * 3. `GR_TOLERANCE_GENERATION_CODES` —— 「精度文本 → 码」生成料号时允许使用的码。
 *    B 虽已是官方码，但当前不在生成集合内：既有冻结行为要求 `±0.1%` 不生成料号
 *    （见 `tests/part-number/regen-pn.spec.ts` / `module.spec.ts`），
 *    放宽该行为需单独授权，不在本次范围。
 */
/** 官方 grammar 集合（QA-SP-001 Version N 印刷页 1 Tol. 行） */
export const GR_TOLERANCE_OFFICIAL: Readonly<Record<string, string>> = {
  B: '±0.1%',
  D: '±0.5%',
  F: '±1%',
  J: '±5%'
}

/** 历史运行时兼容集合（来源未列出；仅为不破坏既有解析行为而保留） */
export const GR_TOLERANCE_LEGACY_COMPAT: Readonly<Record<string, string>> = {
  G: '±2%',
  K: '±10%'
}

/** 运行时解析实际接受的码 = 官方 ∪ 历史兼容 */
export const GR_TOLERANCE_RUNTIME: Readonly<Record<string, string>> = {
  ...GR_TOLERANCE_OFFICIAL,
  ...GR_TOLERANCE_LEGACY_COMPAT
}

/** 运行时正则字符类（GR 与 AG 共用同一工厂） */
export const GR_TOLERANCE_RUNTIME_CLASS: string = Object.keys(GR_TOLERANCE_RUNTIME).join('')

/** 官方 grammar 正则字符类（adapter / corpus 断言「官方支持」时使用） */
export const GR_TOLERANCE_OFFICIAL_CLASS: string = Object.keys(GR_TOLERANCE_OFFICIAL).join('')

/**
 * 生成料号时允许的精度码（冻结的宽松子集，见文件头第 3 条）。
 * 由本集合 + `GR_TOLERANCE_RUNTIME` 推导文本→码映射，不另立码表。
 */
export const GR_TOLERANCE_GENERATION_CODES: readonly string[] = ['D', 'F', 'G', 'J', 'K']

/** 码 → 精度文本（parser 与 consumer 共用） */
export function grToleranceText(code: string): string | undefined {
  return GR_TOLERANCE_RUNTIME[code.toUpperCase()]
}

/** 文本 → 码的完整映射（生成集合内），供 UI 显示编码后缀与生成链路共用 */
export const GR_TOLERANCE_GENERATION_TEXT_TO_CODE: Readonly<Record<string, string>> =
  Object.fromEntries(
    GR_TOLERANCE_GENERATION_CODES.map((code) => [GR_TOLERANCE_RUNTIME[code], code])
  )
