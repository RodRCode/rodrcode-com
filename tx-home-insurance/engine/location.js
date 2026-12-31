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

export function getDefaultZipForCounty(county, data = globalCountyData) {
    if (!county || !data || !Object.hasOwn(data.counties, county))
        return "75068";
    return data.counties[county].z ?? "75068";
}

export function getCountyTwiaStatus(county, data = globalCountyData) {
    if (!county || !data || !Object.hasOwn(data.counties, county))
        return false;
    return data.counties[county].twia ?? false;
}

export function isCarrierWindExcludedInCounty(county, carrierId, data = globalCountyData) {
    if (!county || !data || !Object.hasOwn(data.counties, county))
        return false;
    const we = data.counties[county].we;
    return Array.isArray(we) && we.includes(carrierId);
}

export function resolveLocationForCarrier(input, carrierId, hasZipTable, data = globalCountyData) {
    const defaultCounty = data?.baselineCounty ?? "Denton";
    const cleanZip = input.zip ? input.zip.trim().slice(0, 5) : "";
    const zipCounty = cleanZip && data && Object.hasOwn(data.zipToCounty, cleanZip) ? data.zipToCounty[cleanZip] : undefined;
    const requestedCounty = input.county && data && Object.hasOwn(data.counties, input.county) ? input.county : undefined;
    const county = requestedCounty ?? zipCounty ?? defaultCounty;
    const entry = data && Object.hasOwn(data.counties, county) ? data.counties[county] : undefined;
    const resolvedZip = cleanZip && /^\d{5}$/.test(cleanZip) ? cleanZip : (entry?.z ?? "75068");
    const twia = entry?.twia ?? false;
    const windExcluded = Array.isArray(entry?.we) && entry.we.includes(carrierId);

    if (hasZipTable) {
        const zipCalFactor = entry?.zc && Object.hasOwn(entry.zc, carrierId) ? entry.zc[carrierId] : 1.0;
        return {
            county,
            zip: resolvedZip,
            basis: "zip-table",
            factor: zipCalFactor > 0 ? zipCalFactor : 1.0,
            benchZip: entry?.bz ?? null,
            twia,
            windExcluded,
            note: county + " County (ZIP " + resolvedZip + ")",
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
                twia,
                windExcluded,
                note: county + " County",
            };
        }
        return {
            county,
            zip: resolvedZip,
            basis: "regional-estimate",
            factor: entry.m,
            twia,
            windExcluded,
            note: county + " County (area estimate)",
        };
    }
    return {
        county,
        zip: resolvedZip,
        basis: "regional-estimate",
        factor: 1.0,
        twia: false,
        windExcluded: false,
        note: county + " County",
    };
}
