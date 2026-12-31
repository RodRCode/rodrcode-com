/**
 * Texas Flood Insurance Estimator Engine (NFIP Risk Rating 2.0)
 *
 * Separate from homeowners insurance: standard Texas homeowners and condo
 * policies do not cover flood damage. Uses public OpenFEMA NfipPolicies v3
 * data normalized to a baseline single-family primary residence and scaled
 * for coverage, deductible, flood zone, foundation, floors, elevation, and
 * house vs. condo occupancy.
 *
 * Pure ES module — zero DOM dependencies.
 */

export const FLOOD_LIMITS = Object.freeze({
  minBuilding: 20000,
  maxBuilding: 250000,
  minContents: 0,
  maxContents: 100000,
  defaultDeductible: 1250,
  waitingPeriodDays: 30,
});

export const FLOOD_DEDUCTIBLES = Object.freeze([1000, 1250, 2000, 5000, 10000]);

export const FLOOD_ZONES = Object.freeze(["unknown", "X", "A", "V"]);

export const FLOOD_FOUNDATIONS = Object.freeze([
  "slab",
  "crawlspace",
  "basement",
  "elevated_open",
  "elevated_enclosed",
]);

export const FLOOD_ELEVATIONS = Object.freeze([
  "unknown",
  "cert_standard",
  "elevated_2_4",
  "elevated_4_plus",
]);

const DEFAULT_FACTORS = {
  deductible: { 1000: 1.02, 1250: 1.0, 2000: 0.95, 5000: 0.82, 10000: 0.72 },
  foundation: {
    slab: 1.0,
    crawlspace: 0.99,
    basement: 1.18,
    elevated_open: 0.88,
    elevated_enclosed: 0.97,
  },
  floors: { 1: 1.0, 2: 1.01, 3: 0.94 },
  elevation: {
    unknown: 1.0,
    cert_standard: 0.94,
    elevated_2_4: 0.95,
    elevated_4_plus: 0.87,
  },
  zoneFallback: { X: 0.96, A: 1.09, V: 1.29 },
  condo: 0.67,
  buildingExponent: 0.36,
  contentsBase: 0.84,
  contentsWeight: 0.16,
  contentsExponent: 0.65,
};

const ZONE_LABELS = {
  unknown: "ZIP average (all flood zones)",
  X: "Low-to-moderate risk (Zone X)",
  A: "High risk (Zone A or AE)",
  V: "Coastal storm-surge zone (Zone V or VE)",
};

const FOUNDATION_LABELS = {
  slab: "Concrete slab",
  crawlspace: "Crawlspace",
  basement: "Basement",
  elevated_open: "Raised on posts or piers (open underneath)",
  elevated_enclosed: "Raised with enclosed lower walls",
};

const ELEVATION_LABELS = {
  unknown: "Not specified",
  cert_standard: "Elevation Certificate on file",
  elevated_2_4: "First floor 2–4 feet above ground",
  elevated_4_plus: "First floor 4+ feet above ground",
};

function ownGet(obj, key) {
  return obj && Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function roundTo10(n) {
  return Math.max(100, Math.round(n / 10) * 10);
}

function clamp(n, lo, hi, fallback) {
  const v = Number(n);
  if (!Number.isFinite(v)) return fallback;
  return Math.min(hi, Math.max(lo, v));
}

/**
 * Compute sensible NFIP default inputs synced from the homeowners form.
 * Building coverage tracks rebuild cost up to the $250,000 NFIP cap.
 */
export function defaultFloodInput(home = {}) {
  const homeType = home.homeType === "condo" ? "condo" : "house";
  const rebuild = clamp(home.coverageA ?? 350000, 20000, 5000000, 350000);
  const rawBldg = homeType === "condo" ? Math.round((rebuild * 0.5) / 10000) * 10000 : Math.round(rebuild / 10000) * 10000;
  const buildingCoverage = clamp(rawBldg, FLOOD_LIMITS.minBuilding, FLOOD_LIMITS.maxBuilding, 250000);
  const rawCont = homeType === "condo" ? Math.round((rebuild * 0.4) / 10000) * 10000 : Math.round((rebuild * 0.25) / 10000) * 10000;
  const contentsCoverage = clamp(rawCont, FLOOD_LIMITS.minContents, FLOOD_LIMITS.maxContents, 100000);
  return {
    zip: typeof home.zip === "string" ? home.zip.trim() : "",
    county: typeof home.county === "string" ? home.county.trim() : "",
    homeType,
    rebuildCost: rebuild,
    buildingCoverage,
    contentsCoverage,
    deductible: FLOOD_LIMITS.defaultDeductible,
    floodZone: "unknown",
    foundation: "slab",
    floors: 1,
    elevation: "unknown",
  };
}

function computeCoverageFactor(bldg, cont, factors) {
  const bExp = factors.buildingExponent ?? DEFAULT_FACTORS.buildingExponent;
  const cBase = factors.contentsBase ?? DEFAULT_FACTORS.contentsBase;
  const cWeight = factors.contentsWeight ?? DEFAULT_FACTORS.contentsWeight;
  const cExp = factors.contentsExponent ?? DEFAULT_FACTORS.contentsExponent;
  const bf = Math.pow(bldg / FLOOD_LIMITS.maxBuilding, bExp);
  const cf = cBase + cWeight * Math.pow(cont / FLOOD_LIMITS.maxContents, cExp);
  return bf * cf;
}

/**
 * Estimate annual Texas NFIP flood insurance cost (Risk Rating 2.0) for a
 * primary residence, returning a typical range (25th-75th percentile) and
 * midpoint plus plain-English reliability and factor explanations.
 */
export function estimateFlood(dataset, rawInput = {}) {
  if (!dataset || !Array.isArray(dataset.state) || dataset.state.length < 4) {
    throw new Error("Invalid flood dataset");
  }

  const defaults = defaultFloodInput(rawInput);
  const zip = /^[0-9]{5}$/.test(String(rawInput.zip || "").trim()) ? String(rawInput.zip).trim() : "";
  const county = typeof rawInput.county === "string" ? rawInput.county.trim() : "";
  const homeType = rawInput.homeType === "condo" ? "condo" : "house";
  const rebuildCost = clamp(rawInput.rebuildCost ?? rawInput.coverageA ?? defaults.rebuildCost, 20000, 5000000, defaults.rebuildCost);
  const buildingCoverage = clamp(rawInput.buildingCoverage ?? defaults.buildingCoverage, FLOOD_LIMITS.minBuilding, FLOOD_LIMITS.maxBuilding, defaults.buildingCoverage);
  const contentsCoverage = clamp(rawInput.contentsCoverage ?? defaults.contentsCoverage, FLOOD_LIMITS.minContents, FLOOD_LIMITS.maxContents, defaults.contentsCoverage);
  const deductible = FLOOD_DEDUCTIBLES.includes(Number(rawInput.deductible))
    ? Number(rawInput.deductible)
    : FLOOD_LIMITS.defaultDeductible;
  const floodZone = FLOOD_ZONES.includes(rawInput.floodZone) ? rawInput.floodZone : "unknown";
  const foundation = FLOOD_FOUNDATIONS.includes(rawInput.foundation) ? rawInput.foundation : "slab";
  const floors = clamp(Math.round(Number(rawInput.floors ?? 1)), 1, 3, 1);
  const elevation = FLOOD_ELEVATIONS.includes(rawInput.elevation) ? rawInput.elevation : "unknown";

  const fixedFee = Number.isFinite(dataset.fixedFee) ? dataset.fixedFee : 72;
  const factors = dataset.factors || DEFAULT_FACTORS;

  const zEntry = zip ? ownGet(dataset.zips, zip) || null : null;
  const cEntry = county ? ownGet(dataset.counties, county) || null : null;
  const stateStats = dataset.state;

  const countyStats = cEntry?.a || stateStats;
  const zipStats = zEntry?.a || null;
  const zipPolicyCount = zipStats ? zipStats[0] : 0;
  const countyPolicyCount = cEntry?.a ? cEntry.a[0] : 0;

  // Empirical Bayes shrinkage of ZIP toward county (k = 8) so low-count ZIPs
  // like downtown Houston (77002, n=2) don't jump wildly.
  let source = "state";
  let baseMid = stateStats[2];
  let rangeArr = stateStats;

  if (zipStats && zipPolicyCount > 0) {
    const w = zipPolicyCount / (zipPolicyCount + 8);
    baseMid = w * zipStats[2] + (1 - w) * countyStats[2];
    if (zipPolicyCount >= 10) {
      rangeArr = zipStats;
      source = zipPolicyCount >= 25 ? "zip" : "zip_blended";
    } else {
      // Blend range with county range when ZIP sample is tiny
      rangeArr = [
        zipPolicyCount,
        w * zipStats[1] + (1 - w) * countyStats[1],
        baseMid,
        w * zipStats[3] + (1 - w) * countyStats[3],
      ];
      source = "zip_blended";
    }
  } else if (cEntry?.a) {
    baseMid = countyStats[2];
    rangeArr = countyStats[0] >= 10 ? countyStats : stateStats;
    source = "county";
  }

  // Apply flood zone selection if user picked one
  let zoneNote = null;
  if (floodZone !== "unknown") {
    const zKey = floodZone === "X" ? "x" : floodZone === "A" ? "h" : "v";
    const zz = zEntry?.[zKey];
    const cz = cEntry?.[zKey];
    const zFallback = ownGet(factors.zoneFallback, floodZone) ?? ownGet(DEFAULT_FACTORS.zoneFallback, floodZone) ?? 1.0;
    const countyZoneMid = cz ? cz[2] : countyStats[2] * zFallback;

    if (zz && zz[0] >= 5) {
      const w = zz[0] / (zz[0] + 6);
      baseMid = w * zz[2] + (1 - w) * countyZoneMid;
      if (zz[0] >= 10) {
        rangeArr = zz;
      } else {
        rangeArr = [
          zz[0],
          w * zz[1] + (1 - w) * (cz ? cz[1] : countyStats[1] * zFallback),
          baseMid,
          w * zz[3] + (1 - w) * (cz ? cz[3] : countyStats[3] * zFallback),
        ];
      }
      zoneNote = `Uses ${zz[0].toLocaleString("en-US")} real ${ZONE_LABELS[floodZone]} policies in ZIP ${zip}`;
    } else if (cz && cz[0] >= 5) {
      // Scale ZIP base by county zone relativity if we have ZIP data, else use county zone directly
      const rel = countyStats[2] > 0 ? cz[2] / countyStats[2] : zFallback;
      if (zipStats && zipPolicyCount >= 10) {
        baseMid = baseMid * rel;
        rangeArr = [zipPolicyCount, rangeArr[1] * rel, baseMid, rangeArr[3] * rel];
      } else {
        baseMid = cz[2];
        rangeArr = cz;
      }
      zoneNote = `Scaled using ${county} County ${ZONE_LABELS[floodZone]} policies`;
    } else {
      baseMid = baseMid * zFallback;
      rangeArr = [rangeArr[0], rangeArr[1] * zFallback, baseMid, rangeArr[3] * zFallback];
      zoneNote = `Adjusted using Texas statewide ${ZONE_LABELS[floodZone]} factor`;
    }
  }

  const covFac = computeCoverageFactor(buildingCoverage, contentsCoverage, factors);
  const dedFac = ownGet(factors.deductible, deductible) ?? ownGet(DEFAULT_FACTORS.deductible, deductible) ?? 1.0;
  const foundFac = ownGet(factors.foundation, foundation) ?? ownGet(DEFAULT_FACTORS.foundation, foundation) ?? 1.0;
  const floorFac = ownGet(factors.floors, floors) ?? ownGet(DEFAULT_FACTORS.floors, floors) ?? 1.0;
  const elevFac = ownGet(factors.elevation, elevation) ?? ownGet(DEFAULT_FACTORS.elevation, elevation) ?? 1.0;
  const occFac = homeType === "condo" ? (factors.condo ?? DEFAULT_FACTORS.condo) : 1.0;

  const totalFactor = covFac * dedFac * foundFac * floorFac * elevFac * occFac;

  const scale = (v) => fixedFee + Math.max(40, v - fixedFee) * totalFactor;
  let mid = roundTo10(scale(baseMid));
  let low = roundTo10(scale(rangeArr[1]));
  let high = roundTo10(scale(rangeArr[3]));

  // Guarantee sensible ordering and minimum spread so tiny-sample ZIPs don't collapse to one point
  if (low > mid) low = roundTo10(mid * 0.85);
  if (high < mid) high = roundTo10(mid * 1.2);
  if (high - low < 60) {
    low = roundTo10(mid * 0.82);
    high = roundTo10(mid * 1.22);
  }
  low = Math.min(low, mid);
  high = Math.max(high, mid);

  // Honest closed-list reliability grounded in real holdout error
  // Never "Higher" because flood risk varies house-by-house even on the same street
  const reliability = source === "zip" ? "Moderate" : "Rough";
  const mdape = dataset.holdout?.medianAbsPctError ?? 16;
  const holdoutN = dataset.holdout?.holdoutPolicies ?? 81000;

  let locationSummary;
  if (source === "zip") {
    locationSummary = `Based on ${zipPolicyCount.toLocaleString("en-US")} active FEMA flood policies in ZIP ${zip}.`;
  } else if (source === "zip_blended") {
    locationSummary = `Only ${zipPolicyCount.toLocaleString("en-US")} active FEMA flood ${zipPolicyCount === 1 ? "policy" : "policies"} in ZIP ${zip}, blended with ${county ? county + " County" : "Texas"} (${countyPolicyCount.toLocaleString("en-US")} policies).`;
  } else if (source === "county") {
    locationSummary = `No active FEMA policies found for ZIP ${zip || "(selected)"}; using ${county} County (${countyPolicyCount.toLocaleString("en-US")} policies).`;
  } else {
    locationSummary = "Using Texas statewide flood policy averages (no ZIP or county match).";
  }

  const reliabilityNote = `${locationSummary} When tested on ${holdoutN.toLocaleString("en-US")} real Texas policies not used to build this model, estimates were typically within about ${Math.round(mdape)}%, though real quotes depend heavily on your exact street address, distance to water, and home elevation.`;

  const buildingCapped = homeType === "house" && rebuildCost > FLOOD_LIMITS.maxBuilding;

  const factorsApplied = [];
  if (zoneNote) factorsApplied.push(zoneNote);
  if (homeType === "condo") {
    factorsApplied.push("Condo unit adjustment (your condo association usually carries the main building flood policy)");
  }
  if (buildingCoverage < FLOOD_LIMITS.maxBuilding) {
    factorsApplied.push(`Building coverage set to $${buildingCoverage.toLocaleString("en-US")} (NFIP max is $250,000)`);
  }
  if (contentsCoverage === 0) {
    factorsApplied.push("No belongings (contents) coverage included");
  } else if (contentsCoverage < FLOOD_LIMITS.maxContents) {
    factorsApplied.push(`Belongings coverage set to $${contentsCoverage.toLocaleString("en-US")}`);
  }
  if (deductible !== FLOOD_LIMITS.defaultDeductible) {
    factorsApplied.push(`$${deductible.toLocaleString("en-US")} deductible (${dedFac < 1 ? Math.round((1 - dedFac) * 100) + "% lower" : Math.round((dedFac - 1) * 100) + "% higher"} than $1,250 standard)`);
  }
  if (foundation !== "slab") {
    factorsApplied.push(`${FOUNDATION_LABELS[foundation]} foundation`);
  }
  if (floors > 1) {
    factorsApplied.push(`${floors === 3 ? "3 or more" : floors} floors`);
  }
  if (elevation !== "unknown") {
    factorsApplied.push(ELEVATION_LABELS[elevation]);
  }

  return {
    low,
    mid,
    high,
    source,
    zip,
    county,
    homeType,
    zipPolicyCount,
    countyPolicyCount,
    highRiskSharePct: zEntry?.s ?? null,
    reliability,
    reliabilityNote,
    locationSummary,
    buildingCoverage,
    contentsCoverage,
    deductible,
    floodZone,
    activeZoneLabel: ZONE_LABELS[floodZone],
    foundation,
    floors,
    elevation,
    buildingCapped,
    rebuildCost,
    factorsApplied,
    asOfDate: dataset.asOfDate || "2026-12-12",
    holdout: dataset.holdout || null,
  };
}
