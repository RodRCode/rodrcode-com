import { classifyForm, matchesFormFilter } from "./forms.js";
import { resolveLocationForCarrier, getCountyTwiaStatus } from "./location.js";
import { getCarrierValidation } from "./validation.js";
import { roundCents } from "./tableOps.js";

function findMatchingHelpInsurePolicy(plugin, helpInsure) {
    const names = (plugin.helpInsureNames ?? []).map((n) => n.toUpperCase());
    for (const p of helpInsure.policies) {
        if (names.includes(p.insurer.toUpperCase()))
            return p;
    }
    return null;
}

function quantile(sorted, q) {
    if (sorted.length === 0) return 0;
    if (sorted.length === 1) return sorted[0];
    const pos = (sorted.length - 1) * q;
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (pos - lo) * (sorted[hi] - sorted[lo]);
}

export function compareAcrossCarriers(params) {
    const {
        input,
        anchorPlugin,
        allPlugins,
        helpInsure,
        calibration,
        creditProfile = input.creditProfile ?? "good",
        formFilter = "ho3-equivalent",
    } = params;

    const evalInput = { ...input, creditProfile };
    const isCalibrated = Boolean(calibration);
    const anchorEst = anchorPlugin.estimate(evalInput, calibration);
    const anchorFormGroup = anchorEst.formGroup ?? classifyForm(anchorPlugin.form);
    const anchorLoc = anchorEst.location ?? resolveLocationForCarrier(evalInput, anchorPlugin.id, false);
    const twia = getCountyTwiaStatus(anchorLoc.county);

    const detailedRows = [];
    const estimatedRows = [];
    const unvalidatedRows = [];
    let excludedByFormCount = 0;

    for (const plugin of allPlugins) {
        const isSelected = plugin.id === anchorPlugin.id;
        const est = isSelected ? anchorEst : plugin.estimate(evalInput);
        const formGroup = est.formGroup ?? classifyForm(plugin.form);
        const hiPolicy = findMatchingHelpInsurePolicy(plugin, helpInsure);
        const validation = est.validation ?? getCarrierValidation(plugin.id, anchorLoc.county);

        if (!isSelected && !matchesFormFilter(formGroup, anchorFormGroup, formFilter)) {
            excludedByFormCount++;
            continue;
        }

        const sourceType = plugin.isEstimated ? "estimated-model" : "detailed-model";
        const isMilitaryOnly = Boolean(plugin.eligibilityNote && /eligib|military|veteran/i.test(plugin.eligibilityNote));
        const extrapolated = Boolean(est.extrapolated);
        const windExcluded = Boolean(est.windExcluded ?? est.location?.windExcluded);

        let confidence;
        let confidenceReason;
        if (!validation.validated) {
            confidence = "Low";
            confidenceReason = validation.reason ?? "Not enough public sample data for this county";
        } else if (plugin.isEstimated) {
            confidence = "Low";
            confidenceReason = extrapolated
                ? "Rough market estimate above standard coverage tables — treat as a wide range"
                : "Rough market estimate — treat as a range";
        } else if (extrapolated) {
            confidence = "Low";
            confidenceReason = "Detailed estimate above standard coverage tables";
        } else if (isSelected && isCalibrated) {
            confidence = "High";
            confidenceReason = "Matched to your current annual price";
        } else {
            confidence = "Medium";
            confidenceReason = "Detailed estimate checked against " + anchorLoc.county + " County samples";
        }

        const range = est.range ?? {
            low: roundCents(est.total * 0.92),
            typical: est.total,
            high: roundCents(est.total * 1.08),
        };

        const allowDelta = validation.validated && !plugin.isEstimated && (!anchorPlugin.isEstimated || isCalibrated);
        const deltaVsSelected = allowDelta ? roundCents(est.total - anchorEst.total) : null;
        const pctVsSelected = allowDelta && anchorEst.total > 0
            ? roundCents(((est.total - anchorEst.total) / anchorEst.total) * 100)
            : null;

        const sampleRateAt350k = hiPolicy
            ? (creditProfile === "average" ? hiPolicy.avgCreditRate : hiPolicy.goodCreditRate)
            : null;

        const row = {
            rank: 0,
            insurer: plugin.name,
            carrierId: plugin.id,
            policyForm: plugin.form,
            formGroup,
            sourceType,
            confidence,
            confidenceReason,
            validated: Boolean(validation.validated),
            validationReason: validation.reason ?? null,
            validationErrPct: validation.errPct ?? null,
            windExcluded,
            locationBasis: est.location?.basis ?? plugin.locationBasis ?? "county-sample",
            extrapolated,
            estimatedAnnual: est.total,
            range,
            deltaVsSelected,
            pctVsSelected,
            amBest: hiPolicy?.amBest ?? null,
            complaintIndex: hiPolicy?.complaintIndex ?? null,
            sampleRateAt350k,
            eligibilityNote: plugin.eligibilityNote ?? null,
            isSelected,
            isMilitaryOnly,
        };

        if (!validation.validated) {
            unvalidatedRows.push(row);
        } else if (plugin.isEstimated) {
            estimatedRows.push(row);
        } else {
            detailedRows.push(row);
        }
    }

    detailedRows.sort((a, b) => a.estimatedAnnual - b.estimatedAnnual || a.insurer.localeCompare(b.insurer));
    estimatedRows.sort((a, b) => a.estimatedAnnual - b.estimatedAnnual || a.insurer.localeCompare(b.insurer));
    unvalidatedRows.sort((a, b) => a.insurer.localeCompare(b.insurer));
    detailedRows.forEach((r, i) => (r.rank = i + 1));
    estimatedRows.forEach((r, i) => (r.rank = i + 1));

    const rows = [...detailedRows, ...estimatedRows];

    // Honest market range built from validated insurers (preferring wind-included insurers for coastal range consistency)
    const rangePool = twia === true
        ? rows.filter((r) => !r.windExcluded)
        : rows;
    const effectivePool = rangePool.length >= 3 ? rangePool : rows;
    const sortedTotals = effectivePool.map((r) => r.estimatedAnnual).sort((a, b) => a - b);
    const marketRange = sortedTotals.length > 0
        ? {
            low: Math.round(quantile(sortedTotals, 0.2)),
            median: Math.round(quantile(sortedTotals, 0.5)),
            high: Math.round(quantile(sortedTotals, 0.8)),
            min: Math.round(sortedTotals[0]),
            max: Math.round(sortedTotals[sortedTotals.length - 1]),
            validatedCount: effectivePool.length,
            totalValidated: rows.length,
            unvalidatedCount: unvalidatedRows.length,
            county: anchorLoc.county,
            twia,
            hasWindExcluded: rows.some((r) => r.windExcluded),
        }
        : null;

    return {
        anchorCarrierId: anchorPlugin.id,
        anchorCarrierName: anchorPlugin.name,
        anchorEstimate: anchorEst.total,
        anchorFormGroup,
        formFilter,
        creditProfile,
        county: anchorLoc.county,
        zip: anchorLoc.zip,
        twia,
        isCalibrated,
        marketRange,
        rows,
        detailedRows,
        estimatedRows,
        unvalidatedRows,
        excludedByFormCount,
    };
}

export const estimateAcrossCarriers = compareAcrossCarriers;
