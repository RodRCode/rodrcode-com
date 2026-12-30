let globalCountyData = null;
export function setCountyDataset(data) {
    globalCountyData = data;
}
export function getCountyDataset() {
    return globalCountyData;
}
export function resolveCountyFromZip(zip, data = globalCountyData) {
    if (!zip || !data)
        return null;
    const clean = zip.trim().slice(0, 5);
    return Object.hasOwn(data.zipToCounty, clean) ? data.zipToCounty[clean] : null;
}
export function resolveLocationForCarrier(input, carrierId, hasZipTable, data = globalCountyData) {
    const defaultCounty = data?.baselineCounty ?? "Denton";
    const cleanZip = input.zip ? input.zip.trim().slice(0, 5) : "";
    const zipCounty = cleanZip && data && Object.hasOwn(data.zipToCounty, cleanZip) ? data.zipToCounty[cleanZip] : undefined;
    const requestedCounty = input.county && data && Object.hasOwn(data.counties, input.county) ? input.county : undefined;
    const county = requestedCounty ?? zipCounty ?? defaultCounty;
    const entry = data && Object.hasOwn(data.counties, county) ? data.counties[county] : undefined;
    const resolvedZip = cleanZip && /^\d{5}$/.test(cleanZip) ? cleanZip : (entry?.z ?? "76177");
    if (hasZipTable) {
        return {
            county,
            zip: resolvedZip,
            basis: "zip-table",
            factor: 1.0,
            note: "ZIP-level territory table (" + county + " County, ZIP " + resolvedZip + ")",
        };
    }
    if (entry) {
        const carrierFactor = entry.c && Object.hasOwn(entry.c, carrierId) ? entry.c[carrierId] : undefined;
        if (carrierFactor !== undefined && carrierFactor > 0) {
            return {
                county,
                zip: resolvedZip,
                basis: "county-sample",
                factor: carrierFactor,
                note: "County sample relativity (" + county + " County vs. Denton baseline: " + carrierFactor.toFixed(2) + "x)",
            };
        }
        return {
            county,
            zip: resolvedZip,
            basis: "regional-estimate",
            factor: entry.m,
            note: "County median relativity (" + county + " County vs. Denton baseline: " + entry.m.toFixed(2) + "x)",
        };
    }
    return {
        county,
        zip: resolvedZip,
        basis: "regional-estimate",
        factor: 1.0,
        note: "Default North Texas baseline (" + county + " County)",
    };
}
