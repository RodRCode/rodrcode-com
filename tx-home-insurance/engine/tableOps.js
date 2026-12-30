export function roundCents(value) {
    return Math.round(value * 100) / 100;
}
export function lookupNumericBracket(table, target) {
    const keys = Object.keys(table)
        .map(Number)
        .filter((k) => !Number.isNaN(k))
        .sort((a, b) => a - b);
    if (keys.length === 0)
        return 1.0;
    if (target <= keys[0])
        return table[String(keys[0])];
    if (target >= keys[keys.length - 1])
        return table[String(keys[keys.length - 1])];
    for (let i = 0; i < keys.length - 1; i++) {
        const lo = keys[i];
        const hi = keys[i + 1];
        if (target >= lo && target <= hi) {
            if (target === lo)
                return table[String(lo)];
            if (target === hi)
                return table[String(hi)];
            const t = (target - lo) / (hi - lo);
            return table[String(lo)] + t * (table[String(hi)] - table[String(lo)]);
        }
    }
    return table[String(keys[keys.length - 1])];
}
export function interpolateNumber(table, target, opts = {}) {
    const keys = Object.keys(table)
        .map(Number)
        .filter((k) => !Number.isNaN(k))
        .sort((a, b) => a - b);
    if (keys.length === 0)
        return { value: 1.0, extrapolated: false };
    if (target <= keys[0])
        return { value: table[String(keys[0])], extrapolated: false };
    const last = keys[keys.length - 1];
    if (target > last) {
        if (opts.extrapolateUpper && keys.length >= 2) {
            const prev = keys[keys.length - 2];
            const v0 = table[String(prev)];
            const v1 = table[String(last)];
            const slope = (v1 - v0) / (last - prev);
            const raw = v1 + Math.max(0, slope) * (target - last);
            const val = opts.minValue !== undefined ? Math.max(opts.minValue, raw) : Math.max(0, raw);
            return { value: val, extrapolated: true };
        }
        return { value: table[String(last)], extrapolated: false };
    }
    for (let i = 0; i < keys.length - 1; i++) {
        const lo = keys[i];
        const hi = keys[i + 1];
        if (target >= lo && target <= hi) {
            const t = hi === lo ? 0 : (target - lo) / (hi - lo);
            return {
                value: table[String(lo)] + t * (table[String(hi)] - table[String(lo)]),
                extrapolated: false,
            };
        }
    }
    return { value: table[String(last)], extrapolated: false };
}
export function interpolateVector(table, target, opts = {}) {
    const keys = Object.keys(table)
        .map(Number)
        .filter((k) => !Number.isNaN(k))
        .sort((a, b) => a - b);
    if (keys.length === 0)
        return { value: [], extrapolated: false };
    if (target <= keys[0])
        return { value: [...table[String(keys[0])]], extrapolated: false };
    const last = keys[keys.length - 1];
    if (target > last) {
        const v1 = table[String(last)];
        if (opts.extrapolateUpper && keys.length >= 2) {
            const prev = keys[keys.length - 2];
            const v0 = table[String(prev)];
            const span = last - prev;
            const extrap = v1.map((val, idx) => {
                const slope = span > 0 ? (val - (v0[idx] ?? val)) / span : 0;
                const next = val + Math.max(0, slope) * (target - last);
                return opts.minValue !== undefined ? Math.max(opts.minValue, next) : Math.max(0, next);
            });
            return { value: extrap, extrapolated: true };
        }
        return { value: [...v1], extrapolated: false };
    }
    for (let i = 0; i < keys.length - 1; i++) {
        const lo = keys[i];
        const hi = keys[i + 1];
        if (target >= lo && target <= hi) {
            const v0 = table[String(lo)];
            const v1 = table[String(hi)];
            const t = hi === lo ? 0 : (target - lo) / (hi - lo);
            return {
                value: v0.map((a, idx) => a + t * ((v1[idx] ?? a) - a)),
                extrapolated: false,
            };
        }
    }
    return { value: [...table[String(last)]], extrapolated: false };
}
export function interpolateVectorPairs(pairs, target, opts = {}) {
    if (pairs.length === 0)
        return { value: [], extrapolated: false };
    if (target <= pairs[0][0])
        return { value: [...pairs[0][1]], extrapolated: false };
    const last = pairs[pairs.length - 1];
    if (target > last[0]) {
        if (opts.extrapolateUpper && pairs.length >= 2) {
            const prev = pairs[pairs.length - 2];
            const span = last[0] - prev[0];
            const extrap = last[1].map((val, idx) => {
                const slope = span > 0 ? (val - (prev[1][idx] ?? val)) / span : 0;
                const next = val + Math.max(0, slope) * (target - last[0]);
                return opts.minValue !== undefined ? Math.max(opts.minValue, next) : Math.max(0, next);
            });
            return { value: extrap, extrapolated: true };
        }
        return { value: [...last[1]], extrapolated: false };
    }
    for (let i = 0; i < pairs.length - 1; i++) {
        const [k0, v0] = pairs[i];
        const [k1, v1] = pairs[i + 1];
        if (target >= k0 && target <= k1) {
            const t = k1 === k0 ? 0 : (target - k0) / (k1 - k0);
            return {
                value: v0.map((a, idx) => a + t * ((v1[idx] ?? a) - a)),
                extrapolated: false,
            };
        }
    }
    return { value: [...last[1]], extrapolated: false };
}
export function interpolateCurve(curve, target, opts = {}) {
    if (curve.length === 0)
        return { value: 1.0, extrapolated: false };
    if (target <= curve[0][0])
        return { value: curve[0][1], extrapolated: false };
    const last = curve[curve.length - 1];
    if (target > last[0]) {
        if (opts.extrapolateUpper && curve.length >= 2) {
            const prev = curve[curve.length - 2];
            const slope = (last[1] - prev[1]) / (last[0] - prev[0]);
            const raw = last[1] + Math.max(0, slope) * (target - last[0]);
            const val = opts.minValue !== undefined ? Math.max(opts.minValue, raw) : Math.max(0, raw);
            return { value: val, extrapolated: true };
        }
        return { value: last[1], extrapolated: false };
    }
    for (let i = 0; i < curve.length - 1; i++) {
        const [x0, y0] = curve[i];
        const [x1, y1] = curve[i + 1];
        if (target >= x0 && target <= x1) {
            const t = x1 === x0 ? 0 : (target - x0) / (x1 - x0);
            return { value: y0 + t * (y1 - y0), extrapolated: false };
        }
    }
    return { value: last[1], extrapolated: false };
}
export function parseDeductibleRatio(ded, coverageA) {
    const s = ded.trim();
    if (s.endsWith("%")) {
        const pct = parseFloat(s.slice(0, -1)) / 100;
        const dollars = Math.max(500, Math.round(pct * coverageA));
        return { dollars, ratio: coverageA > 0 ? dollars / coverageA : pct, isFixed: false };
    }
    const dollars = Number(s.replace(/[^0-9.]/g, "")) || 1000;
    return { dollars, ratio: coverageA > 0 ? dollars / coverageA : 0.01, isFixed: true };
}
export function lookupExactOrNearest(table, key) {
    if (Object.hasOwn(table, key))
        return table[key];
    const numeric = Number(key);
    if (!Number.isNaN(numeric)) {
        return lookupNumericBracket(table, numeric);
    }
    return 1.0;
}
export function lookupRoofAgeKey(roofAge) {
    if (roofAge === "30+")
        return "30+";
    const n = Math.max(0, Math.floor(roofAge));
    return n >= 30 ? "30+" : String(n);
}
export function lookupHomeAgeKey(yearBuilt, ratingYear, table) {
    const age = Math.max(0, ratingYear - yearBuilt);
    const s = String(age);
    if (Object.hasOwn(table, s))
        return s;
    const maxNumeric = Object.keys(table)
        .map((k) => Number(k))
        .filter((k) => !Number.isNaN(k))
        .sort((a, b) => b - a)[0];
    if (maxNumeric !== undefined && age > maxNumeric) {
        const plusKey = String(maxNumeric + 1) + "+";
        if (Object.hasOwn(table, plusKey))
            return plusKey;
        if (Object.hasOwn(table, "101+"))
            return "101+";
        return String(maxNumeric);
    }
    return "0";
}
export function computeItvKey(coverageA, rebuildCost) {
    const rc = rebuildCost && rebuildCost > 0 ? rebuildCost : coverageA;
    const pct = Math.round((coverageA / rc) * 100);
    if (pct <= 79)
        return "79";
    if (pct >= 120)
        return "120";
    return String(pct);
}
