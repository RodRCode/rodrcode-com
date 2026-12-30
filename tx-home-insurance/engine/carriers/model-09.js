import { createSharedCarrierPlugin } from "../sharedEngine.js";
import { getCountyDataset } from "../location.js";
import { interpolateVectorPairs, parseDeductibleRatio, roundCents } from "../tableOps.js";
const WH_CURVE_DEDUCTIBLES = ["1%", "2%", "3%", "5%"];
const ALLOWED_AOP_DEDUCTIBLES = ["$1,000", "$2,500", "$5,000", "1%", "2%", "3%", "5%"];
const ALLOWED_WH_DEDUCTIBLES = ["1%", "2%", "3%", "5%"];
const ONE = [1, 1, 1, 1, 1];
export function createModel09Plugin(data) {
    function resolveZipVec(zip, county) {
        if (data.tables.zip[zip])
            return data.tables.zip[zip];
        const ds = getCountyDataset();
        if (ds) {
            for (const [z, c] of Object.entries(ds.zipToCounty)) {
                if (c === county && data.tables.zip[z])
                    return data.tables.zip[z];
            }
        }
        return data.tables.zip[data.defaults.zip] ?? ONE;
    }
    function aopVec(cov, ded) {
        const parsed = parseDeductibleRatio(ded, cov);
        const pct = parsed.ratio * 100;
        const lookup = (key) => {
            const table = data.tables.aopDeductible[key];
            if (!table)
                return ONE;
            const lims = Object.keys(table).map(Number).sort((a, b) => a - b);
            for (const l of lims)
                if (cov <= l)
                    return table[String(l)];
            return table[String(lims[lims.length - 1])];
        };
        const opts = Object.keys(data.tables.aopDeductible)
            .filter((k) => k.endsWith("%"))
            .map((k) => parseFloat(k))
            .sort((a, b) => a - b);
        let v;
        if (opts.length === 0) {
            v = ONE;
        }
        else if (pct <= opts[0]) {
            v = [...lookup(`${opts[0]}%`)];
        }
        else if (pct >= opts[opts.length - 1]) {
            v = [...lookup(`${opts[opts.length - 1]}%`)];
        }
        else {
            v = [...lookup(`${opts[0]}%`)];
            for (let i = 0; i < opts.length - 1; i++) {
                if (pct >= opts[i] && pct <= opts[i + 1]) {
                    const a = lookup(`${opts[i]}%`);
                    const b = lookup(`${opts[i + 1]}%`);
                    const t = (pct - opts[i]) / (opts[i + 1] - opts[i]);
                    v = a.map((x, j) => x + t * (b[j] - x));
                    break;
                }
            }
        }
        v[2] = 1;
        v[4] = 1;
        return v;
    }
    function whVec(cov, ded) {
        const parsed = parseDeductibleRatio(ded, cov);
        const pct = parsed.ratio * 100;
        const lookup = (p) => {
            const table = data.tables.whDeductible[`${p}%`];
            if (!table)
                return ONE;
            const lims = Object.keys(table).map(Number).sort((a, b) => a - b);
            for (const l of lims)
                if (cov <= l)
                    return table[String(l)];
            return table[String(lims[lims.length - 1])];
        };
        const opts = Object.keys(data.tables.whDeductible)
            .map((k) => parseFloat(k))
            .sort((a, b) => a - b);
        if (opts.length === 0)
            return ONE;
        if (pct <= opts[0])
            return lookup(opts[0]);
        if (pct >= opts[opts.length - 1])
            return lookup(opts[opts.length - 1]);
        for (let i = 0; i < opts.length - 1; i++) {
            if (pct >= opts[i] && pct <= opts[i + 1]) {
                const a = lookup(opts[i]);
                const b = lookup(opts[i + 1]);
                const t = (pct - opts[i]) / (opts[i + 1] - opts[i]);
                return a.map((x, j) => x + t * (b[j] - x));
            }
        }
        return lookup(opts[0]);
    }
    return createSharedCarrierPlugin({
        id: data.carrierId,
        name: data.carrierName,
        state: data.state,
        form: data.form,
        helpInsureNames: ["INTEGON NATIONAL INSURANCE COMPANY"],
        allowedAopDeductibles: ALLOWED_AOP_DEDUCTIBLES,
        allowedWhDeductibles: ALLOWED_WH_DEDUCTIBLES,
        availableNotAlwaysOnlineWh: [],
        whCurveDeductibles: WH_CURVE_DEDUCTIBLES,
        hasZipTable: true,
        uncalibratedRangeMultipliers: data.uncalibratedRangeMultipliers,
        sources: data.sources,
        assumedVariables: [
            "Underwriting group assumed standard good-credit baseline unless calibrated",
            "Impact-resistant roof credit and Extended Replacement Cost estimated from Texas HO-3 benchmarks",
        ],
        notes: [
            "Uses full Texas ZIP-level territory table (2,697 ZIPs) and 5-peril rating structure. Amounts above $1M are extrapolated.",
            "Estimate only, not a binding quote.",
        ],
        computeRaw(input, ctx) {
            const cov = input.coverageA;
            const rebuild = input.rebuildCost && input.rebuildCost > 0 ? input.rebuildCost : cov;
            const itvPct = Math.round((cov / rebuild) * 100);
            const ratingYear = input.ratingYear ?? 2026;
            const homeAge = Math.max(0, ratingYear - input.yearBuilt);
            const roofAge = input.roofAge === "30+" ? 31 : Math.max(0, Math.floor(input.roofAge));
            const terr = resolveZipVec(ctx.location.zip, ctx.location.county);
            const aoiRes = interpolateVectorPairs(data.tables.aoi, cov, { extrapolateUpper: true });
            const steps = [
                terr,
                aoiRes.value,
                aopVec(cov, input.aopDed),
                whVec(cov, input.whDed),
                data.tables.dwellingAge[String(Math.min(homeAge, 115))] ?? ONE,
                data.tables.roofAge[roofAge >= 31 ? "31+" : String(roofAge)] ?? ONE,
                data.tables.liability[String(input.liability)] ?? ONE,
                data.tables.uwGroup[String(data.defaults.uwGroup)] ?? ONE,
            ];
            if (input.discounts.claimsFree)
                steps.push(...Object.values(data.claimsZero));
            const irWindFactor = input.impactClass === 4 ? 0.85 : input.impactClass === 3 ? 0.92 : input.impactClass === 2 ? 0.96 : 1.0;
            const perils = {};
            let sum = 0;
            for (let i = 0; i < 5; i++) {
                let v = data.baseRates[i];
                for (const s of steps)
                    v = roundCents(v * (s[i] ?? 1));
                if (i === 2 || i === 4)
                    v = roundCents(v * irWindFactor);
                if (input.discounts.autoHomeBasic)
                    v = roundCents(v * 0.92);
                if (input.discounts.loyalty60Mo)
                    v = roundCents(v * 0.97);
                if (input.discounts.connectedHome && (i === 0 || i === 1))
                    v = roundCents(v * 0.96);
                perils[data.perils[i]] = v;
                sum = roundCents(sum + v);
            }
            const endorsements = {};
            if (input.endorsements.homeProtector) {
                endorsements["Extended Replacement Cost (est.)"] = roundCents(sum * 0.035);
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
            return {
                perils,
                expenseFee: 0,
                endorsements,
                surcharges: { fairPlan: 0, vff: 0 },
                itvPct,
                extrapolated: aoiRes.extrapolated,
            };
        },
    });
}
