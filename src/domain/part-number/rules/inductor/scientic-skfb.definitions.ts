/**
 * Scientic / SKFB 模压功率电感料号规则（窄范围）
 *
 * 来源：`PART_NUMBER_SCIENTIC_SKFB_ENABLEMENT_PILOT`（Frozen planning 2026-09-29）。
 * 四份原厂单品规格书（`Specification for Approval`，制造方 `Scientic`，V2.0）各自给出
 * 一条 exact PN、Part No. Definition 与 Electrical Characteristics 表：
 *
 * | exact PN | Spec No. | Dimension 码 → 名义 L×W（高度不入 footprint） | 工艺码 | 证据类别 |
 * | --- | --- | --- | --- | --- |
 * | `SKFB160808PB2R2M` | `SE14010103-PB2R2M` | `160808` → 1.6×0.8mm（C 0.80 Max） | `PB` | 文本层逐字复核 |
 * | `SKFB201210PL1R0MH01` | `SE15010109-1R0MH01` | `201210` → 2.0×1.2mm（C 1.00Max） | `PL` | 文本层逐字复核 |
 * | `SKFB252010PL2R2M` | `SE15010106-PL2R2M` | `252010` → 2.5×2.0mm（C 1.00Max） | `PL` | 用户页级转录（图片型 PDF，见下） |
 * | `SKFB322512-2R2M` | `SE14010116-2R2M` | `322512` → 3.2×2.5mm（C 1.2） | `-` | 文本层逐字复核 |
 *
 * 证据类别：前三条与第四条来自 PDF 文本层逐字复核；`SKFB252010PL2R2M` 的规格书是
 * **图片型 PDF**（`pdftotext` 抽取 0 字节），其字段由 **user-provided page transcription /
 * visual confirmation**（原厂规格书第 1 / 4 / 6 页截图）提供，绑定同一份 PDF 的 SHA-256
 * 与物理页码。两类都属于 source-backed，但强度不同，逐字绑见
 * `docs/maintenance/evidence/part-number/new-brand-enablement/scientic-skfb/SOURCE_EVIDENCE.md` §2.4。
 *
 * 设计边界：
 * - **逐条精确枚举，不做任何笛卡尔组合**：本规则的唯一事实是「这四条 exact PN 已被
 *   原厂单品规格书证实」。因此每个 pattern 都锚定**一整条完整 PN 字面量**，
 *   而不是分别枚举「尺寸码 / 工艺码 / 感值码」再做组合。后者会把
 *   未证实组合（如 `SKFB160808PB1R0M`：`160808+PB` 只见过 `2R2`）误判为已证实。
 *   该约束不只是注释：`assertVerifiedTriple` 在运行时校验三段**整体**命中
 *   `SKFB_VERIFIED_PNS`，任何分段拼装路径都会立即抛错。
 * - **尺寸不外推**：六位 Dimension 码是 type code，不是「L×W×H」逐位拼接；
 *   高度（`C` 列，多为 `Max`）不进入名义 L×W。
 * - **`H01` 只属于 `SKFB201210PL1R0MH01`**：不泛化为 `Hxx`，也不允许其它感值码携带它
 *   （`SKFB201210PL2R2MH01` 必须拒绝）。`H01` 不产生任何能力值。
 * - 不接受小写变体，不截断尾段；也不依赖 parse 回调「返回 null」来拒绝
 *   （`PartPattern.parse` 契约要求返回 `ParsedParam[]`）。
 * - 解析成功 ≠ 可订购 SKU、可信库命中、generated 或 recommended。
 *
 * 不在此规则内：brochure 出现的其它布局（如 `SKFB201610PAR47M`、`SKFB201210-2R2M`）
 * 未逐条取得单品规格书核对，故不纳入；需要时另行 pilot。
 */

import { describeRule } from '../../rule-core/descriptions'
import type { ManufacturerRule, ParsedParam } from '../../types'

/** 经原厂单品规格书核对的 Dimension 码 → 名义 L×W footprint（只登记已核实项，不外推） */
const SKFB_VERIFIED_LXW: Record<string, string> = {
  // SKFB160808PB2R2M：Part No. Definition ② `1.6□0.8□0.8mm`；Product Size A 1.60±0.2 / B 0.80±0.2 / C 0.80 Max
  '160808': '1.6×0.8mm',
  // SKFB201210PL1R0MH01：② `2.0×1.2×1.0mm`；A 2.00±0.20 / B 1.20±0.20 / C 1.00Max
  '201210': '2.0×1.2mm',
  // SKFB252010PL2R2M：② `2.5×2.0×1.0mm`；A 2.50±0.20 / B 2.00±0.20 / C 1.00Max
  //   —— 来源为 user-provided page transcription（图片型 PDF 第 1/4/6 页），非文本层抽取，见 SOURCE_EVIDENCE.md §2.4
  '252010': '2.5×2.0mm',
  // SKFB322512-2R2M：② `3.2□2.5□1.2mm`；A 3.20±0.2 / B 2.50±0.2 / C 1.2
  '322512': '3.2×2.5mm'
}

/** 经原厂 Part No. Definition 第 ④ 项核对的感值码 → 标称值（`R` 即小数点） */
const SKFB_VERIFIED_INDUCTANCE: Record<string, string> = {
  '1R0': '1.0 μH',
  '2R2': '2.2 μH'
}

/**
 * 已证实的四条 exact PN 布局。
 *
 * **这是唯一的事实来源**：每条 entry 同时给出该 PN 的字面量、其 Dimension/工艺分段
 * 与感值码。正则由字面量整体锚定，因此任何不在表中的组合都不匹配——
 * 不存在「尺寸码 × 工艺码 × 感值码」的笛卡尔积。
 *
 * 来源表见文件头；`SKFB252010PL2R2M` 与其余三条并列，仅用于 corpus 正例（不入库）。
 * 其余三条证据来自 PDF 文本层逐字复核，`SKFB252010PL2R2M` 来自 user-provided page
 * transcription（图片型 PDF，见 SOURCE_EVIDENCE.md §2.4）——两条路径都 source-backed。
 */
const SKFB_VERIFIED_PNS: readonly {
  partNumber: string
  dimension: string
  process: 'PB' | 'PL' | '-'
  inductance: string
}[] = [
  { partNumber: 'SKFB160808PB2R2M', dimension: '160808', process: 'PB', inductance: '2R2' },
  // `H01` 只此一条：字面量已含后缀，不泛化 `Hxx`、不允许其它感值码携带它。
  { partNumber: 'SKFB201210PL1R0MH01', dimension: '201210', process: 'PL', inductance: '1R0' },
  // 无 `H01` 尾段的 PL 布局；证明 `252010+PL+2R2` 组合本身已证实（来源：用户页级转录）
  { partNumber: 'SKFB252010PL2R2M', dimension: '252010', process: 'PL', inductance: '2R2' },
  { partNumber: 'SKFB322512-2R2M', dimension: '322512', process: '-', inductance: '2R2' }
]

/** 分段三元组的规范化键（`dimension|process|inductance`） */
function tripleKey(dimensionCode: string, processCode: string, inductanceCode: string): string {
  return `${dimensionCode}|${processCode}|${inductanceCode}`
}

/**
 * 已证实三元组集合：由 `SKFB_VERIFIED_PNS` **派生**，不是独立白名单。
 *
 * 作用：把「不得做笛卡尔组合」从注释约定升级为**可执行不变量**。即使后续有人把
 * 调用点误改成按分段单独查表拼装，`assertVerifiedTriple` 也会立即抛错，
 * 而不是静默接受未证实组合。
 */
const SKFB_VERIFIED_TRIPLES: ReadonlySet<string> = new Set(
  SKFB_VERIFIED_PNS.map((pn) => tripleKey(pn.dimension, pn.process, pn.inductance))
)

const scienticSkfb: ManufacturerRule = {
  ...describeRule('scientic-skfb'),
  patterns: SKFB_VERIFIED_PNS.map((pn) => ({
    // 字面量整体锚定：`^` … `$` 之间是已证实 PN 的精确文本，无任何可选择分段。
    // 这是唯一的准入路径——不存在按分段枚举再组合的 pattern。
    regex: new RegExp(`^${pn.partNumber}$`),
    parse: (m: RegExpMatchArray): ParsedParam[] => {
      // 防御：锚定字面量理论上必然整体匹配；此处仅作一致性校验（宁可抛错也不臆测）
      if (m[0] !== pn.partNumber) {
        throw new Error(`SKFB rule: 锚定字面量失配 expected=${pn.partNumber} actual=${m[0]}`)
      }
      return buildParams(pn.dimension, pn.process, pn.inductance)
    }
  }))
}

/**
 * 断言给定三元组来自 `SKFB_VERIFIED_PNS` 的某条 entry。
 *
 * 这是「禁笛卡尔组合」的强制点：只有当 (dimension, process, inductance) 作为
 * **整体**在原厂规格书中被证实过才放行；任何由各分段表独立拼出的组合都会被拒绝。
 */
function assertVerifiedTriple(
  dimensionCode: string,
  processCode: string,
  inductanceCode: string
): void {
  if (!SKFB_VERIFIED_TRIPLES.has(tripleKey(dimensionCode, processCode, inductanceCode))) {
    throw new Error(
      `SKFB rule: 拒绝未证实的三段组合 dimension=${dimensionCode} process=${processCode} ` +
        `inductance=${inductanceCode}；本规则只接受原厂规格书逐条证实的完整 PN`
    )
  }
}

/** 由已验证分段构造参数列表；调用点保证各分段均来自白名单正则 */
function buildParams(
  dimensionCode: string,
  processCode: string,
  inductanceCode: string
): ParsedParam[] {
  // 先过三元组门槛，再查展示值：确保「组合合法性」与「字段展示」两件事都锚定同一事实来源
  assertVerifiedTriple(dimensionCode, processCode, inductanceCode)
  const lxw = SKFB_VERIFIED_LXW[dimensionCode]
  const inductance = SKFB_VERIFIED_INDUCTANCE[inductanceCode]
  // 防御：正则已枚举白名单，这里仅在常量表与正则不同步时触发（宁可抛错也不臆测）
  if (!lxw || !inductance) {
    throw new Error(
      `SKFB rule: 未登记的已验证分段 dimension=${dimensionCode} process=${processCode} inductance=${inductanceCode}`
    )
  }
  return [
    { name: '系列', value: 'SKFB', description: 'Scientic 模压功率电感' },
    { name: '尺寸', value: lxw, description: 'L×W mm（原厂名义尺寸，不含高度）' },
    { name: '电感量', value: inductance, description: '标称值' },
    {
      name: '精度',
      value: '±20%',
      description: processCode === '-' ? 'M（标准型）' : `M（工艺码 ${processCode}）`
    }
  ]
}

/** Shared immutable rule assets; registration belongs to the calling engine. */
export const ruleDefinitions: readonly ManufacturerRule[] = Object.freeze([scienticSkfb])
