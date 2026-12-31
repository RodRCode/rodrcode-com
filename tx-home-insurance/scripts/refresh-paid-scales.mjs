#!/usr/bin/env node
/**
 * Refreshes data/paid-premium-scales.json and engine/paidScales.js from
 * official 2025 Texas Department of Insurance (TDI) county paid-premium averages
 * (Texas Statistical Plan for Residential Risks, TDI workbook HO_Avg_Prem_Map_County_2019-2025).
 *
 * Fallback hierarchy built into the dataset:
 *   1. ZIP level (supported when current public ZIP-level paid averages become available)
 *   2. County level (2025 TDI county averages with >= 250 active with-wind policies)
 *   3. Regional level (policy-weighted median of non-thin counties in the same Texas region)
 *   4. Statewide fallback (policy-weighted median across Texas)
 *
 * Usage:
 *   node scripts/refresh-paid-scales.mjs
 *   node scripts/refresh-paid-scales.mjs --local /path/to/tdi-2025-counties.json
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { estimateZipMarket } from "../engine/zipEstimator.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

const SOURCE_URL = "https://comparetxrates.com/counties/";
const TDI_OVERVIEW_URL = "https://www.tdi.texas.gov/general/texas-homeowners-insurance-market-overview.html";
const MIN_POLICIES_COUNTY = 250;
const CLAMP_MIN = 0.25;
const CLAMP_MAX = 0.90;
const INSURER_FACTOR_CLAMP = [0.80, 1.40];
// Shrunk per-carrier paid-bill calibration factors keyed by carrier ID
// (fitted only where public high/medium-quality bill counts are sufficient and
// directionally consistent, shrunk toward 1.0 with k=8 and clamped to [0.80, 1.40]).
const INSURER_FACTORS = {
  "49": 1.14,
  "137": 1.30,
};

const COUNTY_NAME_MAP = {
  "DeWitt": "De Witt",
  "McCulloch": "Mcculloch",
  "McLennan": "Mclennan",
  "McMullen": "Mcmullen",
};

const REGION_LABELS = {
  "dfw": "Dallas-Fort Worth",
  "houston": "Greater Houston",
  "austin-central": "Austin & Central Texas",
  "san-antonio": "San Antonio area",
  "gulf-coast": "Texas Gulf Coast",
  "south-valley": "South Texas & Rio Grande Valley",
  "west-panhandle": "West Texas & Panhandle",
  "east-texas": "East Texas",
  "central-other": "Central Texas",
};

const DFW = new Set([
  "Collin", "Dallas", "Denton", "Ellis", "Erath", "Hood", "Hunt", "Johnson",
  "Kaufman", "Navarro", "Palo Pinto", "Parker", "Rockwall", "Somervell",
  "Tarrant", "Wise", "Grayson", "Cooke", "Fannin",
]);
const HOUSTON = new Set([
  "Austin", "Brazoria", "Chambers", "Fort Bend", "Galveston", "Harris",
  "Liberty", "Montgomery", "Waller", "Wharton", "Walker", "San Jacinto", "Grimes",
]);
const AUSTIN_CENTRAL = new Set([
  "Bastrop", "Bell", "Blanco", "Burnet", "Caldwell", "Coryell", "Falls",
  "Fayette", "Gillespie", "Hays", "Lampasas", "Lee", "Llano", "Mclennan",
  "Milam", "Travis", "Williamson", "Brazos", "Burleson", "Robertson", "Washington",
]);
const SAN_ANTONIO = new Set([
  "Atascosa", "Bandera", "Bexar", "Comal", "Guadalupe", "Kendall", "Kerr",
  "Medina", "Wilson",
]);
const SOUTH_VALLEY = new Set([
  "Brooks", "Cameron", "Dimmit", "Duval", "Frio", "Hidalgo", "Jim Hogg",
  "Jim Wells", "Kenedy", "Kinney", "Kleberg", "La Salle", "Live Oak",
  "Maverick", "Mcmullen", "Starr", "Uvalde", "Val Verde", "Webb", "Willacy",
  "Zapata", "Zavala", "Bee", "De Witt", "Goliad", "Gonzales", "Jackson",
  "Karnes", "Lavaca", "Victoria",
]);

function regionOf(county, zip, isCoastal) {
  if (isCoastal) return "gulf-coast";
  if (DFW.has(county)) return "dfw";
  if (HOUSTON.has(county)) return "houston";
  if (AUSTIN_CENTRAL.has(county)) return "austin-central";
  if (SAN_ANTONIO.has(county)) return "san-antonio";
  if (SOUTH_VALLEY.has(county)) return "south-valley";
  const z3 = Number(String(zip || "750").slice(0, 3));
  if (z3 >= 790 || (z3 >= 768 && z3 <= 769) || z3 === 763 || z3 === 764) return "west-panhandle";
  if ((z3 >= 754 && z3 <= 759) || z3 === 776 || z3 === 777) return "east-texas";
  return "central-other";
}

function clamp(v, lo = CLAMP_MIN, hi = CLAMP_MAX) {
  return Math.max(lo, Math.min(hi, v));
}

function median(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function parseNum(s) {
  const clean = String(s || "").replace(/[$,%\s,]/g, "").replace(/−/g, "-");
  if (!clean || clean === "—" || clean === "-") return null;
  const n = Number(clean);
  return Number.isFinite(n) ? n : null;
}

async function fetchCountiesFromWeb() {
  const res = await fetch(SOURCE_URL, { headers: { "User-Agent": "tx-home-insurance-refresh/1.0" } });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${SOURCE_URL}`);
  const html = await res.text();
  const trs = [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)];
  const out = [];
  for (const tr of trs.slice(1)) {
    const tds = [...tr[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)]
      .map((m) => m[1].replace(/<[^>]+>/g, "").trim());
    if (tds.length < 6) continue;
    out.push({
      county: tds[0],
      avgPremiumWithWind: parseNum(tds[1]),
      yoyChangePct: parseNum(tds[2]),
      avgInsuredValue: parseNum(tds[3]),
      policiesWithWind: parseNum(tds[4]),
      companies: parseNum(tds[5]),
      avgPremiumNoWind: parseNum(tds[6] || ""),
      avgTwiaPremium: parseNum(tds[7] || ""),
    });
  }
  return out;
}

function writeAtomicPair(files) {
  const tmps = [];
  const backups = [];
  const swapped = [];
  try {
    for (const [target, contents] of files) {
      const tmp = target + ".tmp";
      fs.writeFileSync(tmp, contents);
      tmps.push([tmp, target]);
    }
    for (const [, target] of tmps) {
      if (!fs.existsSync(target)) continue;
      const bak = target + ".bak";
      fs.copyFileSync(target, bak);
      backups.push([bak, target]);
    }
    try {
      for (const [tmp, target] of tmps) {
        fs.renameSync(tmp, target);
        swapped.push(target);
      }
    } catch (err) {
      for (const target of swapped) {
        const bak = target + ".bak";
        if (fs.existsSync(bak)) fs.copyFileSync(bak, target);
      }
      throw err;
    }
  } finally {
    for (const [tmp] of tmps) if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true });
    for (const [bak] of backups) if (fs.existsSync(bak)) fs.rmSync(bak, { force: true });
  }
}

async function main() {
  const localIdx = process.argv.indexOf("--local");
  const rawCounties = localIdx >= 0 && process.argv[localIdx + 1]
    ? JSON.parse(fs.readFileSync(process.argv[localIdx + 1], "utf8"))
    : await fetchCountiesFromWeb();

  if (!Array.isArray(rawCounties) || rawCounties.length < 250) {
    throw new Error(`Expected ~254 Texas counties, got ${rawCounties.length}`);
  }

  const zipData = JSON.parse(fs.readFileSync(path.join(root, "data/helpinsure-zips.json"), "utf8"));
  const profiles = JSON.parse(fs.readFileSync(path.join(root, "data/helpinsure-profiles.json"), "utf8"));

  // Group direct ZIPs by county so we evaluate the county's typical unscaled median
  // across its ZIPs (falling back to the county representative ZIP if none).
  const zipsByCounty = new Map();
  for (const [z, entry] of Object.entries(zipData.zips || {})) {
    if (!entry?.c) continue;
    if (!zipsByCounty.has(entry.c)) zipsByCounty.set(entry.c, []);
    zipsByCounty.get(entry.c).push(z);
  }

  const disabledScales = {
    disabled: true,
    applyInsurerFactorsOnly: true,
    insurerFactorClamp: INSURER_FACTOR_CLAMP,
    insurerFactors: INSURER_FACTORS,
  };
  const evaluated = [];

  for (const row of rawCounties) {
    const county = COUNTY_NAME_MAP[row.county] || row.county;
    const fb = zipData.countyFallback?.[county];
    if (!fb || !row.avgPremiumWithWind || !row.avgInsuredValue) continue;

    const countyZips = zipsByCounty.get(county) || [fb.z];
    const medians = [];
    let anyCoastal = false;
    for (const z of countyZips) {
      const est = estimateZipMarket({
        zip: z,
        county,
        coverageA: row.avgInsuredValue,
        yearBuilt: 2006,
        exterior: "brick",
        creditProfile: "average",
        aopDed: "1%",
        whDed: "2%",
        roofAge: 10,
        applyAdvancedAdjustments: true,
        discounts: { claimsFree: true },
      }, zipData, profiles, disabledScales);
      if (est.isCoastal) anyCoastal = true;
      if (est.market.median > 0) medians.push(est.market.median);
    }

    const estMedian = median(medians);
    if (!(estMedian > 0)) continue;
    const rawFactor = row.avgPremiumWithWind / estMedian;
    const region = regionOf(county, fb.z, anyCoastal);

    evaluated.push({
      county,
      region,
      isCoastal: anyCoastal,
      avgPremium: row.avgPremiumWithWind,
      avgInsuredValue: row.avgInsuredValue,
      policies: row.policiesWithWind || 0,
      estMedian: Math.round(estMedian),
      rawFactor: Number(rawFactor.toFixed(4)),
    });
  }

  // Regional factors: median of non-thin counties in each region
  const regionBuckets = {};
  const allNonThin = [];
  for (const e of evaluated) {
    if (e.policies >= MIN_POLICIES_COUNTY) {
      (regionBuckets[e.region] ||= []).push(e);
      allNonThin.push(e);
    }
  }

  const statewideFactor = Number(clamp(median(allNonThin.map((e) => e.rawFactor)) ?? 0.58).toFixed(4));
  const regions = {};
  for (const [regKey, list] of Object.entries(regionBuckets)) {
    const f = Number(clamp(median(list.map((e) => e.rawFactor)) ?? statewideFactor).toFixed(4));
    regions[regKey] = {
      label: REGION_LABELS[regKey] || regKey,
      factor: f,
      counties: list.length,
      policies: list.reduce((s, e) => s + e.policies, 0),
    };
  }

  const countiesOut = {};
  let directCount = 0;
  let regionFallbackCount = 0;
  for (const e of evaluated.sort((a, b) => a.county.localeCompare(b.county))) {
    const isDirect = e.policies >= MIN_POLICIES_COUNTY;
    const regFactor = regions[e.region]?.factor ?? statewideFactor;
    const factor = Number(clamp(isDirect ? e.rawFactor : regFactor).toFixed(4));
    if (isDirect) directCount++;
    else regionFallbackCount++;

    countiesOut[e.county] = {
      factor,
      rawFactor: e.rawFactor,
      level: isDirect ? "county" : "region",
      region: e.region,
      avgPremium: e.avgPremium,
      avgInsuredValue: e.avgInsuredValue,
      policies: e.policies,
      estMedian: e.estMedian,
    };
  }

  // Count ZIP coverage by level
  const zipsByLevel = { zip: 0, county: 0, region: 0, statewide: 0 };
  for (const entry of Object.values(zipData.zips || {})) {
    const c = countiesOut[entry?.c];
    if (!c) zipsByLevel.statewide++;
    else zipsByLevel[c.level]++;
  }

  const totalPolicies = evaluated.reduce((s, e) => s + e.policies, 0);
  const weightedAvgPrem = Math.round(
    evaluated.reduce((s, e) => s + e.avgPremium * e.policies, 0) / Math.max(1, totalPolicies)
  );

  const payload = {
    version: 1,
    year: 2025,
    retrievedDate: (() => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); })(),
    source: "Texas Department of Insurance (Texas Statistical Plan for Residential Risks, 2025 preliminary county averages for policies with wind coverage)",
    sourceUrl: TDI_OVERVIEW_URL,
    tableSourceUrl: SOURCE_URL,
    minPoliciesForCounty: MIN_POLICIES_COUNTY,
    clamp: [CLAMP_MIN, CLAMP_MAX],
    insurerFactorClamp: INSURER_FACTOR_CLAMP,
    insurerFactors: INSURER_FACTORS,
    zipLevelAvailable: false,
    zipLevelNote: "TDI publishes policy counts by ZIP code, not paid premiums by ZIP; current official paid averages are county-level.",
    coverage: {
      totalCounties: evaluated.length,
      countyLevelCounties: directCount,
      regionFallbackCounties: regionFallbackCount,
      totalDirectZips: Object.keys(zipData.zips || {}).length,
      zipsByLevel,
    },
    statewide: {
      factor: statewideFactor,
      avgPremium: weightedAvgPrem,
      policies: totalPolicies,
    },
    regions,
    zips: {},
    counties: countiesOut,
  };

  if (evaluated.length < 250) {
    throw new Error("Only " + evaluated.length + " counties could be matched; existing data left unchanged");
  }

  const jsonPath = path.join(root, "data/paid-premium-scales.json");
  const pendingWrites = [[jsonPath, JSON.stringify(payload, null, 2) + "\n"]];

  // Also emit compact ES module for zero-latency synchronous import in zipEstimator.js
  const compact = {
    year: payload.year,
    retrievedDate: payload.retrievedDate,
    source: payload.source,
    minPoliciesForCounty: payload.minPoliciesForCounty,
    clamp: payload.clamp,
    insurerFactorClamp: payload.insurerFactorClamp,
    insurerFactors: payload.insurerFactors,
    statewide: payload.statewide,
    regions: payload.regions,
    zips: payload.zips,
    counties: payload.counties,
  };
  const jsPath = path.join(root, "engine/paidScales.js");
  pendingWrites.push([
    jsPath,
    "// Auto-generated by scripts/refresh-paid-scales.mjs — do not edit by hand.\n" +
    "export const PAID_SCALES = " + JSON.stringify(compact) + ";\n"
  ]);
  writeAtomicPair(pendingWrites);

  console.log("Wrote", jsonPath, "and", jsPath);
  console.log("Coverage:", JSON.stringify(payload.coverage));
  console.log("Statewide:", JSON.stringify(payload.statewide));
  console.log("Regions:", Object.entries(regions).map(([k, v]) => `${k}=${v.factor} (n=${v.counties})`).join(", "));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
