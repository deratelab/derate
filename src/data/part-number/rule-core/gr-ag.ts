import { resistorSpecFromRequest } from '../categories/resistor/semantics'
import {
  resolveExpansionPackages,
  RESISTOR_DEFAULT_TOLERANCES,
  GR_SIZE_REGEX
} from '../categories/resistor/expansion-policy'
/** Existing GR/AG generation, decoupled from Catalog exact/packaging-variant lookup. */
import { PACKAGE_SIZES, getPower } from '../package-config'
import { getPackageCode, tolToGRCode } from '../categories/resistor/encoding'
import { ruleDefinitions } from '../rules/resistor/index.definitions'
import { shiftDecimal } from './semantics'
import { ruleBudgetStopped } from './budget'
import type { RuleGenerateOutcome, RuleModule } from './types'

export const GR_AG_CONTENT_HASH = '21bc3222d4639f5a37069b9e3eec5adbaacc6e85a7c0f41b72f03a07245f6095'

function decimal(value: unknown): string | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  // 解析链路产生的 Ω 可能是 4019.9999999999995 这类二进制噪音；沿用旧编码链路
  // `toPrecision(15)` 的无损清理只针对 number 输入。字符串输入保持原字节语义，
  // 「1.23456789」仍必须由长度/往返校验明确拒绝，不得被清洗成另一个值。
  const text = typeof value === 'number' ? String(Number(value.toPrecision(15))) : String(value)
  if (text.length > 128) return null
  const match = /^(0|[1-9]\d*)(\.\d+)?(?:e([+-]?\d+))?$/i.exec(text)
  if (!match) return null
  const exponent = Number(match[3] ?? 0)
  if (Math.abs(exponent) > 100) return null
  return shiftDecimal(match[1] + (match[2] ?? ''), exponent)
}

/**
 * 小于 1Ω 的阻值码：直接使用 decimal() 已精确规范化的字符串，不再经浮点 toFixed。
 * 只接受 `0.dddddd`（小数点后 1–6 位），0 为 `0R`；超过 6 位或无法精确表示时返回 null。
 * 例：0.5→0R5、0.01→0R01、0.0047→0R0047；0.10000000000000001 必须拒绝。
 */
function encodeSubOhmCode(value: string): string | null {
  if (value === '0') return '0R'
  const match = /^0\.(\d{1,6})$/.exec(value)
  return match ? '0R' + match[1] : null
}

export function generateGrAg(
  series: 'GR' | 'AG',
  fields: Readonly<Record<string, unknown>>
): RuleGenerateOutcome {
  const reject = (
    code: 'invalid-input' | 'rule-unsupported' | 'encoding-loss',
    message: string
  ): RuleGenerateOutcome => ({ candidates: [], rejected: [{ code, message }] })
  if (fields.series !== undefined && fields.series !== series)
    return reject('rule-unsupported', '显式系列与规则不一致')
  const value = decimal(fields.resistanceOhm)
  if (value === null || !Number.isFinite(Number(value)))
    return reject('invalid-input', '阻值必须是非负、有限且有界的十进制数')
  const packageCode =
    fields.package === undefined || fields.package === '' ? '0402' : fields.package
  const tolerance =
    fields.tolerance === undefined || fields.tolerance === '' ? '±1%' : fields.tolerance
  if (
    typeof packageCode !== 'string' ||
    !PACKAGE_SIZES.includes(packageCode) ||
    typeof tolerance !== 'string'
  )
    return reject('invalid-input', '封装或精度非法')
  const toleranceCode = tolToGRCode(tolerance)
  if (!toleranceCode)
    return reject('rule-unsupported', '请求精度没有已支持生成码，不替换为其他精度')
  const magnitude = Number(value)
  let code: string | null
  if (magnitude < 1) {
    code = encodeSubOhmCode(value)
  } else {
    const marker = magnitude < 1000 ? 'R' : magnitude < 1000000 ? 'K' : 'M'
    const scaled = shiftDecimal(value, marker === 'R' ? 0 : marker === 'K' ? -3 : -6)
    code = scaled.includes('.') ? scaled.replace('.', marker) : scaled + marker
    if (code.length < 2 || code.length > 5) code = null
  }
  if (code === null) return reject('encoding-loss', '不能在原厂支持的阻值码内无损编码')
  const partNumber = `${series}${packageCode}${toleranceCode}${code}${getPackageCode(packageCode)}G00`
  const definition = ruleDefinitions.find(
    (rule) => rule.id === `dingsheng-${series.toLowerCase()}`
  )!
  if (
    !definition.patterns.some((pattern) => {
      const match = partNumber.match(pattern.regex)
      return match !== null && pattern.parse(match) !== null
    })
  )
    return reject('rule-unsupported', '请求组合不在现有 GR/AG 规则内')
  return {
    rejected: [],
    candidates: [
      {
        partNumber,
        manufacturerId: 'giantohm',
        categoryId: 'resistor',
        seriesCode: series,
        fields: {
          series,
          package: packageCode,
          tolerance,
          resistanceOhm: value,
          resistanceCode: code,
          derivedPower: getPower(packageCode, magnitude)
        },
        fieldSources: {
          series: 'rule-derived',
          package: fields.package ? 'input' : 'default',
          tolerance: fields.tolerance ? 'input' : 'default',
          resistanceOhm: 'input',
          resistanceCode: 'rule-derived',
          derivedPower: 'rule-derived'
        },
        assumptions: [
          ...(fields.package ? [] : ['缺省封装按现有规则使用 0402']),
          ...(fields.tolerance ? [] : ['缺省精度按现有规则使用 ±1%']),
          '默认包装按现有封装表推导；不查 Catalog 替换包装变体',
          '功率仅为现有封装规则派生，不证明 SKU 事实或工程适配'
        ],
        evidence: {
          kind: 'specification-derived',
          document: 'GiantOhm GR/AG 现有编码与封装规则',
          statement: '规则推导，不证明 SKU 存在、制造或供货'
        }
      }
    ]
  }
}

export function createGrAgRule(series: 'GR' | 'AG'): RuleModule {
  const definition = ruleDefinitions.find(
    (rule) => rule.id === `dingsheng-${series.toLowerCase()}`
  )!
  return {
    decoderRuleId: `dingsheng-${series.toLowerCase()}`,
    identity: {
      ruleId: `giantohm.${series.toLowerCase()}`,
      ruleVersion: '2',
      contentHash: GR_AG_CONTENT_HASH,
      manufacturerId: 'giantohm',
      seriesCode: series,
      categoryId: 'resistor'
    },
    plan(request) {
      if (
        request.category !== 'resistor' ||
        (request.series && request.series !== series) ||
        (request.coreValue === undefined && !request.coreValueBranches)
      )
        return []
      return (request.coreValueBranches ?? [request.coreValue!]).flatMap((core) => {
        const spec = resistorSpecFromRequest(
          { ...request, coreValue: core, coreValueBranches: undefined },
          ''
        )
        return resolveExpansionPackages(spec)
          .filter((pkg) => GR_SIZE_REGEX.test(pkg))
          .flatMap((pkg) =>
            (request.capability.tolerance
              ? [request.capability.tolerance]
              : RESISTOR_DEFAULT_TOLERANCES
            ).map((tolerance) => ({
              fields: { resistanceOhm: core, series, package: pkg, tolerance },
              defaults: [
                ...(!request.package ? ['package'] : []),
                ...(!request.series ? ['series'] : []),
                ...(!request.capability.tolerance ? ['tolerance'] : [])
              ]
            }))
          )
      })
    },
    parse(partNumber) {
      for (const pattern of definition.patterns) {
        const match = partNumber.match(pattern.regex)
        if (!match) continue
        const params = pattern.parse(match)
        if (params)
          return {
            ok: true,
            partNumber,
            fields: Object.fromEntries(params.map((p) => [p.name, p.value])),
            assumptions: ['按已有规则解析；不证明 SKU 存在']
          }
      }
      return { ok: false, code: 'invalid-input', message: '不支持的 GR/AG 料号' }
    },
    generate(fields, budget) {
      return !(budget.limit >= 1) || ruleBudgetStopped(budget)
        ? { candidates: [], rejected: [] }
        : generateGrAg(series, fields)
    },
    *generateChunked(fields, budget) {
      if (!(budget.limit >= 1) || ruleBudgetStopped(budget)) return
      const result = generateGrAg(series, fields)
      yield { ...result, totalCount: result.candidates.length }
    }
  }
}
