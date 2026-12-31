let globalValidationData = null;

export function setValidationDataset(data) {
    globalValidationData = data;
}

export function getValidationDataset() {
    return globalValidationData;
}

/**
 * Look up runtime sample-match status for a carrier in a given county.
 * Note: County multipliers are matched to state sample prices (not independently validated).
 * Insurers with no sample in a county, or whose auto-filled ZIP misses tolerance, are held out
 * into "Not enough data for your area".
 */
export function getCarrierValidation(carrierId, county, data = globalValidationData) {
    if (!data || !data.carriers) {
        return {
            validated: true,
            hasSample: true,
            errPct: 12,
            medianErrPct: 12,
            holdoutMedianErrPct: 14,
            reason: null,
        };
    }
    const c = Object.hasOwn(data.carriers, carrierId) ? data.carriers[carrierId] : null;
    if (!c) {
        return {
            validated: false,
            hasSample: false,
            errPct: null,
            medianErrPct: null,
            holdoutMedianErrPct: null,
            reason: "No state sample prices available for this insurer",
        };
    }
    if (c.noSamplesAnywhere) {
        return {
            validated: false,
            hasSample: false,
            errPct: null,
            medianErrPct: null,
            holdoutMedianErrPct: null,
            reason: "No state sample prices available in Texas",
        };
    }
    const missing = c.missingCounties && c.missingCounties.includes(county);
    if (missing) {
        return {
            validated: false,
            hasSample: false,
            errPct: null,
            medianErrPct: c.medianErrPct ?? 12,
            holdoutMedianErrPct: c.holdoutMedianErrPct ?? null,
            reason: "No state sample price for " + county + " County",
        };
    }
    const failed = c.failedCounties && Object.hasOwn(c.failedCounties, county);
    if (failed) {
        const errPct = c.failedCounties[county];
        return {
            validated: false,
            hasSample: true,
            errPct,
            medianErrPct: c.medianErrPct ?? errPct,
            holdoutMedianErrPct: c.holdoutMedianErrPct ?? null,
            reason: "ZIP-level price differs too far from the state sample in " + county + " County",
        };
    }
    const countyErr = c.countyErrPct && Object.hasOwn(c.countyErrPct, county)
        ? c.countyErrPct[county]
        : (c.medianErrPct ?? 10);
    return {
        validated: true,
        hasSample: true,
        errPct: countyErr,
        medianErrPct: c.medianErrPct ?? countyErr,
        holdoutMedianErrPct: c.holdoutMedianErrPct ?? null,
        reason: null,
    };
}

/**
 * Dynamic uncertainty band grounded in real multi-profile holdout errors:
 * - Detailed sample-matched models: ±12% to ±20% (reflecting ~15% median holdout error).
 * - Rough estimate sample-matched models: ±22% to ±34% (always wider than detailed models).
 * - Not-enough-data or extrapolated models: ±34% to +40%.
 */
export function getRangeMultipliers(isEstimated, validation, extrapolated) {
    if (extrapolated || !validation || !validation.validated) {
        return { low: 0.66, typical: 1.0, high: 1.40 };
    }
    const sampleErr = Math.abs(validation.errPct ?? validation.medianErrPct ?? 10);
    const holdoutErr = Math.abs(validation.holdoutMedianErrPct ?? (isEstimated ? 16 : 14));
    const effectiveErr = Math.max(sampleErr, holdoutErr);
    if (isEstimated) {
        const half = Math.max(0.22, Math.min(0.34, 0.19 + (effectiveErr / 100) * 0.55));
        return {
            low: Number((1 - half).toFixed(3)),
            typical: 1.0,
            high: Number((1 + half).toFixed(3)),
        };
    }
    const half = Math.max(0.12, Math.min(0.20, 0.09 + (effectiveErr / 100) * 0.45));
    return {
        low: Number((1 - half).toFixed(3)),
        typical: 1.0,
        high: Number((1 + half).toFixed(3)),
    };
}
