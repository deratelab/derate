/**
 * 电阻品类判定：硬约束、能力比较、评分事实、命中项、MWV 与原始生成。
 *
 * 公共 evaluator 只消费本定义；这里不负责 recommended / source / 排序。
 */
import type { ReferenceReason, VoltageReference } from '../../types'
import type { CandidateRequest } from '../../request'
import type { CategoryEvaluation, FieldStatusResult } from '../../candidate-facts'
import {
  temperatureReason,
  toleranceReason,
  toleranceStatus
} from '../../candidate-facts'
import { formatFractionalPower, parsePower, tolerancePercentOf } from '@/shared/units/component-units'
import { compareDecimal, decimalFromNumber } from '../mlcc/catalog-facts'
import { extractResistorSpec } from './spec'
import { GR_MWV_SOURCE, resolveEntryVoltageScope } from './voltage-reference'
import type { ResistorSpec } from './spec'
import { resolveGiantohmResistorSeries } from '../../rule-core/capabilities'

export function resistorSpecFromRequest(request: CandidateRequest, raw: string): ResistorSpec {
  const unitless = request.coreValueBranches !== undefined && request.coreValue === undefined
  return {
    package_: request.package ?? '',
    resistance: unitless ? (request.coreValueBranches?.[0] ?? 0) : (request.coreValue ?? 0),
    tolerance: request.capability.tolerance ?? '',
    power: request.capability.power ?? 0,
    raw,
    resistanceSpecified: true,
    unitless,
    series: request.series === 'AG' ? 'AG' : request.series === 'GR' ? 'GR' : undefined
  }
}

export const resistorSemantics: CategoryEvaluation = {
    category: 'resistor',
    entryCoreValue(entry) {
        // 权威条目只读 typed facts（Decimal 原值），不用 PN 猜阻值。
        if (entry.catalogResistorFacts) {
            const raw = entry.catalogResistorFacts.resistanceOhm;
            return raw === null ? NaN : Number(raw);
        }
        return extractResistorSpec(entry.specs.resistance || entry.partNumber)?.resistance ?? NaN;
    },
    seriesMatches(request, entry) {
        if (!request.series)
            return true;
        const requested = request.series.trim().toUpperCase();
        // 权威系列来自本地 Catalog 投影的规范 series 字段（禁用 seriesName 展示名子串猜测）；未分系列不等于通配。
        if (entry.localCatalog) {
            const canonical = entry.localCatalog.series?.trim().toUpperCase() ?? '';
            return canonical !== '' && canonical === requested;
        }
        if (entry.catalogResistorFacts) {
            const canonical = entry.series.trim().toUpperCase();
            return canonical !== '' && canonical === requested;
        }
        // 非仓路径：仅依据明确系列证据判定，未知不推为 GR，不按 PN 前缀或子串猜测。
        if (requested === 'GR' || requested === 'AG') {
            return resolveGiantohmResistorSeries(entry) === requested;
        }
        const canonical = entry.series.trim().toUpperCase();
        return canonical !== '' && canonical === requested;
    },
    matchesExtraHard(request, entry) {
        const facts = entry.catalogResistorFacts;
        if (!facts)
            return true;
        const requested = request.coreValue !== undefined
            ? [request.coreValue]
            : request.coreValueBranches;
        if (!requested)
            return true;
        return facts.resistanceOhm !== null && requested.some((value) => {
            const decimal = decimalFromNumber(value);
            return decimal !== null && compareDecimal(facts.resistanceOhm!, decimal) === 0;
        });
    },
    requestErrors() {
        return [];
    },
    capabilityReasons(request, entry, comparison): ReferenceReason[] {
        const reasons: ReferenceReason[] = [];
        const tolerance = toleranceReason(request, comparison);
        if (tolerance)
            reasons.push(tolerance);
        const requiredPower = request.capability.power;
        if (requiredPower !== undefined && requiredPower > 0) {
            const { status, required, actual } = comparison.fieldStatus('power');
            if (status === 'unknown') {
                reasons.push({ field: 'power', actual: 'unknown', required, text: 'power unknown' });
            }
            else if (status === 'unmet') {
                reasons.push({
                    field: 'power',
                    actual,
                    required,
                    text: 'power < required'
                });
            }
        }
        const temperature = temperatureReason(request, entry);
        if (temperature)
            reasons.push(temperature);
        // M2 §6.3：电阻 TCR 不参与匹配资格（不产生原因）
        return reasons;
    },
    weights: [
        { field: 'value', weight: 60 },
        { field: 'package', weight: 10 },
        { field: 'tolerance', weight: 10 },
        { field: 'power', weight: 10 }
    ],
    fixedDenominator: 90,
    basis: 'resistor-fixed-90-v1',
    fieldStatus(request, entry, field, comparison): FieldStatusResult {
        const specs = entry.specs ?? {};
        switch (field) {
            case 'value': {
                const actual = comparison.coreValue;
                return {
                    status: comparison.coreMatched ? 'met' : 'unmet',
                    required: String(request.coreValue ?? request.coreValueBranches?.[0] ?? ''),
                    actual: Number.isFinite(actual) ? String(actual) : 'unknown'
                };
            }
            case 'package':
                return comparison.packageStatus;
            case 'tolerance': {
                const facts = entry.catalogResistorFacts;
                const required = tolerancePercentOf(request.capability.tolerance ?? '');
                if (facts && required !== null) {
                    const decimal = decimalFromNumber(required);
                    return {
                        status: facts.tolerancePercent === null || decimal === null
                            ? 'unknown'
                            : compareDecimal(facts.tolerancePercent, decimal) <= 0 ? 'met' : 'unmet',
                        required: request.capability.tolerance ?? '',
                        actual: facts.tolerancePercent === null ? 'unknown' : '±' + facts.tolerancePercent + '%'
                    };
                }
                const actual = facts?.tolerancePercent
                    ? '±' + facts.tolerancePercent + '%'
                    : specs.tolerance ?? '';
                return {
                    status: toleranceStatus(request.capability.tolerance ?? '', actual),
                    required: request.capability.tolerance ?? '',
                    actual: actual || 'unknown'
                };
            }
            case 'power': {
                const facts = entry.catalogResistorFacts;
                if (facts) {
                    const required = decimalFromNumber(request.capability.power ?? 0);
                    return {
                        status: facts.ratedPowerW === null || required === null
                            ? 'unknown'
                            : compareDecimal(facts.ratedPowerW, required) >= 0 ? 'met' : 'unmet',
                        required: formatFractionalPower(request.capability.power ?? 0),
                        actual: facts.ratedPowerW === null ? 'unknown' : facts.ratedPowerW + 'W'
                    };
                }
                const rated = parsePower(specs.power ?? '');
                return {
                    status: rated <= 0 ? 'unknown' : rated >= (request.capability.power ?? 0) ? 'met' : 'unmet',
                    required: formatFractionalPower(request.capability.power ?? 0),
                    actual: rated > 0 ? formatFractionalPower(rated) : 'unknown'
                };
            }
            default:
                throw new Error(`Unsupported resistor score field: ${field}`);
        }
    },
    matchedItems(entry) {
        const specs = entry.specs;
        const items: string[] = [];
        if (specs.resistance)
            items.push(`阻值:${specs.resistance}`);
        if (specs.size)
            items.push(`封装:${specs.size}`);
        if (specs.tolerance)
            items.push(`精度:${specs.tolerance}`);
        if (specs.power)
            items.push(`功率:${specs.power}`);
        return items;
    },
    voltageReference(entry, requestedV): VoltageReference {
        const scope = resolveEntryVoltageScope(entry);
        if (!scope.ok) {
            return {
                requestedV,
                mwvV: null,
                status: 'unverified',
                reason: scope.reason,
                source: GR_MWV_SOURCE
            };
        }
        return {
            requestedV,
            mwvV: scope.mwvV,
            status: requestedV <= scope.mwvV ? 'satisfied' : 'unsatisfied',
            reason: '',
            source: scope.source
        };
    }
}
