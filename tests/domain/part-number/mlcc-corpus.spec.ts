/**
 * MLCC 统一正反例 corpus（`PART_NUMBER_PARSER_CORPUS_COVERAGE_IMPLEMENTATION`）。
 *
 * 现行测试规范：`docs/architecture.md#testing-contract`
 *   - DoD#4/DoD#3：为 MLCC 建立**独立 expected** 的可执行代表语料，不复用电阻 matcher；
 *   - B2：5 条未解析样本逐条裁决（4 条已裁定为有效编码，1 条 SOURCE_PENDING）。
 *
 * 数据边界：
 * - 已确认正向字段断言已迁至 `tests/fixtures/part-number/editable/pn-parse.json`
 *   （由 `mlcc.spec.ts` 统一执行），本文件保留 SOURCE_PENDING 与类别隔离拒绝契约，
 *   避免同一行数据被两个 spec 重复消费。
 * - **`GRM31CR71H104KA01` 保持 `SOURCE_PENDING / UNSUPPORTED`**：其来源尚未核实，
 *   **不得以 catalog 值作为 oracle**，因此不断言其字段期望；只断言「不得静默解析成错误核心值」。
 * - **Yageo `NPO` 为合法字母 O 编码**：不改 catalog 为 `NP0`，修 parser 侧识别。
 */
import { describe, expect, it } from 'vitest'
import { parseMaterialPartNumberOrNull as parsePartNumber } from '../../part-number/support/parsed-part'
import { pnForcedCategoryCases } from '../../part-number/support/editable-fixtures'

const forcedCases = pnForcedCategoryCases.filter((item) => item.consumer === 'mlcc-corpus')

function paramOf(pn: string, name: string): string | undefined {
  return parsePartNumber(pn)?.params.find((param) => param.name === name)?.value
}

// ═══════════════════════════════════════════════════════════
// SOURCE_PENDING：不得静默错值
// ═══════════════════════════════════════════════════════════

describe('B2 SOURCE_PENDING（GRM31CR71H104KA01）：不得用 catalog 值当 oracle', () => {
  it('未核实来源的样本不作字段期望断言，只锁定「不被静默错值」契约', () => {
    const parsed = parsePartNumber('GRM31CR71H104KA01')
    // 该样本的解析结论尚未由独立来源核实：允许 null，或解析出与 catalog 同形的
    // 结构（同一 GRM 编码体系）。**明确禁止**的是产出与该编码体系无关的错误容值。
    if (parsed !== null) {
      expect(parsed.category, 'SOURCE_PENDING 样本不得被解析成其他类别').toBe('mlcc')
      expect(parsed.series, 'SOURCE_PENDING 样本不得落入其他厂商系列').toContain('GRM')
      // 该编码为 104（三位编码）→ 100nF；此处仅校验「未跨编码体系错值」，
      // 不作为 catalog 数据的 oracle 断言。
      expect(paramOf('GRM31CR71H104KA01', '容值'), '不得解析出与 104 编码不符的容值').toBe('100nF')
    }
  })

  it('与已裁决的同族样本 GRM21BR71H104KA01 保持同一编码解读（一致性证据，非 oracle）', () => {
    const pending = parsePartNumber('GRM31CR71H104KA01')
    const confirmed = parsePartNumber('GRM21BR71H104KA01')
    expect(confirmed).not.toBeNull()
    if (pending !== null) {
      expect(paramOf('GRM31CR71H104KA01', '容值')).toBe(paramOf('GRM21BR71H104KA01', '容值'))
      expect(paramOf('GRM31CR71H104KA01', '介质')).toBe(paramOf('GRM21BR71H104KA01', '介质'))
      expect(paramOf('GRM31CR71H104KA01', '耐压')).toBe(paramOf('GRM21BR71H104KA01', '耐压'))
    }
  })
})

// ═══════════════════════════════════════════════════════════
// 负例：错误类别与不支持格式
// ═══════════════════════════════════════════════════════════

describe('MLCC 负例（editable/pn-parse.json#consumer=mlcc-corpus）', () => {
  it('auto-detect 案例保持 category 缺失（不得注入默认类别）', () => {
    const auto = forcedCases.filter((item) => item.context === 'auto-detect')
    expect(auto.length).toBeGreaterThan(0)
    for (const item of auto) expect('category' in item, item.caseId).toBe(false)
  })
  for (const item of forcedCases) {
    it(`${item.caseId} ${item.note}`, () => {
      const label = `fixture=pn-parse.json | caseId=${item.caseId} | input=${JSON.stringify(item.partNumber)} | category=${item.category} | expected=${item.expectedNull ? 'null' : item.expectedCategory}`
      const parsed = parsePartNumber(item.partNumber, item.category)
      if (item.expectedNull) {
        expect(parsed, `${label} | actual=${JSON.stringify(parsed)}`).toBeNull()
        return
      }
      expect(parsed, `${label} | actual=null`).not.toBeNull()
      expect(parsed?.category, `${label} | field=category`).toBe(item.expectedCategory)
    })
  }
})
