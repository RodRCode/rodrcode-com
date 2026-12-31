let globalValidationData = null;

export function setValidationDataset(data) {
    globalValidationData = data;
}

export function getValidationDataset() {
    return globalValidationData;
}

/**
 * Look up runtime validation status for a carrier in a given county.
 * If no validation dataset is loaded, treats carriers as validated with baseline spreads.
 */
export function getCarrierValidation(carrierId, county, data = globalValidationData) {
    if (!data || !data.carriers) {
        return {
            validated: true,
            hasSample: true,
            errPct: 8,
            medianErrPct: 8,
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
            reason: "No public sample prices available for this insurer",
        };
    }
    if (c.noSamplesAnywhere) {
        return {
            validated: false,
            hasSample: false,
            errPct: null,
            medianErrPct: null,
            reason: "No public sample prices available in Texas",
        };
    }
    const missing = c.missingCounties && c.missingCounties.includes(county);
    if (missing) {
        return {
            validated: false,
            hasSample: false,
            errPct: null,
            medianErrPct: c.medianErrPct ?? 10,
            reason: "No public sample price for " + county + " County",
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
            reason: "Outside accuracy range for " + county + " County",
        };
    }
    const countyErr = c.countyErrPct && Object.hasOwn(c.countyErrPct, county)
        ? c.countyErrPct[county]
        : (c.medianErrPct ?? 8);
    return {
        validated: true,
        hasSample: true,
        errPct: countyErr,
        medianErrPct: c.medianErrPct ?? countyErr,
        reason: null,
    };
}

/**
 * Dynamic uncertainty band:
 * - Detailed validated models: narrow (±8% to ±16%), growing with county validation error.
 * - Rough estimated validated models: wider (±18% to ±32%), always wider than detailed models.
 * - Unvalidated or extrapolated models: wide (±32% to +38%).
 */
export function getRangeMultipliers(isEstimated, validation, extrapolated) {
    if (extrapolated || !validation || !validation.validated) {
        return { low: 0.68, typical: 1.0, high: 1.38 };
    }
    const err = Math.abs(validation.errPct ?? validation.medianErrPct ?? 8);
    if (isEstimated) {
        const half = Math.max(0.18, Math.min(0.32, 0.16 + (err / 100) * 0.8));
        return {
            low: Number((1 - half).toFixed(3)),
            typical: 1.0,
            high: Number((1 + half).toFixed(3)),
        };
    }
    const half = Math.max(0.08, Math.min(0.16, 0.06 + (err / 100) * 0.6));
    return {
        low: Number((1 - half).toFixed(3)),
        typical: 1.0,
        high: Number((1 + half).toFixed(3)),
    };
}
