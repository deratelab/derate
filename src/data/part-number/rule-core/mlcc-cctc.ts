/**
 * CCTC TCC 规则：复用既有联合矩阵数据与纯编码，空 Catalog 也可推导。
 * 只读矩阵事实；不查库、不做推荐或可信确认。
 */
import type { CctcTccMatrixFact } from '@/data/part-number/rules/mlcc/cctc-tcc-matrix'
import {
  CCTC_TCC_EXACT_PN_EVIDENCE,
  CCTC_TCC_MATRIX_BLOCKS,
  cctcTccEvidenceFor,
  cctcTccMatrixFactBatchesForRequest,
  encodeCctcTccPartNumber,
  findCctcTccMatrixMember
} from '@/data/part-number/rules/mlcc/cctc-tcc-matrix'
import { ruleBudgetStopped } from './budget'
import type {
  RuleBudget,
  RuleCandidate,
  RuleChunk,
  RuleEvidence,
  RuleGenerateOutcome,
  RuleModule,
  RuleParseOutcome,
  RuleRejection
} from './types'

export const CCTC_RULE_ID = 'cctc.tcc.mlcc'
export const CCTC_RULE_VERSION = '1'
export const CCTC_CONTENT_HASH = '6591d4c5a17a431f07aad0fc68f1752c9a81cd65891de859430e0b2b061501b4'

const CCTC_PATTERN =
  /^TCC(0105|0201|0402|0603|0805|1206|1210|1812|2220)(COG|X7R|X7S|X7T|X6S|X6T|X5R)((?:\d{3}|\dR\d|R\d{2}))([A-Z])([0-9R]{3})([A-Z])([A-Z])$/

function evidenceFor(fact: CctcTccMatrixFact, partNumber: string): RuleEvidence {
  const exact = CCTC_TCC_EXACT_PN_EVIDENCE[partNumber]
  if (exact) {
    return {
      kind: exact.kind,
      document: exact.document,
      pages: exact.pages,
      statement: exact.statement
    }
  }
  const derived = cctcTccEvidenceFor(fact)
  return {
    kind: derived.kind,
    document: derived.document,
    pages: derived.pages,
    statement: derived.statement
  }
}

function fieldsFor(fact: CctcTccMatrixFact): Record<string, string> {
  return {
    package: fact.packageEia,
    dielectric: fact.dielectric,
    capacitanceF: String(fact.capacitanceF),
    capacitanceCode: fact.capacitanceCode,
    voltage: fact.voltage,
    tolerance: fact.tolerance,
    thicknessCode: fact.thicknessCode,
    packing: fact.packagingCode
  }
}

const ASSUMPTIONS = [
  '介质缺省时按产品冻结枚举 C0G/X7R/X5R 展开',
  '容差/厚度按联合矩阵枚举展开，未逐 PN 证实制造与供货'
] as const

export const cctcRule: RuleModule = {
  decoderRuleId: 'cctc-mlcc',
  preferenceDielectrics: Object.freeze([
    ...new Set(CCTC_TCC_MATRIX_BLOCKS.map((block) => block.dielectric))
  ]),
  identity: {
    ruleId: CCTC_RULE_ID,
    ruleVersion: CCTC_RULE_VERSION,
    contentHash: CCTC_CONTENT_HASH,
    manufacturerId: 'cctc',
    seriesCode: 'TCC',
    categoryId: 'mlcc'
  },
  plan(request) {
    return request.category === 'mlcc' &&
      request.package &&
      request.coreValue !== undefined &&
      (!request.series || request.series === 'TCC')
      ? [
          {
            fields: {
              packageEia: request.package,
              capacitanceF: request.coreValue,
              ...(request.dielectric ? { dielectric: request.dielectric } : {})
            },
            defaults: []
          }
        ]
      : []
  },
  parse(partNumber: string): RuleParseOutcome {
    const match = CCTC_PATTERN.exec(partNumber)
    if (!match) {
      return { ok: false, code: 'invalid-input', message: '不是 TCC 料号结构: ' + partNumber }
    }
    const fact = findCctcTccMatrixMember({
      packageCode: match[1],
      dielectricCode: match[2],
      capacitanceCode: match[3],
      toleranceCode: match[4],
      voltageCode: match[5],
      thicknessCode: match[6],
      packagingCode: match[7]
    })
    if (!fact) {
      return { ok: false, code: 'matrix-miss', message: '组合不在联合矩阵内: ' + partNumber }
    }
    return {
      ok: true,
      partNumber,
      fields: fieldsFor(fact),
      assumptions: [...ASSUMPTIONS]
    }
  },
  generate(fields, budget): RuleGenerateOutcome {
    const candidates: RuleCandidate[] = []
    const rejected: RuleRejection[] = []
    for (const chunk of generateCctcChunks(fields, budget)) {
      candidates.push(...chunk.candidates)
      rejected.push(...chunk.rejected)
    }
    return { candidates, rejected }
  },
  *generateChunked(fields, budget) {
    yield* generateCctcChunks(fields, budget)
  }
}

function* generateCctcChunks(
  fields: Readonly<Record<string, unknown>>,
  budget: RuleBudget
): Generator<RuleChunk> {
  const packageEia = typeof fields.packageEia === 'string' ? fields.packageEia : ''
  const capacitanceF = Number(fields.capacitanceF)
  const dielectric = typeof fields.dielectric === 'string' ? fields.dielectric : undefined
  if (!packageEia || !Number.isFinite(capacitanceF) || capacitanceF <= 0) {
    yield {
      candidates: [],
      rejected: [{ code: 'invalid-input', message: '需要 packageEia 与正数 capacitanceF' }]
    }
    return
  }
  if (ruleBudgetStopped(budget)) return
  const facts: CctcTccMatrixFact[] = []
  for (const batch of cctcTccMatrixFactBatchesForRequest(packageEia, capacitanceF, dielectric, () =>
    ruleBudgetStopped(budget)
  )) {
    facts.push(...batch)
    if (ruleBudgetStopped(budget)) return
    // 扫描/展开工作块之间的显式进度让出点；允许空批次，使取消在收集完成前生效。
    yield { candidates: [], rejected: [] }
  }
  if (ruleBudgetStopped(budget)) return
  if (facts.length === 0) {
    yield {
      candidates: [],
      rejected: [{ code: 'matrix-miss', message: '矩阵中没有精确容值/封装组合' }]
    }
    return
  }
  facts.sort((left, right) =>
    encodeCctcTccPartNumber(left).localeCompare(encodeCctcTccPartNumber(right))
  )
  if (ruleBudgetStopped(budget)) return
  const limit = Math.max(0, Math.min(budget.limit, facts.length))
  const candidates: RuleCandidate[] = facts.slice(0, limit).map((fact) => {
    const partNumber = encodeCctcTccPartNumber(fact)
    return {
      partNumber,
      manufacturerId: 'cctc',
      categoryId: 'mlcc',
      seriesCode: 'TCC',
      fields: fieldsFor(fact),
      assumptions: [...ASSUMPTIONS],
      evidence: evidenceFor(fact, partNumber)
    }
  })
  const CHUNK = 32
  for (let offset = 0; offset < candidates.length; offset += CHUNK) {
    if (ruleBudgetStopped(budget)) return
    yield {
      candidates: candidates.slice(offset, offset + CHUNK),
      rejected: [],
      totalCount: facts.length
    }
  }
}
