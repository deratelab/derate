/**
 * MLCC 品类判定：硬约束（含显式介质）、能力比较（耐压）、评分事实与命中项。
 */
import type { ReferenceReason, SpecFieldRelation } from '@/domain/part-number/types'
import type { CategoryEvaluation, FieldStatusResult } from '@/domain/part-number/candidate-facts'
import {
  temperatureReason,
  tcrReason,
  toleranceReason,
  toleranceStatus,
  unsupportedTcrErrors
} from '@/domain/part-number/candidate-facts'
import { parseCapacitance, parseVoltage, tolerancePercentOf } from '@/shared/units/component-units'
import { compareDecimal, decimalFromNumber } from '@/domain/part-number/categories/mlcc/catalog-facts'
import { normalizeDielectricKey } from './spec'

/** 非数值允差的口径归一（保留既有 normalizeToleranceKey 语义，用于权威 facts 分支） */
function normalizeTolerance(text: string): string {
  return text.replace(/\s+/g, '').replace(/±/g, '+/-').toLowerCase()
}

function thresholdRelation(
  status: 'met' | 'unmet' | 'unknown',
  actual: string | number | null,
  required: string | number | null
): SpecFieldRelation {
  if (status === 'unknown' || actual === null || required === null) return 'unknown'
  if (actual === required) return 'equal'
  if (status === 'unmet') return 'not-satisfied'
  return 'satisfied-different'
}

export const mlccSemantics: CategoryEvaluation = {
    category: 'mlcc',
    entryCoreValue(entry) {
        return parseCapacitance(entry.specs.capacitance || '');
    },
    seriesMatches(request, entry) {
        if (!request.series)
            return true;
        return entry.series === request.series;
    },
    matchesExtraHard(request, entry, comparison) {
        if (!request.dielectric) {
            // 介质已显式请求时才作为硬约束；否则继续做权威容值十进制比对
        }
        else if (comparison.fieldStatus('dielectric').status !== 'met') {
            return false;
        }
        const facts = entry.catalogFacts;
        if (!facts)
            return true;
        // 权威容值：Decimal 精确相等，避免浮点相对误差把近似值当成同一规格
        if (request.coreValue !== undefined && facts.capacitanceF !== null) {
            const required = decimalFromNumber(request.coreValue);
            if (required === null || compareDecimal(facts.capacitanceF, required) !== 0)
                return false;
        }
        return true;
    },
    requestErrors: unsupportedTcrErrors,
    capabilityReasons(request, entry, comparison): ReferenceReason[] {
        const reasons: ReferenceReason[] = [];
        const facts = entry.catalogFacts;
        if (facts && facts.unsupported.length > 0) {
            // 条件未建模：明确诊断并阻止推荐，而不是忽略条件后判满足
            reasons.push({
                field: 'conditions',
                actual: facts.unsupported.join(','),
                required: 'unsupported',
                text: 'unsupported conditions',
                code: 'UNSUPPORTED_CONDITION'
            });
        }
        const tolerance = toleranceReason(request, comparison);
        if (tolerance)
            reasons.push(tolerance);
        const requiredVoltage = request.capability.voltage;
        if (requiredVoltage !== undefined && requiredVoltage > 0) {
            const { status, required, actual } = comparison.fieldStatus('voltage');
            if (status === 'unknown') {
                reasons.push({ field: 'voltage', actual: 'unknown', required, text: 'voltage unknown' });
            }
            else if (status === 'unmet') {
                reasons.push({
                    field: 'voltage',
                    actual,
                    required,
                    text: 'voltage < required'
                });
            }
        }
        const temperature = temperatureReason(request, entry);
        if (temperature)
            reasons.push(temperature);
        const tcr = tcrReason(request, entry);
        if (tcr)
            reasons.push(tcr);
        return reasons;
    },
    weights: [
        { field: 'value', weight: 60 },
        { field: 'package', weight: 10 },
        { field: 'tolerance', weight: 10 },
        { field: 'voltage', weight: 10 },
        { field: 'dielectric', weight: 10 }
    ],
    fixedDenominator: 100,
    basis: 'mlcc-fixed-100-v1',
    fieldStatus(request, entry, field, comparison): FieldStatusResult {
        const specs = entry.specs ?? {};
        const cap = request.capability;
        switch (field) {
            case 'value': {
                const actual = comparison.coreValue;
                const facts = entry.catalogFacts;
                const requiredDecimal = request.coreValue === undefined ? null : decimalFromNumber(request.coreValue);
                const exact = facts && facts.capacitanceF !== null && requiredDecimal !== null
                    ? compareDecimal(facts.capacitanceF, requiredDecimal) === 0
                    : Number.isFinite(actual) && request.coreValue !== undefined && actual === request.coreValue;
                return {
                    status: comparison.coreMatched ? 'met' : 'unmet',
                    required: String(request.coreValue ?? request.coreValueBranches?.[0] ?? ''),
                    actual: Number.isFinite(actual) ? String(actual) : 'unknown',
                    relation: !Number.isFinite(actual) ? 'unknown' : exact ? 'equal' : 'not-satisfied'
                };
            }
            case 'package':
                return { ...comparison.packageStatus, relation: comparison.packageStatus.status === 'unknown' ? 'unknown' : comparison.packageMatched ? 'equal' : 'not-satisfied' };
            case 'tolerance': {
                const facts = entry.catalogFacts;
                if (facts) {
                    const requiredPercent = tolerancePercentOf(cap.tolerance ?? '');
                    if (facts.tolerancePercent === null) {
                        return { status: 'unknown', required: cap.tolerance ?? '', actual: 'unknown', relation: 'unknown' };
                    }
                    if (requiredPercent !== null) {
                        const required = decimalFromNumber(requiredPercent);
                        const comparisonValue = required === null ? null : compareDecimal(facts.tolerancePercent, required);
                        const met = comparisonValue !== null && comparisonValue <= 0;
                        return {
                            status: met ? 'met' : 'unmet',
                            required: cap.tolerance ?? '',
                            actual: facts.tolerancePercent + '%',
                            relation: comparisonValue === null ? 'unknown' : comparisonValue === 0 ? 'equal' : comparisonValue < 0 ? 'satisfied-different' : 'not-satisfied'
                        };
                    }
                    const normalizedEqual = normalizeTolerance(String(facts.tolerancePercent)) === normalizeTolerance(cap.tolerance ?? '');
                    return {
                        status: normalizedEqual ? 'met' : 'unknown',
                        required: cap.tolerance ?? '',
                        actual: facts.tolerancePercent + '%',
                        relation: normalizedEqual ? 'equal' : 'unknown'
                    };
                }
                const actual = specs.tolerance ?? '';
                const requiredPercent = tolerancePercentOf(cap.tolerance ?? '');
                const actualPercent = tolerancePercentOf(actual);
                const status = toleranceStatus(cap.tolerance ?? '', actual);
                return {
                    status,
                    required: cap.tolerance ?? '',
                    actual: actual || 'unknown',
                    relation: thresholdRelation(status, actualPercent, requiredPercent)
                };
            }
            case 'voltage': {
                const facts = entry.catalogFacts;
                if (facts) {
                    if (facts.ratedVoltageV === null) {
                        return { status: 'unknown', required: `${cap.voltage ?? 0}V`, actual: 'unknown', relation: 'unknown' };
                    }
                    const required = decimalFromNumber(cap.voltage ?? 0);
                    const comparisonValue = required === null ? null : compareDecimal(facts.ratedVoltageV, required);
                    const met = comparisonValue !== null && comparisonValue >= 0;
                    return {
                        status: met ? 'met' : 'unmet',
                        required: `${cap.voltage ?? 0}V`,
                        actual: facts.ratedVoltageV + 'V',
                        relation: comparisonValue === null ? 'unknown' : comparisonValue === 0 ? 'equal' : comparisonValue > 0 ? 'satisfied-different' : 'not-satisfied'
                    };
                }
                const rated = parseVoltage(specs.voltage ?? '');
                const status = rated <= 0 ? 'unknown' : rated >= (cap.voltage ?? 0) ? 'met' : 'unmet';
                return {
                    status,
                    required: `${cap.voltage ?? 0}V`,
                    actual: rated > 0 ? `${rated}V` : 'unknown',
                    relation: thresholdRelation(status, rated > 0 ? rated : null, (cap.voltage ?? 0) > 0 ? cap.voltage! : null)
                };
            }
            case 'dielectric': {
                const actual = specs.dielectric ?? '';
                const status = actual.trim() !== '' && normalizeDielectricKey(actual) === request.dielectric ? 'met' : 'unmet';
                return {
                    status,
                    required: request.dielectric ?? '',
                    actual: actual || 'unknown',
                    relation: actual ? status === 'met' ? 'equal' : 'not-satisfied' : 'unknown'
                };
            }
            default:
                throw new Error(`Unsupported MLCC score field: ${field}`);
        }
    },
    matchedItems(entry) {
        const specs = entry.specs;
        const items: string[] = [];
        if (specs.capacitance)
            items.push(`容值:${specs.capacitance}`);
        if (specs.size)
            items.push(`封装:${specs.size}`);
        if (specs.dielectric)
            items.push(`介质:${specs.dielectric}`);
        if (specs.voltage)
            items.push(`耐压:${specs.voltage}`);
        return items;
    }
}
