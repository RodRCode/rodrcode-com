import { classifyForm } from "./forms.js";
import { resolveLocationForCarrier } from "./location.js";
import { roundCents } from "./tableOps.js";
import { getCreditMultiplier } from "./creditAdjust.js";
import { getCarrierValidation, getRangeMultipliers } from "./validation.js";

const DEFAULT_WH_CURVE = ["1%", "$5,000", "2%", "$10,000", "3%", "5%"];

function scaleRecord(rec, factor) {
    const out = {};
    for (const [k, v] of Object.entries(rec)) {
        out[k] = roundCents(v * factor);
    }
    return out;
}

function sumValues(rec) {
    let s = 0;
    for (const v of Object.values(rec))
        s += v;
    return roundCents(s);
}

function assembleTotals(raw, factor, exactTarget) {
    const perils = scaleRecord(raw.perils, factor);
    const sec12ExFee = sumValues(perils);
    const expenseFee = roundCents(raw.expenseFee * factor);
    const sec12Total = roundCents(sec12ExFee + expenseFee);
    const endorsements = scaleRecord(raw.endorsements, factor);
    const endorsementsTotal = sumValues(endorsements);
    const fairPlan = roundCents(raw.surcharges.fairPlan * factor);
    const vff = roundCents(raw.surcharges.vff * factor);
    let surchargesTotal = roundCents(fairPlan + vff);
    let total = roundCents(sec12Total + endorsementsTotal + surchargesTotal);
    if (exactTarget !== undefined && Math.abs(total - exactTarget) > 0 && Math.abs(total - exactTarget) <= 0.15) {
        const diff = roundCents(exactTarget - total);
        const largestKey = Object.keys(perils).sort((a, b) => (perils[b] ?? 0) - (perils[a] ?? 0))[0];
        if (largestKey) {
            perils[largestKey] = roundCents(perils[largestKey] + diff);
        }
        const newSec12Ex = sumValues(perils);
        const newSec12 = roundCents(newSec12Ex + expenseFee);
        total = roundCents(newSec12 + endorsementsTotal + surchargesTotal);
        return {
            perils,
            sec12ExFee: newSec12Ex,
            expenseFee,
            sec12Total: newSec12,
            endorsements,
            endorsementsTotal,
            surcharges: { fairPlan, vff, total: surchargesTotal },
            total,
        };
    }
    return {
        perils,
        sec12ExFee,
        expenseFee,
        sec12Total,
        endorsements,
        endorsementsTotal,
        surcharges: { fairPlan, vff, total: surchargesTotal },
        total,
    };
}

function sameInputShape(a, b) {
    return (a.coverageA === b.coverageA &&
        (a.rebuildCost ?? a.coverageA) === (b.rebuildCost ?? b.coverageA) &&
        a.covCPct === b.covCPct &&
        a.liability === b.liability &&
        a.aopDed === b.aopDed &&
        a.whDed === b.whDed &&
        a.yearBuilt === b.yearBuilt &&
        String(a.roofAge) === String(b.roofAge) &&
        a.impactClass === b.impactClass &&
        (a.county ?? "Denton") === (b.county ?? "Denton") &&
        (a.zip ?? "") === (b.zip ?? "") &&
        (a.creditProfile ?? "good") === (b.creditProfile ?? "good") &&
        JSON.stringify(a.endorsements) === JSON.stringify(b.endorsements) &&
        JSON.stringify(a.discounts) === JSON.stringify(b.discounts));
}

export function createSharedCarrierPlugin(cfg) {
    const formGroup = classifyForm(cfg.form);
    const locationBasis = cfg.hasZipTable ? "zip-table" : "county-sample";
    const whCurve = cfg.whCurveDeductibles ?? DEFAULT_WH_CURVE;
    const callOnlySet = new Set(cfg.availableNotAlwaysOnlineWh ?? []);

    function evalUncalibratedFactor(input, loc) {
        const dentonAlign = cfg.dentonAlignmentFactor ?? 1.0;
        const locFactor = loc.factor;
        const creditFactor = cfg.nativeCredit ? 1.0 : getCreditMultiplier(cfg.id, input.creditProfile);
        return dentonAlign * locFactor * creditFactor;
    }

    function estimate(input, calibration) {
        const loc = resolveLocationForCarrier(input, cfg.id, Boolean(cfg.hasZipTable));
        const validation = getCarrierValidation(cfg.id, loc.county);

        if (calibration && calibration.mode === "peril_vector" && cfg.computePerilVector) {
            const res = cfg.computePerilVector(input, calibration);
            return {
                ...res,
                formGroup,
                location: loc,
                validation,
                windExcluded: Boolean(loc.windExcluded),
                confidence: res.extrapolated ? "Low" : "High",
            };
        }

        const raw = cfg.computeRaw(input, { location: loc });
        const extrapolated = Boolean(raw.extrapolated);

        if (calibration && calibration.mode === "declarations") {
            const baseLoc = resolveLocationForCarrier(calibration.baselineInput, cfg.id, Boolean(cfg.hasZipTable));
            const baseRaw = cfg.computeRaw(calibration.baselineInput, { location: baseLoc });
            const baseUncalFactor = evalUncalibratedFactor(calibration.baselineInput, baseLoc);
            const baseTotals = assembleTotals(baseRaw, baseUncalFactor);
            const targetPrem = roundCents(calibration.currentAnnualPremium);
            const inputForCal = {
                ...input,
                creditProfile: calibration.baselineInput.creditProfile ?? "good",
            };
            const calibratedRaw = cfg.computeRaw(inputForCal, { location: loc });
            const curUncalFactor = evalUncalibratedFactor(inputForCal, loc);
            const calScale = baseTotals.total > 0 ? targetPrem / baseTotals.total : 1.0;
            const effectiveFactor = curUncalFactor * calScale;
            const isAtBaseline = sameInputShape(inputForCal, calibration.baselineInput);
            const totals = assembleTotals(calibratedRaw, effectiveFactor, isAtBaseline ? targetPrem : undefined);
            const deltaVsBaseline = roundCents(totals.total - targetPrem);
            const pctVsBaseline = targetPrem > 0 ? roundCents((deltaVsBaseline / targetPrem) * 100) : 0;
            const notes = [...cfg.notes, ...(raw.extraNotes ?? [])];
            if (extrapolated) {
                notes.push("Coverage amount exceeds published table breakpoints; upper values are linearly extrapolated (lower confidence).");
            }
            const confidence = cfg.isEstimated || extrapolated ? "Low" : "High";
            return {
                carrierId: cfg.id,
                carrierName: cfg.name,
                state: cfg.state,
                form: cfg.form,
                formGroup,
                confidence,
                extrapolated,
                location: loc,
                validation,
                windExcluded: Boolean(loc.windExcluded),
                mode: "calibrated_declarations",
                inputs: { ...input, county: loc.county, zip: loc.zip, itvPct: raw.itvPct },
                ...totals,
                calibrationFactor: Number(calScale.toFixed(6)),
                deltaVsBaseline,
                pctVsBaseline,
                assumedVariables: [
                    "Matched to your current annual price; credit, local area, and insurer rules are built into that baseline",
                    ...(raw.extraAssumed ?? []),
                ],
                notes,
                sources: cfg.sources,
            };
        }

        // Uncalibrated mode
        let factor = evalUncalibratedFactor(input, loc);
        if (cfg.hasZipTable && loc.benchZip && loc.zip !== loc.benchZip) {
            const benchLoc = { ...loc, zip: loc.benchZip };
            const benchRaw = cfg.computeRaw(input, { location: benchLoc });
            const rawCur = sumValues(raw.perils) + raw.expenseFee;
            const rawBench = sumValues(benchRaw.perils) + benchRaw.expenseFee;
            if (rawCur > 0 && rawBench > 0) {
                const ratio = rawCur / rawBench;
                const clamped = Math.max(0.80, Math.min(1.25, ratio));
                if (clamped !== ratio) factor *= clamped / ratio;
            }
        }
        const totals = assembleTotals(raw, factor);
        const band = getRangeMultipliers(Boolean(cfg.isEstimated), validation, extrapolated);
        const assumedVariables = [
            loc.note,
            ...cfg.assumedVariables,
            ...(raw.extraAssumed ?? []),
        ];
        if (!cfg.nativeCredit && (input.creditProfile ?? "good") === "average") {
            assumedVariables.push("Credit level adjustment approximated from state sample prices");
        }
        const notes = [...cfg.notes, ...(raw.extraNotes ?? [])];
        if (extrapolated) {
            notes.push("Coverage amount is above the standard table range; upper values are estimated.");
        }
        if (loc.windExcluded) {
            notes.push("In this coastal county, this insurer's public sample price typically excludes wind and hail coverage (which is bought separately through the Texas Windstorm Insurance Association).");
        }
        const confidence = cfg.isEstimated || extrapolated || !validation.validated ? "Low" : "Medium";
        return {
            carrierId: cfg.id,
            carrierName: cfg.name,
            state: cfg.state,
            form: cfg.form,
            formGroup,
            confidence,
            extrapolated,
            location: loc,
            validation,
            windExcluded: Boolean(loc.windExcluded),
            mode: "uncalibrated_range",
            inputs: { ...input, county: loc.county, zip: loc.zip, itvPct: raw.itvPct },
            ...totals,
            range: {
                low: roundCents(totals.total * band.low),
                typical: roundCents(totals.total * band.typical),
                high: roundCents(totals.total * band.high),
            },
            assumedVariables,
            notes,
            sources: cfg.sources,
        };
    }

    function windHailSensitivity(input, calibration) {
        const current = estimate(input, calibration).total;
        return whCurve.map((ded) => {
            const est = estimate({ ...input, whDed: ded }, calibration);
            return {
                deductible: ded,
                total: est.total,
                deltaVsCurrent: roundCents(est.total - current),
                availableNotAlwaysOnline: callOnlySet.has(ded),
            };
        });
    }

    return {
        id: cfg.id,
        name: cfg.name,
        state: cfg.state,
        form: cfg.form,
        formGroup,
        locationBasis,
        helpInsureNames: cfg.helpInsureNames,
        eligibilityNote: cfg.eligibilityNote,
        allowedAopDeductibles: cfg.allowedAopDeductibles,
        allowedWhDeductibles: cfg.allowedWhDeductibles,
        availableNotAlwaysOnlineWh: cfg.availableNotAlwaysOnlineWh,
        isEstimated: cfg.isEstimated,
        estimate,
        windHailSensitivity,
    };
}
