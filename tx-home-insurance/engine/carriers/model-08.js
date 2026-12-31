import { createSharedCarrierPlugin } from "../sharedEngine.js";
import { getCountyDataset } from "../location.js";
import { interpolateVector, roundCents } from "../tableOps.js";
const WH_CURVE_DEDUCTIBLES = ["1%", "$5,000", "2%", "$10,000", "3%", "5%"];
const ALLOWED_AOP_DEDUCTIBLES = ["$1,000", "$1,500", "$2,000", "$2,500", "$5,000", "$7,500", "$10,000", "0.5%", "1%", "2%", "3%", "5%"];
const ALLOWED_WH_DEDUCTIBLES = ["$1,000", "$1,500", "$2,000", "$2,500", "$5,000", "$7,500", "$10,000", "0.5%", "1%", "2%", "3%", "5%"];
const ONE = new Array(12).fill(1.0);
function dedLabel(ded) {
    const t = ded.trim();
    if (t.endsWith("%"))
        return `${t.slice(0, -1)}% COV A`;
    const n = Number(t.replace(/[^0-9.]/g, "")) || 1000;
    return String(n);
}
function chargeLabel(ded) {
    const t = ded.trim();
    if (t.endsWith("%")) {
        const p = parseFloat(t);
        if (p <= 0.5)
            return "0.5%";
        if (p <= 1)
            return "1.0%";
        if (p <= 2)
            return "2.0%";
        if (p <= 3)
            return "3.0%";
        return "5.0%";
    }
    const n = Number(t.replace(/[^0-9.]/g, "")) || 1000;
    const opts = [1000, 1500, 2000, 2500, 5000, 7500, 10000];
    let best = opts[0];
    for (const o of opts)
        if (Math.abs(o - n) < Math.abs(best - n))
            best = o;
    return `$${best.toLocaleString("en-US")}`;
}
function bandKey(cov, bands) {
    if (cov <= 50000)
        return bands.find((b) => b.includes("UNDER"));
    for (const b of bands) {
        const m = b.match(/^([\d,]+) - ([\d,]+)$/);
        if (m) {
            const lo = Number(m[1].replace(/,/g, ""));
            const hi = Number(m[2].replace(/,/g, ""));
            if (cov >= lo && cov <= hi)
                return b;
        }
        const o = b.match(/^([\d,]+)\s*(?:&|AND)?\s*OVER/i);
        if (o && cov >= Number(o[1].replace(/,/g, "")))
            return b;
    }
    return undefined;
}
function nearestPct(table, pct) {
    const keys = Object.keys(table)
        .map((k) => ({ k, n: parseFloat(k) }))
        .filter((e) => Number.isFinite(e.n))
        .sort((a, b) => a.n - b.n);
    if (keys.length === 0)
        return ONE;
    let best = keys[0];
    for (const e of keys)
        if (Math.abs(e.n - pct) < Math.abs(best.n - pct))
            best = e;
    return table[best.k];
}
const ROOF_MATERIAL_08 = {
    asphalt: "Asphalt/Fiberglass",
    architectural: "Architectural Shingles",
    metal: "Steel Roofing",
    tile: "Clay Tile",
    slate: "Slate",
    wood: "Wood Shake",
};
export function createModel08Plugin(data) {
    const d = data.defaults;
    function resolveZipRecord(zip, county) {
        if (Object.hasOwn(data.tables.zip, zip))
            return data.tables.zip[zip];
        const ds = getCountyDataset();
        if (ds) {
            for (const [z, c] of Object.entries(ds.zipToCounty)) {
                if (c === county && Object.hasOwn(data.tables.zip, z))
                    return data.tables.zip[z];
            }
        }
        return data.tables.zip[d.zip];
    }
    function dedVec(zone, cov, ded) {
        const zt = data.tables.deductible[zone];
        if (!zt)
            return ONE;
        const band = bandKey(cov, Object.keys(zt));
        if (!band)
            return ONE;
        const row = zt[band];
        const label = dedLabel(ded);
        if (Object.hasOwn(row, label))
            return row[label];
        // A percentage deductible missing from this coverage band is below the
        // smallest dollar deductible offered, so price it as that minimum
        // dollar deductible instead of applying no deductible adjustment.
        const t = String(ded).trim();
        if (t.endsWith("%")) {
            const dollars = (parseFloat(t) / 100) * cov;
            const fixed = Object.keys(row)
                .filter((k) => /^\d+$/.test(k))
                .map(Number)
                .sort((a, b) => a - b);
            if (fixed.length) {
                let best = fixed[0];
                for (const f of fixed)
                    if (Math.abs(f - dollars) < Math.abs(best - dollars))
                        best = f;
                if (dollars <= fixed[0])
                    best = fixed[0];
                if (Object.hasOwn(row, String(best)))
                    return row[String(best)];
            }
        }
        return (Object.hasOwn(row, "1% COV A") ? row["1% COV A"] : undefined) ?? ONE;
    }
    return createSharedCarrierPlugin({
        id: data.carrierId,
        name: data.carrierName,
        state: data.state,
        form: data.form,
        helpInsureNames: ["ENCOMPASS INDEPENDENT INSURANCE COMPANY"],
        allowedAopDeductibles: ALLOWED_AOP_DEDUCTIBLES,
        allowedWhDeductibles: ALLOWED_WH_DEDUCTIBLES,
        availableNotAlwaysOnlineWh: [],
        whCurveDeductibles: WH_CURVE_DEDUCTIBLES,
        hasZipTable: true,
        nativeCredit: true,
        uncalibratedRangeMultipliers: data.uncalibratedRangeMultipliers,
        sources: data.sources,
        assumedVariables: [
            "Protection class / town class assumed 3, masonry veneer; one vehicle in household",
            "Roof age, impact-resistant roof credit, and Extended Replacement Cost adjustments estimated from Texas HO-3 benchmarks",
        ],
        notes: [
            "Uses Texas ZIP-to-territory tables (2,043 ZIPs) with within-county variation centered on county state sample prices.",
            "Estimate only, not a binding quote.",
        ],
        computeRaw(input, ctx) {
            const cov = input.coverageA;
            const rebuild = input.rebuildCost && input.rebuildCost > 0 ? input.rebuildCost : cov;
            const itvPct = Math.round((cov / rebuild) * 100);
            const ratingYear = input.ratingYear ?? 2026;
            const age = Math.max(0, ratingYear - input.yearBuilt);
            const roofAgeNum = input.roofAge === "30+" ? 30 : Math.max(0, Math.floor(input.roofAge));
            const zipRec = resolveZipRecord(ctx.location.zip, ctx.location.county);
            const terr = data.tables.territory[zipRec?.territory ?? d.territory] ?? ONE;
            const zones = {
                c6: zipRec?.ded6 ?? "2",
                c7: zipRec?.ded7 ?? "1",
                c11: zipRec?.ded11 ?? "5",
            };
            const aoiTable = data.tables.aoi[d.vehicles] ?? data.tables.aoi["1"];
            const aoiRes = interpolateVector(aoiTable, cov, { extrapolateUpper: true });
            const A = aoiRes.value;
            const P = data.tables.protection[`${d.construction} ${d.townClass}`] ?? ONE;
            const ageKey = String(Math.min(age, 120));
            const AG = data.tables.dwellingAge[ageKey] ?? data.tables.dwellingAge["20"] ?? ONE;
            const group = input.creditProfile === "average" ? d.policyGroupAverage : d.policyGroupGood;
            const PG = data.tables.policyGroup["0"]?.[String(group)] ?? ONE;
            const PP = nearestPct(data.tables.personalProperty, input.covCPct);
            const OS = nearestPct(data.tables.otherStructures, input.otherStructuresPct ?? 10);
            const ALE = nearestPct(data.tables.livingExpense, input.lossOfUsePct ?? 20);
            const RT = data.tables.roofType[ROOF_MATERIAL_08[input.roofMaterial] ?? "Asphalt/Fiberglass"] ?? data.tables.roofType["Asphalt/Fiberglass"] ?? ONE;
            const dedA = dedVec("1", cov, input.aopDed);
            // Estimated roof-age and impact-resistant roof adjustments on Wind/Hail components (6 & 7)
            // Normalized to 1.00 at roofAge=10, impactClass=0 so Denton baseline stays aligned.
            const roofAgeWindHailFactor = 1 + (Math.min(roofAgeNum, 25) - 10) * 0.012;
            const irWindHailFactor = input.impactClass === 4 ? 0.84 : input.impactClass === 3 ? 0.91 : input.impactClass === 2 ? 0.96 : 1.0;
            let basePriceTotal = 0;
            let windHailTotal = 0;
            let compTotal = 0;
            for (let i = 0; i < 12; i++) {
                const c = i + 1;
                let v = data.baseRates[i] * terr[i] * data.rateAdjustment[i] * A[i] * P[i];
                v *= PP[i] * OS[i] * ALE[i] * AG[i] * PG[i];
                let dv;
                if (c === 6)
                    dv = dedVec(zones.c6, cov, input.whDed);
                else if (c === 7)
                    dv = dedVec(zones.c7, cov, input.whDed);
                else if (c === 11)
                    dv = dedVec(zones.c11, cov, input.whDed);
                else
                    dv = dedA;
                v *= dv[i];
                if (input.discounts.claimsFree)
                    v *= data.claimFree[i];
                v *= RT[i];
                if (c === 6 || c === 7)
                    v *= roofAgeWindHailFactor * irWindHailFactor;
                if (input.discounts.autoHomeBasic)
                    v *= 0.92;
                if (input.discounts.loyalty60Mo)
                    v *= 0.97;
                if (input.discounts.connectedHome && (c === 1 || c === 2 || c === 4 || c === 5))
                    v *= 0.96;
                v += data.fixedExpense[i];
                if (c === 10) {
                    v += data.tables.liability[`$${input.liability.toLocaleString("en-US")}`] ?? 24;
                    v += data.tables.guestMedical[`$${(input.medPay ?? 5000).toLocaleString("en-US")}`] ?? 0;
                }
                const rounded = roundCents(v);
                if (c === 6 || c === 7 || c === 11) {
                    windHailTotal = roundCents(windHailTotal + rounded);
                } else {
                    basePriceTotal = roundCents(basePriceTotal + rounded);
                }
                compTotal = roundCents(compTotal + rounded);
            }
            const perils = {
                "Base price": basePriceTotal,
                "Wind & hail": windHailTotal,
            };
            const whCharge = chargeLabel(input.whDed);
            const rrpRate = data.tables.rrp["All Other"]?.[whCharge] ?? 0.11;
            const reinsRate = data.tables.reinsurance["All Other"]?.[whCharge] ?? 0.07;
            const units = cov / 1000;
            const rrp = roundCents(rrpRate * units);
            const reins = roundCents(reinsRate * units);
            const expenseFee = roundCents(rrp + reins);
            const endorsements = {};
            if (input.endorsements.homeProtector) {
                endorsements["Extended Replacement Cost (est.)"] = roundCents(compTotal * 0.035);
            }
            if (input.endorsements.earthquake) {
                endorsements["Earthquake (est.)"] = roundCents((cov / 1000) * 0.35);
            }
            if (input.endorsements.slab) {
                endorsements["Foundation / Slab (est.)"] = roundCents(85 * (cov / 350000));
            }
            if (input.endorsements.mold) {
                endorsements["Mold / Fungi (est.)"] = roundCents(65 * (cov / 350000));
            }
            if (input.endorsements.technology) {
                endorsements["Equipment / Tech (est.)"] = 55;
            }
            if (input.endorsements.waterDamage) {
                endorsements["Water Backup (est.)"] = roundCents(95 * (cov / 350000));
            }
            const endorsementsTotal = Object.values(endorsements).reduce((a, b) => a + b, 0);
            const residence = roundCents(compTotal + expenseFee + endorsementsTotal);
            const fairPlan = roundCents(Math.max(data.surcharges.fairPlanMin, residence * data.surcharges.fairPlanRate));
            const vff = roundCents(data.surcharges.volunteerFire);
            return {
                perils,
                expenseFee,
                endorsements,
                surcharges: { fairPlan, vff },
                itvPct,
                extrapolated: aoiRes.extrapolated,
            };
        },
    });
}
