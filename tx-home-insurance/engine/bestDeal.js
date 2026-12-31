import { classifyForm, matchesFormFilter } from "./forms.js";
import { resolveLocationForCarrier } from "./location.js";
import { getCarrierValidation } from "./validation.js";
import { parseDeductibleRatio, roundCents } from "./tableOps.js";

const DEFAULT_AOP_OPTIONS = ["$1,000", "$2,500", "$5,000", "1%", "2%"];
const DEFAULT_WH_OPTIONS = ["1%", "2%", "3%", "5%"];
const COV_C_OPTIONS = [25, 35, 50, 75, 100];
const LIABILITY_OPTIONS = [300000, 500000, 1000000];

export function deductibleToDollars(ded, covA) {
    return parseDeductibleRatio(ded, covA).dollars;
}

function deductibleDollars(ded, covA) {
    return parseDeductibleRatio(ded, covA).dollars;
}

function buildTradeoffs(current, rec, callOnlyWh, eligibilityNote, sourceType, windExcluded) {
    const notes = [];
    if (rec.aopDed !== current.aopDed) {
        notes.push("Deductible for most claims: " + rec.aopDed);
    }
    if (rec.whDed !== current.whDed) {
        notes.push("Wind & hail deductible: " + rec.whDed);
    }
    if (rec.covCPct !== current.covCPct) {
        notes.push("Personal belongings: " + rec.covCPct + "%");
    }
    if (rec.liability !== current.liability) {
        notes.push("Personal liability: $" + rec.liability.toLocaleString("en-US"));
    }
    if (windExcluded) {
        notes.push("Likely excludes wind & hail (windstorm pool separate)");
    }
    if (callOnlyWh) {
        notes.push("Wind & hail deductible may require calling the insurer");
    }
    if (eligibilityNote) {
        notes.push(eligibilityNote);
    }
    if (sourceType === "estimated-model") {
        notes.push("Rough market range — verify with an official quote");
    }
    if (notes.length === 0) {
        notes.push("Matches your exact coverage and deductibles");
    }
    return notes;
}

export function findBestDeals(params) {
    const {
        currentInput,
        anchorPlugin,
        allPlugins,
        helpInsure,
        calibration,
        constraints = {},
    } = params;

    const creditProfile = constraints.creditProfile ?? currentInput.creditProfile ?? "good";
    const formFilter = constraints.formFilter ?? "ho3-equivalent";
    const includeMilitaryOnly = constraints.includeMilitaryOnly ?? true;
    const includeCallOnly = constraints.includeCallOnlyDeductibles ?? false;
    const includeEstimated = constraints.includeEstimated ?? true;
    const topN = constraints.topN ?? 12;

    const evalCurrent = { ...currentInput, creditProfile };
    const currentEst = anchorPlugin.estimate(evalCurrent, calibration);
    const anchorFormGroup = currentEst.formGroup ?? classifyForm(anchorPlugin.form);
    const loc = currentEst.location ?? resolveLocationForCarrier(evalCurrent, anchorPlugin.id, false);

    // Like-for-like guarantee: NEVER drop dwelling coverage below user's coverage,
    // NEVER suggest higher deductibles than user chose, NEVER lower liability.
    const safeFloor = Math.max(100000, currentInput.coverageA);
    const minCovA = Math.max(safeFloor, constraints.minCoverageA ?? currentInput.coverageA);
    const targetCovA = Math.max(currentInput.coverageA, minCovA);
    const candidateCovA = targetCovA;

    const currentAopDollars = deductibleDollars(currentInput.aopDed, candidateCovA);
    const currentWhDollars = deductibleDollars(currentInput.whDed, candidateCovA);
    const reqMaxAop = constraints.maxAopDollars ?? constraints.maxAopDedDollars;
    const maxAopDollars = Math.min(currentAopDollars, reqMaxAop ?? currentAopDollars);
    const reqMaxWh = constraints.maxWhDollars ?? constraints.maxWhDedDollars;
    const maxWhDollars = Math.min(currentWhDollars, reqMaxWh ?? currentWhDollars);

    const minCovC = Math.max(currentInput.covCPct, constraints.minCovCPct ?? currentInput.covCPct);
    const minLiability = Math.max(currentInput.liability, constraints.minLiability ?? currentInput.liability);
    const validCovC = COV_C_OPTIONS.find((c) => c >= minCovC) ?? currentInput.covCPct;
    const validLiab = LIABILITY_OPTIONS.find((l) => l >= minLiability) ?? currentInput.liability;

    const reqEnd = constraints.requiredEndorsements ?? {};
    const candidateEndorsements = {
        ...currentInput.endorsements,
        homeProtector: (constraints.requireHomeProtector || reqEnd.homeProtector) ? true : currentInput.endorsements.homeProtector,
        waterDamage: (constraints.requireWaterDamage || reqEnd.waterDamage) ? true : currentInput.endorsements.waterDamage,
        slab: (constraints.requireSlab || reqEnd.slab) ? true : currentInput.endorsements.slab,
        mold: reqEnd.mold ? true : currentInput.endorsements.mold,
        earthquake: reqEnd.earthquake ? true : currentInput.endorsements.earthquake,
        technology: reqEnd.technology ? true : currentInput.endorsements.technology,
    };

    const detailedOptions = [];
    const estimatedOptions = [];
    let candidatesEvaluated = 0;

    for (const plugin of allPlugins) {
        if (plugin.isEstimated && !includeEstimated)
            continue;
        const validation = getCarrierValidation(plugin.id, loc.county);
        if (!validation.validated)
            continue;

        const isMilitaryOnly = Boolean(plugin.eligibilityNote && /eligib|military|veteran/i.test(plugin.eligibilityNote));
        if (isMilitaryOnly && !includeMilitaryOnly)
            continue;
        const pFormGroup = plugin.formGroup ?? classifyForm(plugin.form);
        if (!matchesFormFilter(pFormGroup, anchorFormGroup, formFilter))
            continue;

        // Like-for-like deductible matching: exact match first, otherwise the closest allowed deductible <= user's deductible
        const allowedAop = plugin.allowedAopDeductibles ?? DEFAULT_AOP_OPTIONS;
        const aopEligible = allowedAop
            .map((d) => ({ d, dollars: deductibleDollars(d, candidateCovA) }))
            .filter((x) => x.dollars <= maxAopDollars + 1)
            .sort((a, b) => b.dollars - a.dollars); // closest to user's deductible without exceeding it

        const whCallOnly = new Set(plugin.availableNotAlwaysOnlineWh ?? []);
        const allowedWh = (plugin.allowedWhDeductibles ?? DEFAULT_WH_OPTIONS).filter(
            (d) => includeCallOnly || !whCallOnly.has(d)
        );
        const whEligible = allowedWh
            .map((d) => ({ d, dollars: deductibleDollars(d, candidateCovA) }))
            .filter((x) => x.dollars <= maxWhDollars + 1)
            .sort((a, b) => b.dollars - a.dollars);

        // If carrier has no deductible <= user's max, skip it rather than silently raising their deductible
        if (aopEligible.length === 0 || whEligible.length === 0)
            continue;

        const chosenAop = aopEligible[0].d;
        const chosenWh = whEligible[0].d;

        const cand = {
            ...evalCurrent,
            coverageA: candidateCovA,
            rebuildCost: Math.max(evalCurrent.rebuildCost ?? candidateCovA, candidateCovA),
            covCPct: validCovC,
            liability: validLiab,
            aopDed: chosenAop,
            whDed: chosenWh,
            endorsements: candidateEndorsements,
        };
        const cal = plugin.id === anchorPlugin.id ? calibration : undefined;
        const bestEst = plugin.estimate(cand, cal);
        candidatesEvaluated++;

        const names = (plugin.helpInsureNames ?? []).map((n) => n.toUpperCase());
        const hiPolicy = helpInsure.policies.find((p) => names.includes(p.insurer.toUpperCase())) ?? null;
        const sourceType = plugin.isEstimated ? "estimated-model" : "detailed-model";
        const callOnlyDeductible = whCallOnly.has(chosenWh);
        const windExcluded = Boolean(bestEst.windExcluded ?? bestEst.location?.windExcluded);
        const allowComparisonDelta = !plugin.isEstimated && (!anchorPlugin.isEstimated || Boolean(calibration));
        const savingsVsCurrent = allowComparisonDelta ? roundCents(currentEst.total - bestEst.total) : null;
        const savingsPct = allowComparisonDelta && currentEst.total > 0
            ? roundCents(((currentEst.total - bestEst.total) / currentEst.total) * 100)
            : null;

        const opt = {
            rank: 0,
            insurer: plugin.name,
            carrierId: plugin.id,
            policyForm: plugin.form,
            formGroup: pFormGroup,
            sourceType,
            confidence: bestEst.confidence ?? (plugin.isEstimated ? "Low" : "Medium"),
            confidenceReason: plugin.isEstimated
                ? "Rough market range"
                : bestEst.mode !== "uncalibrated_range"
                    ? "Matched to your current price"
                    : "Detailed estimate checked against " + loc.county + " County samples",
            locationBasis: bestEst.location?.basis ?? plugin.locationBasis ?? "county-sample",
            windExcluded,
            estimatedAnnual: bestEst.total,
            range: bestEst.range ?? {
                low: roundCents(bestEst.total * 0.92),
                typical: bestEst.total,
                high: roundCents(bestEst.total * 1.08),
            },
            savingsVsCurrent,
            savingsPct,
            recommendedInput: cand,
            tradeoffs: buildTradeoffs(evalCurrent, cand, callOnlyDeductible, plugin.eligibilityNote ?? null, sourceType, windExcluded),
            eligibilityNote: plugin.eligibilityNote ?? null,
            isMilitaryOnly,
            callOnlyDeductible,
            amBest: hiPolicy?.amBest ?? null,
            complaintIndex: hiPolicy?.complaintIndex ?? null,
        };
        if (plugin.isEstimated) {
            estimatedOptions.push(opt);
        } else {
            detailedOptions.push(opt);
        }
    }

    detailedOptions.sort((a, b) => a.estimatedAnnual - b.estimatedAnnual || a.insurer.localeCompare(b.insurer));
    estimatedOptions.sort((a, b) => a.estimatedAnnual - b.estimatedAnnual || a.insurer.localeCompare(b.insurer));
    detailedOptions.forEach((o, i) => (o.rank = i + 1));
    estimatedOptions.forEach((o, i) => (o.rank = i + 1));

    const options = [...detailedOptions, ...estimatedOptions].slice(0, topN);
    return {
        currentEstimate: currentEst.total,
        anchorCarrierName: anchorPlugin.name,
        county: loc.county,
        formFilter,
        coverageFloorApplied: safeFloor,
        candidatesEvaluated,
        options,
        detailedOptions,
        estimatedOptions,
        bestDetailedModel: detailedOptions[0] ?? null,
    };
}
