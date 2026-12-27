/**
 * CCTC / 三环 MLCC（TCC 系列）料号规则（窄范围）
 *
 * 来源：`PART_NUMBER_CCTC_MLCC_ENABLEMENT_PILOT`（Frozen planning 2026-09-30）；
 * 上游来源确认见
 * `docs/maintenance/evidence/part-number/cctc-mlcc-sku-source-confirmation/SOURCE_CONFIRMATION.md`。
 *
 * 原厂证据：承认书 `DRAAW108N/0`（`产品规格：通用系列`），56 物理页，
 * SHA-256 `B2DF0ACDC0462DAAB468502151C77AE88D3FD5A5E101254E6079D3FAFACFAC4E`。
 *
 * | 完整 PN | 证据形态 | 原厂定位 | 字段 |
 * | --- | --- | --- | --- |
 * | `TCC0603X7R104K500CT` | 通用系列承认书 / **reel-label example** | 物理页 48（印刷 47）Reel Label 标签图形 | `0603` / `X7R` / `104`=100nF / `K`=±10% / `500`=50V |
 * | `TCC0603X5R106M6R3CT` | 通用系列承认书 / **curve example** | 物理页 56（印刷 55）特性曲线（示例行 + 4 张曲线标题） | `0603` / `X5R` / `106`=10μF / `M`=±20% / `6R3`=6.3V |
 * | `TCC0603COG821J101CT` | DRAAW108M/1-2023 | 物理页 1、5、6 | `0603` / `COG` / `821`=820pF / `J`=±5% / `101`=100V |
 * | `TCC0603X5R106M250CT` | DRAAW108N/1-2025 | 物理页 1、5、6 | `0603` / `X5R` / `106`=10μF / `M`=±20% / `250`=25V |
 *
 * 八段结构见承认书物理页 7：`TCC | 尺寸 | 介质 | 容值 | 容差 | 耐压 | 厚度 | 包装`。
 *
 * 设计边界：
 * - 四条既有完整 PN 继续逐条锚定；结构化联合格只接受稀疏矩阵中明确存在的字段组合，
 *   生成与解析共享同一编码事实，不把独立字段码表拼成笛卡尔组合。
 * - 矩阵推导 PN 不是逐 PN 证据；parser 能解码不表示 SKU 已逐条证实、可制造、可订购或已认证。
 * - **局部耐压映射**：CCTC 用三位耐压码，与 Murata/TDK/Samsung 的
 *   单/双字符耐压码无关，**不得**套用那些映射表。
 * - 厚度与 T 包装只作为原厂编码/只读属性输出，不并入 `specs.size`，也不作为评分或推荐条件。
 * - **类别隔离**：本规则只匹配 `TCC`（MLCC）。既有 CCTC `TC` **电阻**规则
 *   （`rules/resistor/index.ts`，`id: 'cctc'`，regex 要求 `^(TC)-0`）与本协议互不干扰。
 * - 不接受小写变体、尾随字符或矩阵外分支；有限语法命中但矩阵无成员时返回 null，
 *   由公共 parser 继续后续规则并最终拒绝。
 * - 解析成功 ≠ 可订购 SKU、可信库命中、generated 或 recommended。
 *
 * 不在此规则内：特殊系列、车规/其它认证、B/W包装和没有联合矩阵证据的字段组合。
 */

import type { ManufacturerRule, ParsedParam } from '../../types'
import { fmtMlccSize } from '@/shared/units/component-units'
import { parseCapacitanceCode } from './shared'
import {
  CCTC_TCC_PART_NUMBER_PATTERN,
  CCTC_TCC_TOLERANCE_TEXT,
  CCTC_TCC_VOLTAGE_V,
  cctcTccPackingFor,
  parseCctcTccMatrixPartNumber,
  type CctcTccMatrixFact
} from './cctc-tcc-matrix'

/** CCTC 局部耐压码 → 展示值（原厂物理页 7 ⑥额定电压表；**不得**套用他厂单/双字符码） */
const CCTC_VOLT: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(CCTC_TCC_VOLTAGE_V).map(([code, voltage]) => [code, `${voltage}V`])
)

function memberFromPartNumber(partNumber: string): CctcTccMatrixFact | null {
  const parsed = parseCctcTccMatrixPartNumber(partNumber)
  return parsed.status === 'matched' ? parsed.fact : null
}

function matrixSupplement(fact: CctcTccMatrixFact | null): ParsedParam[] {
  if (!fact) return []
  const packing = cctcTccPackingFor(fact.packageCode, fact.thicknessMm)
  if (!packing) return []
  return [
    {
      name: '厚度',
      value: `${fact.thicknessMm}mm`,
      description: `原厂命名码 ${fact.thicknessCode}（物理页 7）；矩阵行 ${fact.source.row} / 列 ${fact.source.column}，原格 ${fact.source.rawCell}`
    },
    {
      name: '包装',
      value: 'T（小盘编带）',
      description: `物理页 7 编码；页 45 ${packing.carrier === 'paper tape' ? '纸带' : '塑料带'} ${packing.quantity} pcs/reel`
    },
    ...(fact.longLead
      ? [
          {
            name: '交期提示',
            value: '慎选，交期较长',
            description: '原厂矩阵红字提示；不是匹配或推荐条件'
          }
        ]
      : [])
  ]
}

/** 已证实的四条 exact PN 及其分段取值（正则由字面量整体锚定） */
const CCTC_VERIFIED_PNS: readonly {
  partNumber: string
  size: string
  dielectric: string
  capacitance: string
  tolerance: string
  voltage: string
}[] = [
  // reel-label example（物理页 48）
  {
    partNumber: 'TCC0603X7R104K500CT',
    size: '0603',
    dielectric: 'X7R',
    capacitance: '104',
    tolerance: 'K',
    voltage: '500'
  },
  // curve example（物理页 56）
  {
    partNumber: 'TCC0603X5R106M6R3CT',
    size: '0603',
    dielectric: 'X5R',
    capacitance: '106',
    tolerance: 'M',
    voltage: '6R3'
  },
  {
    partNumber: 'TCC0603COG821J101CT',
    size: '0603',
    dielectric: 'C0G',
    capacitance: '821',
    tolerance: 'J',
    voltage: '101'
  },
  {
    partNumber: 'TCC0603X5R106M250CT',
    size: '0603',
    dielectric: 'X5R',
    capacitance: '106',
    tolerance: 'M',
    voltage: '250'
  }
]

const cctcTcc: ManufacturerRule = {
  id: 'cctc-mlcc',
  manufacturer: 'CCTC (三环)',
  category: 'mlcc',
  series: 'TCC',
  patterns: [
    ...CCTC_VERIFIED_PNS.map((pn) => ({
      // 字面量整体锚定：`^` … `$` 之间是已证实 PN 的精确文本，无任何可选择分段。
      // PN 均只含字母数字，无正则元字符需要转义。
      regex: new RegExp(`^${pn.partNumber}(?![\\s\\S])`),
      parse: (m: RegExpMatchArray): ParsedParam[] => {
        // 防御：锚定字面量理论上必然整体匹配；此处仅作一致性校验（宁可抛错也不臆测）
        if (m[0] !== pn.partNumber) {
          throw new Error(`CCTC TCC rule: 锚定字面量失配 expected=${pn.partNumber} actual=${m[0]}`)
        }
        return [
          {
            name: '厂商',
            value: 'CCTC (三环)',
            description: '承认书首页主体；页 48 注明 CCTC 为潮州三环简称'
          },
          { name: '系列', value: 'TCC', description: '陶瓷电容器代号（承认书页 7 ①）' },
          {
            name: '封装',
            value: fmtMlccSize(pn.size),
            description: 'EIA 封装（页 7 ②：0603=1.60×0.80mm）'
          },
          {
            name: '容值',
            value: parseCapacitanceCode(pn.capacitance),
            description: '标称容值（页 7 ④）'
          },
          {
            name: '耐压',
            value: CCTC_VOLT[pn.voltage] ?? pn.voltage,
            description: '额定电压（页 7 ⑥；CCTC 三位码）'
          },
          { name: '介质', value: pn.dielectric, description: '温度特性（页 7 ③）' },
          {
            name: '精度',
            value:
              CCTC_TCC_TOLERANCE_TEXT[pn.tolerance as keyof typeof CCTC_TCC_TOLERANCE_TEXT] ??
              pn.tolerance,
            description: '容量容差（页 7 ⑤）'
          },
          ...matrixSupplement(memberFromPartNumber(pn.partNumber))
        ]
      }
    })),
    {
      // 有限厂家语法只负责拆段；每个完整 PN 还必须命中同一份稀疏联合事实。
      // null 由公共 parser 继续后续规则并最终拒绝，避免空字段冒充成功。
      regex: CCTC_TCC_PART_NUMBER_PATTERN,
      parse: (match: RegExpMatchArray): ParsedParam[] | null => {
        const fact = memberFromPartNumber(match[0])
        if (!fact) return null
        return [
          { name: '厂商', value: 'CCTC (三环)', description: 'DRAAW108N/0 承认书主体' },
          { name: '系列', value: 'TCC', description: '陶瓷电容器代号（物理页 7）' },
          {
            name: '封装',
            value: fmtMlccSize(fact.packageEia),
            description: `原厂封装码 ${fact.packageCode}（物理页 ${fact.source.page}）`
          },
          {
            name: '容值',
            value: parseCapacitanceCode(fact.capacitanceCode),
            description: `行 ${fact.source.row}；原始联合矩阵单元格“${fact.source.rawCell}”`
          },
          {
            name: '耐压',
            value: CCTC_VOLT[fact.voltageCode] ?? fact.voltage,
            description: `列 ${fact.source.column}；物理页 ${fact.source.page}`
          },
          {
            name: '介质',
            value: fact.dielectric,
            description: `原厂介质码 ${fact.dielectricCode}（物理页 ${fact.source.page}）`
          },
          {
            name: '精度',
            value: fact.tolerance,
            description: `容差 profile（物理页 33），编码 ${fact.toleranceCode}`
          },
          ...matrixSupplement(fact)
        ]
      }
    }
  ]
}

/** Shared immutable rule assets; registration belongs to the calling engine. */
export const ruleDefinitions: readonly ManufacturerRule[] = Object.freeze([cctcTcc])
