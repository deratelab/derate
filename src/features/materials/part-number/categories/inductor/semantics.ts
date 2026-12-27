/**
 * 电感品类判定：硬约束、能力比较（DCR/四维电流）、评分事实与命中项。
 */
import type { ReferenceReason } from '@/domain/part-number/types'
import type { CategoryEvaluation, FieldStatusResult } from '@/domain/part-number/candidate-facts'
import {
  temperatureReason,
  tcrReason,
  toleranceReason,
  toleranceStatus,
  unsupportedTcrErrors
} from '@/domain/part-number/candidate-facts'
import { readInductorDcr } from './projection'
import { parseInductance } from '@/shared/units/component-units'
import { normalizeSeriesToken } from '@/domain/part-number/query-tokens'

export const inductorSemantics: CategoryEvaluation = {
    category: 'inductor',
    entryCoreValue(entry) {
        return parseInductance(entry.specs.inductance || '');
    },
    seriesMatches(request, entry) {
        if (!request.series)
            return true;
        return normalizeSeriesToken(entry.series ?? '') === normalizeSeriesToken(request.series);
    },
    requestErrors: unsupportedTcrErrors,
    capabilityReasons(request, entry, comparison): ReferenceReason[] {
        const reasons: ReferenceReason[] = [];
        const tolerance = toleranceReason(request, comparison);
        if (tolerance)
            reasons.push(tolerance);
        const requiredDcr = request.capability.dcrLimit;
        if (requiredDcr !== undefined && requiredDcr > 0) {
            const { status, required, actual } = comparison.fieldStatus('dcr');
            if (status === 'unknown') {
                reasons.push({ field: 'dcr', actual: 'unknown', required, text: 'dcr unknown' });
            }
            else if (status === 'unmet') {
                reasons.push({ field: 'dcr', actual, required, text: 'dcr > limit' });
            }
        }
        reasons.push(...comparison.currentReasons());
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
        { field: 'dcr', weight: 10 },
        { field: 'current', weight: 10 }
    ],
    fieldStatus(request, entry, field, comparison): FieldStatusResult {
        const specs = entry.specs ?? {};
        const cap = request.capability;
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
                const actual = specs.tolerance ?? '';
                return {
                    status: toleranceStatus(cap.tolerance ?? '', actual),
                    required: cap.tolerance ?? '',
                    actual: actual || 'unknown'
                };
            }
            case 'dcr': {
                const actual = readInductorDcr(entry);
                return {
                    status: actual === null ? 'unknown' : actual <= (cap.dcrLimit ?? 0) ? 'met' : 'unmet',
                    required: `${cap.dcrLimit ?? 0}Ω`,
                    actual: actual === null ? 'unknown' : `${actual}Ω`
                };
            }
            case 'current': {
                const dimensions = ['effective', 'rated', 'saturation', 'rms'] as const;
                let unmet = false;
                let unknown = false;
                for (const reason of comparison.currentReasons()) {
                    if (reason.actual === 'unknown')
                        unknown = true;
                    else
                        unmet = true;
                }
                return {
                    status: unmet ? 'unmet' : unknown ? 'unknown' : 'met',
                    required: dimensions
                        .filter((dimension) => (cap.current?.[dimension] ?? 0) > 0)
                        .map((dimension) => `${dimension}=${cap.current?.[dimension]}A`)
                        .join('/'),
                    actual: unmet || unknown ? 'unknown' : '满足'
                };
            }
            default:
                throw new Error(`Unsupported inductor score field: ${field}`);
        }
    },
    matchedItems(entry) {
        const specs = entry.specs;
        const items: string[] = [];
        if (specs.inductance)
            items.push(`感值:${specs.inductance}`);
        if (specs.size)
            items.push(`尺寸:${specs.size}`);
        if (specs.dcr)
            items.push(`DCR:${specs.dcr}`);
        if (specs.ratedCurrent)
            items.push(`电流:${specs.ratedCurrent}`);
        return items;
    }
}
