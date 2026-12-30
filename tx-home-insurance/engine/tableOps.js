export function roundCents(value) {
    return Math.round((value + Number.EPSILON) * 100) / 100;
}
export function interpolateDeductible(dedTable, peril, covA, ded) {
    const perilMap = dedTable[peril];
    if (!perilMap) {
        throw new Error(`Unknown peril in deductible table: ${peril}`);
    }
    if (ded === "1.5%" && !perilMap["1.5%"]) {
        return 0.5 * (interpolateDeductible(dedTable, peril, covA, "1%") +
            interpolateDeductible(dedTable, peril, covA, "2%"));
    }
    const pts = perilMap[ded];
    if (!pts || pts.length === 0) {
        throw new Error(`Unknown deductible "${ded}" for peril "${peril}"`);
    }
    if (covA <= pts[0][0])
        return pts[0][1];
    for (let i = 0; i < pts.length - 1; i++) {
        const [x0, y0] = pts[i];
        const [x1, y1] = pts[i + 1];
        if (x0 <= covA && covA <= x1) {
            return y0 + ((y1 - y0) * (covA - x0)) / (x1 - x0);
        }
    }
    return pts[pts.length - 1][1];
}
export function getItvFactor(itvTable, covA, rebuildCost) {
    const safeRebuild = rebuildCost > 0 ? rebuildCost : covA;
    const pct = Math.round((100 * covA) / safeRebuild);
    const clamped = Math.max(80, Math.min(100, pct));
    const factor = itvTable[String(clamped)];
    if (factor === undefined) {
        throw new Error(`Missing ITV factor for ${clamped}%`);
    }
    return { itvPct: pct, factor };
}
export function getHomeAgeKey(yearBuilt, ratingYear = 2026) {
    const age = Math.max(0, Math.round(ratingYear - yearBuilt));
    return age >= 100 ? "100+" : String(age);
}
export function getRoofAgeKey(roofAge) {
    if (roofAge === "30+")
        return "30+";
    const age = Math.max(0, Math.round(roofAge));
    return age >= 30 ? "30+" : String(age);
}
