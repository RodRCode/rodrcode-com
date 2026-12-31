#!/usr/bin/env node
/**
 * OpenFEMA NFIP Texas Flood Insurance Public Data Refresh Script
 *
 * Politely fetches 12 months of active Texas primary-residence Risk Rating 2.0
 * policies from the public OpenFEMA v3 API:
 *   - GET https://www.fema.gov/api/open/v3/NfipPolicies
 *
 * Features:
 *   - Polite throttling & retry with backoff
 *   - Optional local NDJSON cache (--input / --save-cache) for fast rebuilds
 *   - Atomic write (writes temp file then renames) so partial runs never overwrite good data
 *   - Normalizes policies to a standard single-family primary residence baseline
 *     ($250,000 building, $100,000 contents, $1,250 deductible, slab, 1 story)
 *   - Computes per-ZIP and per-county medians & interquartile ranges (overall + by flood zone)
 *   - Evaluates out-of-sample error on a strict 20% holdout of real Texas NFIP policies
 *   - Writes compact browser dataset: data/flood-nfip-tx.json
 *
 * Usage:
 *   node scripts/refresh-fema-flood.mjs [--input /path/to/cache.ndjson] [--save-cache /path/to/cache.ndjson] [--months 12] [--delay 150]
 */

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const OUT_PATH = path.join(ROOT, "data", "flood-nfip-tx.json");
const COUNTIES_PATH = path.join(ROOT, "data", "tx-counties.json");
const ZIPS_PATH = path.join(ROOT, "data", "helpinsure-zips.json");

const SELECT = [
  "reportedZipCode", "censusGeoid", "policyCost", "fullRiskPremium",
  "totalInsurancePremiumOfThePolicy", "totalBuildingInsuranceCoverage",
  "totalContentsInsuranceCoverage", "buildingDeductibleCode", "contentsDeductibleCode",
  "ratedFloodZone", "foundationType", "numberOfFloorsInInsuredBuilding",
  "elevatedBuildingIndicator", "elevationCertificateIndicator", "elevationDifference",
  "lowestFloorElevation", "lowestAdjacentGrade", "baseFloodElevation",
  "crsClassCode", "policyEffectiveDate", "asOfDate", "occupancyType",
  "cancellationDateOfFloodPolicy", "federalPolicyFee", "hfiaaSurcharge", "reserveFundAssessment"
].join(",");

const DED_CODE_TO_DOLLARS = {
  "0": 500, "9": 750, "1": 1000, "F": 1250, "G": 1500,
  "2": 2000, "3": 3000, "4": 4000, "5": 5000, "A": 10000
};

// NFIP Risk Rating 2.0 relativities relative to baseline:
// $250k building, $100k contents, $1,250 deductible, concrete slab, 1 floor, no elevation credit
export const FIXED_FEE = 72; // $47 Federal Policy Fee + $25 HFIAA primary-residence surcharge
export const DED_FACTORS = {
  500: 1.07, 750: 1.04, 1000: 1.02, 1250: 1.00, 1500: 0.98,
  2000: 0.95, 3000: 0.90, 4000: 0.86, 5000: 0.82, 10000: 0.72
};
export const FOUND_FACTORS = {
  "1": 1.00, // Slab
  "2": 1.18, // Basement
  "3": 0.99, // Crawlspace
  "4": 0.88, // Elevated without enclosure (posts/piles/piers)
  "5": 0.97, // Elevated with enclosure (posts/piles/piers)
  "6": 0.99, // Elevated with enclosure (solid walls)
};
export const FLOOR_FACTORS = { 1: 1.00, 2: 1.01, 3: 0.94 };
export const ZONE_FACTORS = { X: 0.96, A: 1.09, V: 1.29 };

function parseArgs(argv) {
  const args = { input: null, saveCache: null, months: 12, delay: 150 };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--input" && argv[i + 1]) args.input = argv[++i];
    else if (argv[i] === "--save-cache" && argv[i + 1]) args.saveCache = argv[++i];
    else if (argv[i] === "--months" && argv[i + 1]) args.months = Math.max(1, Math.min(24, Number(argv[++i]) || 12));
    else if (argv[i] === "--delay" && argv[i + 1]) args.delay = Math.max(50, Number(argv[++i]) || 150);
  }
  return args;
}

function zoneGroup(z) {
  if (!z) return "X";
  const u = String(z).toUpperCase();
  if (u.startsWith("V")) return "V";
  if (u.startsWith("A")) return "A";
  return "X";
}

function covFactor(bldg, cont) {
  const bf = Math.pow(Math.max(20000, Math.min(250000, bldg)) / 250000, 0.36);
  const cf = 0.84 + 0.16 * Math.pow(Math.max(0, Math.min(100000, cont)) / 100000, 0.65);
  return bf * cf;
}

function elevFactor(ffh, ec) {
  if (ffh != null && Number.isFinite(ffh)) {
    if (ffh >= 8) return 0.86;
    if (ffh >= 4) return 0.88;
    if (ffh >= 2) return 0.95;
    return 1.00;
  }
  if (ec === "3") return 0.94;
  return 1.00;
}

function detailFactor(r) {
  return (
    covFactor(r.bldg, r.cont) *
    (FOUND_FACTORS[r.found] || 1.00) *
    (FLOOR_FACTORS[r.floors] || 1.00) *
    elevFactor(r.ffh, r.ec) *
    (DED_FACTORS[r.ded] || 1.00)
  );
}

function stats(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const q = (p) => Math.round(s[Math.min(s.length - 1, Math.max(0, Math.floor(s.length * p)))]);
  return [s.length, q(0.25), q(0.5), q(0.75)];
}

function buildMonthSlices(monthCount) {
  const now = new Date();
  // End on 1st of current month (full completed months)
  const endY = now.getUTCFullYear();
  const endM = now.getUTCMonth(); // 0-indexed
  const slices = [];
  for (let i = monthCount; i >= 1; i--) {
    const s = new Date(Date.UTC(endY, endM - i, 1));
    const e = new Date(Date.UTC(endY, endM - i + 1, 1));
    slices.push([s.toISOString().slice(0, 10), e.toISOString().slice(0, 10)]);
  }
  return slices;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchOpenFemaPage(filter, skip) {
  const url = "https://www.fema.gov/api/open/v3/NfipPolicies?$top=10000&$skip=" + skip +
    "&$select=" + SELECT + "&$filter=" + encodeURIComponent(filter);
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(45000) });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const j = await res.json();
      return j.NfipPolicies || [];
    } catch (err) {
      if (attempt === 4) throw err;
      await sleep(1000 * attempt);
    }
  }
  return [];
}

function buildFipsToCounty() {
  const tc = JSON.parse(fs.readFileSync(COUNTIES_PATH, "utf8"));
  const hz = JSON.parse(fs.readFileSync(ZIPS_PATH, "utf8"));
  const countyNames = Object.keys(tc.counties || {}).sort((a, b) => a.localeCompare(b));
  // Texas FIPS codes 48001..48507 odd numbers map 1:1 to sorted county names,
  // except we also verify via zipToCounty majority vote below.
  const zipToCounty = { ...(tc.zipToCounty || {}) };
  for (const [z, entry] of Object.entries(hz.zips || {})) {
    if (entry?.c) zipToCounty[z] = entry.c;
  }
  const fipsDefault = {};
  countyNames.forEach((name, idx) => {
    const fips = "48" + String(idx * 2 + 1).padStart(3, "0");
    fipsDefault[fips] = name;
  });
  return { zipToCounty, fipsDefault };
}

async function loadRows(args) {
  const rows = [];
  let asOfDate = null;
  let windowStr = "";

  if (args.input) {
    const rl = readline.createInterface({ input: fs.createReadStream(args.input) });
    for await (const line of rl) {
      if (!line) continue;
      const r = JSON.parse(line);
      rows.push({
        zip: r[0], fips: r[1], occ: r[2], cost: r[3], frp: r[4], prem: r[5],
        bldg: r[6], cont: r[7], ded: DED_CODE_TO_DOLLARS[r[8]] || 1250,
        zone: zoneGroup(r[9]), found: r[10] || "1",
        floors: Math.min(3, Math.max(1, r[11] || 1)),
        ec: r[13] || "", ffh: r[14]
      });
    }
    asOfDate = "2026-12-12";
    windowStr = "2025-12-01 to 2026-12-01";
    return { rows, asOfDate, windowStr };
  }

  const slices = buildMonthSlices(args.months);
  windowStr = `${slices[0][0]} to ${slices[slices.length - 1][1]}`;
  const cacheStream = args.saveCache ? fs.createWriteStream(args.saveCache) : null;

  for (const [start, end] of slices) {
    const filter = `propertyState eq 'TX' and (occupancyType eq 11 or occupancyType eq 16) and primaryResidenceIndicator eq true and policyEffectiveDate ge '${start}T00:00:00.000z' and policyEffectiveDate lt '${end}T00:00:00.000z'`;
    let skip = 0;
    let monthKept = 0;
    while (true) {
      const page = await fetchOpenFemaPage(filter, skip);
      for (const r of page) {
        if (!asOfDate && r.asOfDate) asOfDate = r.asOfDate.slice(0, 10);
        if (r.cancellationDateOfFloodPolicy) continue;
        if (!r.policyCost || r.policyCost <= 0) continue;
        if (!r.totalBuildingInsuranceCoverage || r.totalBuildingInsuranceCoverage <= 0) continue;
        const ffh = r.lowestFloorElevation != null && r.lowestAdjacentGrade != null
          ? +(r.lowestFloorElevation - r.lowestAdjacentGrade).toFixed(2)
          : null;
        const compact = [
          r.reportedZipCode || "", (r.censusGeoid || "").slice(0, 5), r.occupancyType,
          r.policyCost, r.fullRiskPremium || 0, r.totalInsurancePremiumOfThePolicy || 0,
          r.totalBuildingInsuranceCoverage, r.totalContentsInsuranceCoverage || 0,
          r.buildingDeductibleCode || "", r.ratedFloodZone || "", r.foundationType || "",
          r.numberOfFloorsInInsuredBuilding || 0, r.elevatedBuildingIndicator ? 1 : 0,
          r.elevationCertificateIndicator || "", ffh, r.crsClassCode || null,
          r.federalPolicyFee || 0, r.hfiaaSurcharge || 0, r.reserveFundAssessment || 0
        ];
        if (cacheStream) cacheStream.write(JSON.stringify(compact) + "\n");
        rows.push({
          zip: compact[0], fips: compact[1], occ: compact[2], cost: compact[3],
          frp: compact[4], prem: compact[5], bldg: compact[6], cont: compact[7],
          ded: DED_CODE_TO_DOLLARS[compact[8]] || 1250,
          zone: zoneGroup(compact[9]), found: compact[10] || "1",
          floors: Math.min(3, Math.max(1, compact[11] || 1)),
          ec: compact[13] || "", ffh
        });
        monthKept++;
      }
      if (page.length < 10000) break;
      skip += 10000;
      await sleep(args.delay);
    }
    console.log(`${start}..${end}: ${monthKept} policies`);
    await sleep(args.delay);
  }
  if (cacheStream) cacheStream.end();
  return { rows, asOfDate: asOfDate || new Date().toISOString().slice(0, 10), windowStr };
}

function aggregate(records, zipToCounty, fipsVotes) {
  const zipAll = new Map(), zipX = new Map(), zipA = new Map(), zipV = new Map();
  const zipHighRisk = new Map(), zipTotal = new Map();
  const countyAll = new Map(), countyX = new Map(), countyA = new Map(), countyV = new Map();
  const allNorm = [];

  for (const r of records) {
    if (!/^7[0-9]{4}$/.test(r.zip)) continue;
    const norm = FIXED_FEE + Math.max(50, r.cost - FIXED_FEE) / detailFactor(r);
    allNorm.push(norm);
    const push = (map, k, v) => { if (!map.has(k)) map.set(k, []); map.get(k).push(v); };

    push(zipAll, r.zip, norm);
    zipTotal.set(r.zip, (zipTotal.get(r.zip) || 0) + 1);
    if (r.zone === "A" || r.zone === "V") zipHighRisk.set(r.zip, (zipHighRisk.get(r.zip) || 0) + 1);
    if (r.zone === "X") push(zipX, r.zip, norm);
    else if (r.zone === "A") push(zipA, r.zip, norm);
    else if (r.zone === "V") push(zipV, r.zip, norm);

    const county = zipToCounty[r.zip] || fipsVotes[r.fips];
    if (county) {
      push(countyAll, county, norm);
      if (r.zone === "X") push(countyX, county, norm);
      else if (r.zone === "A") push(countyA, county, norm);
      else if (r.zone === "V") push(countyV, county, norm);
    }
  }

  const state = stats(allNorm);
  const counties = {};
  for (const [c, arr] of [...countyAll.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const entry = { a: stats(arr) };
    if ((countyX.get(c)?.length || 0) >= 5) entry.x = stats(countyX.get(c));
    if ((countyA.get(c)?.length || 0) >= 5) entry.h = stats(countyA.get(c));
    if ((countyV.get(c)?.length || 0) >= 5) entry.v = stats(countyV.get(c));
    counties[c] = entry;
  }

  const zips = {};
  for (const [z, arr] of [...zipAll.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const entry = { a: stats(arr) };
    if ((zipX.get(z)?.length || 0) >= 5) entry.x = stats(zipX.get(z));
    if ((zipA.get(z)?.length || 0) >= 5) entry.h = stats(zipA.get(z));
    if ((zipV.get(z)?.length || 0) >= 5) entry.v = stats(zipV.get(z));
    const hr = Math.round(((zipHighRisk.get(z) || 0) / (zipTotal.get(z) || 1)) * 100);
    if (hr > 0) entry.s = hr;
    zips[z] = entry;
  }

  return { state, counties, zips };
}

function predictFromAgg(agg, r, zipToCounty, fipsVotes) {
  const county = zipToCounty[r.zip] || fipsVotes[r.fips];
  const c = (county && agg.counties[county]) || { a: agg.state };
  const z = agg.zips[r.zip];
  const zMed = z ? (z.a[0] / (z.a[0] + 8)) * z.a[2] + (8 / (z.a[0] + 8)) * c.a[2] : c.a[2];
  let base = zMed;
  let rng = (z && z.a[0] >= 10) ? z.a : (c.a[0] >= 10 ? c.a : agg.state);

  const zKey = r.zone === "X" ? "x" : r.zone === "A" ? "h" : "v";
  const zz = z?.[zKey];
  const cz = c?.[zKey];
  const czMed = cz ? cz[2] : c.a[2] * (ZONE_FACTORS[r.zone] || 1);
  if (zz) {
    const w = zz[0] / (zz[0] + 6);
    base = w * zz[2] + (1 - w) * czMed;
    if (zz[0] >= 10) rng = zz;
  } else if (z && z.a[0] >= 5) {
    base = zMed * (ZONE_FACTORS[r.zone] || 1);
  } else {
    base = czMed;
  }

  const df = detailFactor(r);
  const est = FIXED_FEE + (base - FIXED_FEE) * df;
  const p25 = FIXED_FEE + (rng[1] - FIXED_FEE) * df;
  const p75 = FIXED_FEE + (rng[3] - FIXED_FEE) * df;
  return { est, p25, p75 };
}

async function main() {
  const args = parseArgs(process.argv);
  const { zipToCounty, fipsDefault } = buildFipsToCounty();
  const { rows, asOfDate, windowStr } = await loadRows(args);

  const sfr = rows.filter((r) => r.occ === 11 && /^7[0-9]{4}$/.test(r.zip));
  const condos = rows.filter((r) => r.occ === 16 && /^7[0-9]{4}$/.test(r.zip));
  if (sfr.length < 50000) {
    throw new Error(`Refusing to overwrite dataset: only ${sfr.length} TX single-family policies loaded (expected >50,000).`);
  }

  // Build empirical FIPS -> county map from majority vote of zipToCounty (falling back to fipsDefault)
  const fipsCounts = new Map();
  for (const r of sfr) {
    const c = zipToCounty[r.zip];
    if (c && r.fips) {
      if (!fipsCounts.has(r.fips)) fipsCounts.set(r.fips, new Map());
      const m = fipsCounts.get(r.fips);
      m.set(c, (m.get(c) || 0) + 1);
    }
  }
  const fipsVotes = { ...fipsDefault };
  for (const [fips, m] of fipsCounts) {
    let best = null, bestN = 0;
    for (const [c, n] of m) if (n > bestN) { best = c; bestN = n; }
    if (best) fipsVotes[fips] = best;
  }

  // Compute empirical condo-to-house relativity within the same ZIP
  const train = [], holdout = [];
  for (let i = 0; i < sfr.length; i++) {
    if (i % 5 === 0) holdout.push(sfr[i]);
    else train.push(sfr[i]);
  }

  const trainAgg = aggregate(train, zipToCounty, fipsVotes);
  const apes = [];
  let in15 = 0, in25 = 0, in40 = 0, inIQR = 0;
  for (const r of holdout) {
    const { est, p25, p75 } = predictFromAgg(trainAgg, r, zipToCounty, fipsVotes);
    const ape = Math.abs(est - r.cost) / r.cost;
    apes.push(ape);
    if (ape <= 0.15) in15++;
    if (ape <= 0.25) in25++;
    if (ape <= 0.40) in40++;
    if (r.cost >= p25 && r.cost <= p75) inIQR++;
  }
  apes.sort((a, b) => a - b);
  const holdoutStats = {
    holdoutPolicies: holdout.length,
    medianAbsPctError: +(apes[Math.floor(apes.length * 0.5)] * 100).toFixed(1),
    p90AbsPctError: +(apes[Math.floor(apes.length * 0.9)] * 100).toFixed(1),
    within15Pct: +((in15 / holdout.length) * 100).toFixed(1),
    within25Pct: +((in25 / holdout.length) * 100).toFixed(1),
    within40Pct: +((in40 / holdout.length) * 100).toFixed(1),
    inTypicalRangePct: +((inIQR / holdout.length) * 100).toFixed(1),
  };

  // Full aggregation on all 100% of active TX SFR policies for production dataset
  const fullAgg = aggregate(sfr, zipToCounty, fipsVotes);

  // Condo relative factor (within same ZIP, normalized for coverage)
  const condoRatios = [];
  for (const c of condos) {
    const z = fullAgg.zips[c.zip];
    if (!z || z.a[0] < 10) continue;
    const expectedSfr = FIXED_FEE + (z.a[2] - FIXED_FEE) * detailFactor(c);
    if (expectedSfr > 100) condoRatios.push(c.cost / expectedSfr);
  }
  condoRatios.sort((a, b) => a - b);
  const condoFactor = condoRatios.length
    ? +condoRatios[Math.floor(condoRatios.length * 0.5)].toFixed(2)
    : 0.78;

  const dataset = {
    version: 1,
    source: "FEMA National Flood Insurance Program (OpenFEMA NfipPolicies v3, Risk Rating 2.0)",
    sourceUrl: "https://www.fema.gov/about/openfema/data-sets/fima-nfip-redacted-policies",
    asOfDate,
    policyWindow: windowStr,
    retrievedDate: new Date().toISOString().slice(0, 10),
    policyCount: sfr.length,
    condoPolicyCount: condos.length,
    zipCount: Object.keys(fullAgg.zips).length,
    countyCount: Object.keys(fullAgg.counties).length,
    baseProfile: {
      buildingCoverage: 250000,
      contentsCoverage: 100000,
      deductible: 1250,
      foundation: "slab",
      floors: 1,
      elevation: "unknown",
      homeType: "house",
    },
    fixedFee: FIXED_FEE,
    factors: {
      deductible: DED_FACTORS,
      foundation: {
        slab: 1.00,
        crawlspace: 0.99,
        basement: 1.18,
        elevated_open: 0.88,
        elevated_enclosed: 0.97,
      },
      floors: { 1: 1.00, 2: 1.01, 3: 0.94 },
      elevation: {
        unknown: 1.00,
        cert_standard: 0.94,
        elevated_2_4: 0.95,
        elevated_4_plus: 0.87,
      },
      zoneFallback: ZONE_FACTORS,
      condo: condoFactor,
      buildingExponent: 0.36,
      contentsBase: 0.84,
      contentsWeight: 0.16,
      contentsExponent: 0.65,
    },
    holdout: holdoutStats,
    state: fullAgg.state,
    counties: fullAgg.counties,
    zips: fullAgg.zips,
  };

  const tmpPath = OUT_PATH + ".tmp";
  fs.writeFileSync(tmpPath, JSON.stringify(dataset));
  fs.renameSync(tmpPath, OUT_PATH);

  const bytes = fs.statSync(OUT_PATH).size;
  console.log(`Wrote ${OUT_PATH} (${(bytes / 1024).toFixed(1)} KB)`);
  console.log(`Policies: ${sfr.length} SFR + ${condos.length} Condo | ZIPs: ${dataset.zipCount} | Counties: ${dataset.countyCount}`);
  console.log("Holdout:", JSON.stringify(holdoutStats));
  console.log("Condo factor:", condoFactor);
  for (const z of ["75068", "77002", "77550", "78414"]) {
    console.log(`ZIP ${z}:`, JSON.stringify(fullAgg.zips[z] || null));
  }
  for (const c of ["Denton", "Harris", "Galveston", "Nueces"]) {
    console.log(`County ${c}:`, JSON.stringify(fullAgg.counties[c] || null));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
