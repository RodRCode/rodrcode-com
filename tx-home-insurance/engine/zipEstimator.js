import { RATING_CURVES } from "./ratingCurves.js";
import { PAID_SCALES } from "./paidScales.js";
import { RATE_TRENDS } from "./rateTrends.js";
/**
 * v4 ZIP-Level Multi-Profile Texas Homeowners Insurance Estimator
 *
 * Uses public TDI/OPIC HelpInsure ZIP-level sample rates (2,063 Texas ZIPs,
 * all 254 counties) and per-insurer multi-profile relativities fitted from all
 * 252 HelpInsure profile combinations (exterior, home age, coverage, credit,
 * claims, and condo), with reliability labels grounded in strictly held-out
 * out-of-sample error measurements.
 */

export const RELIABILITY_LABELS = Object.freeze(["Higher", "Moderate", "Rough"]);

// Policy-weighted median Texas ZIP (Bexar County, inland, median ~$3,250/yr)
export const DEFAULT_FALLBACK_ZIP = "78245";

export function isTexasZip(zip, zipDataset = null) {
  const z = String(zip || "").trim();
  if (!/^\d{5}$/.test(z)) return false;
  if (zipDataset?.zips && Object.hasOwn(zipDataset.zips, z)) return true;
  if (zipDataset?.zipCountyHints && Object.hasOwn(zipDataset.zipCountyHints, z)) return true;
  return /^(75|76|77|78|79|733|885)/.test(z);
}

export function roundEstimate(amount) {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  if (amount >= 5000) return Math.round(amount / 100) * 100;
  return Math.round(amount / 50) * 50;
}

export function roundSignedEstimate(amount) {
  if (!Number.isFinite(amount) || amount === 0) return 0;
  const sign = amount < 0 ? -1 : 1;
  return sign * roundEstimate(Math.abs(amount));
}

export function formatEffectiveDate(isoDate) {
  if (!isoDate || typeof isoDate !== "string") return "June 1, 2025";
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return isoDate;
  const months = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];
  const monthName = months[Number(m[2]) - 1] || m[2];
  return `${monthName} ${Number(m[3])}, ${m[1]}`;
}

function interpolateCoverageFactor(amount, rcFactors, isCondo) {
  if (isCondo) {
    const pts = [
      [50000, rcFactors?.["5"] ?? 0.65],
      [100000, rcFactors?.["6"] ?? 1.0],
    ];
    if (amount <= pts[0][0]) {
      return Math.max(0.25, pts[0][1] * Math.pow(amount / pts[0][0], 0.65));
    }
    if (amount <= pts[1][0]) {
      const t = (amount - pts[0][0]) / (pts[1][0] - pts[0][0]);
      return pts[0][1] + t * (pts[1][1] - pts[0][1]);
    }
    // Smooth power-law extrapolation above $100k condo
    const slope = Math.max(0.45, Math.min(0.95, Math.log(pts[1][1] / pts[0][1]) / Math.log(2)));
    return pts[1][1] * Math.pow(amount / pts[1][0], slope);
  }

  const pts = [
    [75000, rcFactors?.["1"] ?? 0.35],
    [150000, rcFactors?.["2"] ?? 0.55],
    [200000, rcFactors?.["3"] ?? 0.68],
    [350000, rcFactors?.["4"] ?? 1.0],
  ];
  if (amount <= pts[0][0]) {
    return Math.max(0.2, pts[0][1] * Math.pow(amount / pts[0][0], 0.6));
  }
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[i + 1];
    if (amount <= x1) {
      const t = (amount - x0) / (x1 - x0);
      return y0 + t * (y1 - y0);
    }
  }
  // Above $350k: power-law extrapolation grounded in the $200k -> $350k elasticity
  const y200 = Math.max(0.3, pts[2][1]);
  const y350 = Math.max(y200 + 0.05, pts[3][1]);
  const elasticity = Math.max(0.55, Math.min(1.05, Math.log(y350 / y200) / Math.log(350000 / 200000)));
  return y350 * Math.pow(amount / 350000, elasticity);
}

function mapExteriorCode(exterior) {
  const e = String(exterior || "brick").toLowerCase();
  if (e === "wood" || e === "frame" || e === "1") return "1";
  if (e === "stucco" || e === "hardie" || e === "2") return "2";
  return "3"; // brick / stone default
}

function mapHomeAgeCode(yearBuilt, ratingYear = 2026) {
  const age = Math.max(0, ratingYear - Number(yearBuilt || 2006));
  if (age <= 9) return "1";
  if (age <= 34) return "2";
  return "3";
}

function mapCreditCode(creditProfile) {
  const c = String(creditProfile || "average").toLowerCase();
  if (c === "poor" || c === "below-average" || c === "1") return "1";
  if (c === "good" || c === "excellent" || c === "3") return "3";
  return "2"; // average default (Finding #9)
}


function interpolateCurvePoints(pts, x) {
  if (!pts || !pts.length) return 1;
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[i + 1];
    if (x <= x1) {
      const t = (x - x0) / (x1 - x0);
      return y0 + t * (y1 - y0);
    }
  }
  const a = pts[pts.length - 2];
  const b = pts[pts.length - 1];
  if (!a || !b || b[0] === a[0]) return pts[pts.length - 1][1];
  return b[1] + (b[1] - a[1]) * (x - b[0]) / (b[0] - a[0]);
}

function territoryForZip(zip, fallbackZip) {
  const table = RATING_CURVES.zips || {};
  if (zip && Object.hasOwn(table, zip)) return table[zip];
  if (fallbackZip && Object.hasOwn(table, fallbackZip)) return table[fallbackZip];
  return [1, 1, 1, 1, 1];
}

function perilTerritory(peril, terr) {
  // model-09 ZIP factors: fire, water, wind, other, hurricane
  if (peril === "Fire" || peril === "Wildfire") return terr[0] ?? 1;
  if (peril === "Water") return terr[1] ?? 1;
  if (peril === "Other Wind and Hail" || peril === "Severe Thunderstorm" || peril === "Winter Storm") return terr[2] ?? 1;
  if (peril === "Hurricane") return terr[4] ?? 1;
  return terr[3] ?? 1;
}

function ratingIndex(zip, fallbackZip, coverageA, aopDed, whDed) {
  const terr = territoryForZip(zip, fallbackZip);
  const whSet = new Set(RATING_CURVES.windHailPerils || []);
  let sum = Number(RATING_CURVES.expenseFee) || 0;
  for (const peril of Object.keys(RATING_CURVES.baseRates || {})) {
    const ded = whSet.has(peril) ? whDed : aopDed;
    const table = RATING_CURVES.curves?.[peril] || {};
    const curve = Object.hasOwn(table, ded) ? table[ded] : (table["1%"] || Object.values(table)[0]);
    const base = Number(RATING_CURVES.baseRates[peril]) || 0;
    sum += base * perilTerritory(peril, terr) * interpolateCurvePoints(curve, coverageA);
  }
  return sum;
}

function deductibleRelativity(zip, fallbackZip, coverageA, aopDed, whDed) {
  const base = ratingIndex(zip, fallbackZip, coverageA, "1%", "2%");
  const cur = ratingIndex(zip, fallbackZip, coverageA, aopDed || "1%", whDed || "2%");
  if (!(base > 0) || !(cur > 0) || !Number.isFinite(base) || !Number.isFinite(cur)) return 1;
  return Math.max(0.35, Math.min(2.5, cur / base));
}

function largeHomeCoverageFactor(zip, fallbackZip, coverageA, existingFactor) {
  if (!(coverageA > 350000)) return existingFactor;
  const at350 = ratingIndex(zip, fallbackZip, 350000, "1%", "2%");
  const atCov = ratingIndex(zip, fallbackZip, coverageA, "1%", "2%");
  if (!(at350 > 0) || !(atCov > 0)) return existingFactor;
  return atCov / at350;
}

function computeAdvancedAdjustment(input) {
  // Subtle, transparent adjustments when the user customizes Advanced options
  // away from the standard HelpInsure assumptions (1% AOP / 2% wind-hail, ~10yr roof, no extra discounts)
  let mult = 1.0;

  // Deductibles are applied separately, using the dwelling amount and detailed deductible curves.

  // Roof age & impact class
  const roofAgeNum = input.roofAge === "30+" ? 30 : Number(input.roofAge ?? 10);
  if (Number.isFinite(roofAgeNum)) {
    if (roofAgeNum <= 2) mult *= 0.91;
    else if (roofAgeNum <= 5) mult *= 0.95;
    else if (roofAgeNum <= 10) mult *= 1.0;
    else if (roofAgeNum <= 15) mult *= 1.05;
    else if (roofAgeNum <= 20) mult *= 1.11;
    else mult *= 1.16;
  }

  const impact = Number(input.impactClass ?? 0);
  if (impact === 4) mult *= 0.88;
  else if (impact === 3) mult *= 0.94;

  // Optional bundle / protective discounts
  const d = input.discounts || {};
  if (d.autoHomeBasic) mult *= 0.92;
  if (d.loyalty60Mo) mult *= 0.97;
  if (d.connectedHome) mult *= 0.97;

  return mult;
}

function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function quantile(arr, q) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return s[lo];
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

/**
 * Detect whether a coastal ZIP's "with_wind" sample rate is anomalously low
 * (likely excludes wind/hail in practice, e.g. <55% of coastal median AND <65%
 * of the carrier's own inland baseline).
 */
function isSuspiciousCoastalWindRate(rate, noWindRate, carrierInlandMedian, coastalMedian) {
  if (!rate || rate <= 0) return false;
  if (carrierInlandMedian > 0 && rate < carrierInlandMedian * 0.78) return true;
  if (coastalMedian > 0 && rate < coastalMedian * 0.42) return true;
  if (noWindRate > 0 && (rate - noWindRate) < 1200) return true;
  return false;
}

let cachedInlandMedians = null;
function getInlandMedians(zipDataset) {
  if (cachedInlandMedians && cachedInlandMedians._src === zipDataset) return cachedInlandMedians.map;
  const buckets = {};
  for (const entry of Object.values(zipDataset.zips || {})) {
    if (entry.nw && Object.keys(entry.nw).length > 0) continue; // inland only
    for (const [id, val] of Object.entries(entry.w || {})) {
      if (val > 0) {
        (buckets[id] ??= []).push(val);
      }
    }
  }
  const map = {};
  for (const [id, arr] of Object.entries(buckets)) {
    map[id] = median(arr);
  }
  cachedInlandMedians = { _src: zipDataset, map };
  return map;
}


function isSuspiciousCoastalCondoRate(rate, noWindRate) {
  // Condo prices are far lower than house prices, so compare only with the
  // condo no-wind sample: a with-wind price close to the no-wind price likely excludes wind.
  if (!rate || rate <= 0) return false;
  if (noWindRate > 0 && rate < noWindRate * 1.35) return true;
  return false;
}

function countyFullyCoastal(zipDataset, county) {
  let n = 0;
  let nw = 0;
  for (const entry of Object.values(zipDataset.zips || {})) {
    if (entry.c !== county) continue;
    n++;
    if (entry.nw && Object.keys(entry.nw).length > 0) nw++;
  }
  return n > 0 && nw === n;
}

let cachedStatewide = null;
function getStatewideFallback(zipDataset) {
  if (cachedStatewide && cachedStatewide._src === zipDataset) return cachedStatewide.fb;
  const buckets = {};
  for (const entry of Object.values(zipDataset.zips || {})) {
    if (entry.nw && Object.keys(entry.nw).length > 0) continue; // inland ZIPs only
    for (const [id, val] of Object.entries(entry.w || {})) {
      if (val > 0) (buckets[id] ??= []).push(val);
    }
  }
  const w = {};
  for (const [id, arr] of Object.entries(buckets)) w[id] = Math.round(median(arr));
  const fb = { w };
  // Condo and wood/frame baselines: statewide medians of the inland county baselines.
  for (const key of ["cw", "fw"]) {
    const b = {};
    for (const cfb of Object.values(zipDataset.countyFallback || {})) {
      if (cfb.nw && Object.keys(cfb.nw).length > 0) continue;
      for (const [id, val] of Object.entries(cfb[key] || {})) {
        if (val > 0) (b[id] ??= []).push(val);
      }
    }
    const out = {};
    for (const [id, arr] of Object.entries(b)) out[id] = Math.round(median(arr));
    if (Object.keys(out).length) fb[key] = out;
  }
  cachedStatewide = { _src: zipDataset, fb };
  return fb;
}



export function resolveRateTrendFactor(insurerId, county, rateTrendsDataset = RATE_TRENDS) {
  if (!rateTrendsDataset || rateTrendsDataset.disabled) {
    return { factor: 1.0, basis: "disabled" };
  }
  const rawClamp = rateTrendsDataset.clamp;
  const [lo, hi] = Array.isArray(rawClamp) && rawClamp.length === 2 && Number.isFinite(rawClamp[0]) && Number.isFinite(rawClamp[1]) && rawClamp[0] > 0 && rawClamp[0] <= rawClamp[1]
    ? rawClamp
    : [0.70, 1.50];
  const clampFactor = (v) => Number(Math.max(lo, Math.min(hi, v)).toFixed(4));
  const insurers = rateTrendsDataset.insurers || {};
  const key = String(insurerId ?? "");
  const entry = key && Object.hasOwn(insurers, key) ? insurers[key] : null;
  if (entry) {
    if (county && entry.counties && Object.hasOwn(entry.counties, county)) {
      const cf = Number(entry.counties[county]);
      if (Number.isFinite(cf) && cf > 0) {
        return { factor: clampFactor(cf), basis: "county" };
      }
    }
    const sf = Number(entry.factor);
    if (Number.isFinite(sf) && sf > 0) {
      return { factor: clampFactor(sf), basis: entry.basis || "statewide" };
    }
  }
  const fb = Number(rateTrendsDataset.marketFallbackFactor);
  if (Number.isFinite(fb) && fb > 0) {
    return { factor: clampFactor(fb), basis: "market-fallback" };
  }
  return { factor: 1.0, basis: "default" };
}

export function resolveInsurerPaidFactor(insurerId, paidScalesDataset = PAID_SCALES) {
  if (!paidScalesDataset || (paidScalesDataset.disabled && !paidScalesDataset.applyInsurerFactorsOnly)) {
    return 1.0;
  }
  const factors = paidScalesDataset.insurerFactors;
  if (!factors || typeof factors !== "object") return 1.0;
  const key = String(insurerId ?? "");
  if (!key || !Object.hasOwn(factors, key)) return 1.0;
  const raw = Number(factors[key]);
  if (!Number.isFinite(raw) || raw <= 0) return 1.0;
  const rawClamp = paidScalesDataset.insurerFactorClamp;
  const [lo, hi] = Array.isArray(rawClamp) && rawClamp.length === 2 && Number.isFinite(rawClamp[0]) && Number.isFinite(rawClamp[1]) && rawClamp[0] > 0 && rawClamp[0] <= rawClamp[1]
    ? rawClamp
    : [0.80, 1.40];
  return Number(Math.max(lo, Math.min(hi, raw)).toFixed(4));
}

export function resolvePaidScale(zip, county, paidScalesDataset = PAID_SCALES) {
  if (!paidScalesDataset || paidScalesDataset.disabled) {
    return {
      factor: 1.0,
      level: "unscaled",
      region: null,
      regionLabel: null,
      county: county || null,
      policies: null,
      avgPremium: null,
      avgInsuredValue: null,
      year: paidScalesDataset?.year ?? 2025,
      source: paidScalesDataset?.source ?? null,
    };
  }
  const rawClamp = paidScalesDataset.clamp;
  const [lo, hi] = Array.isArray(rawClamp) && rawClamp.length === 2 && Number.isFinite(rawClamp[0]) && Number.isFinite(rawClamp[1]) && rawClamp[0] <= rawClamp[1]
    ? rawClamp
    : [0.25, 0.90];
  const clampFactor = (v) => Math.max(lo, Math.min(hi, v));
  const minZip = Number(paidScalesDataset.minPoliciesForZip ?? paidScalesDataset.minPoliciesForCounty ?? 250);
  const minCounty = Number(paidScalesDataset.minPoliciesForCounty ?? 250);
  const regions = paidScalesDataset.regions || {};
  const zips = paidScalesDataset.zips || {};
  const counties = paidScalesDataset.counties || {};

  // 1. ZIP-level paid average (highest priority when real ZIP paid data is present)
  if (zip && Object.hasOwn(zips, zip)) {
    const zEntry = zips[zip];
    if (zEntry && Number.isFinite(zEntry.factor) && zEntry.factor > 0 && (zEntry.policies ?? 0) >= minZip) {
      return {
        factor: Number(clampFactor(zEntry.factor).toFixed(4)),
        level: "zip",
        region: zEntry.region || null,
        regionLabel: zEntry.region ? (regions[zEntry.region]?.label || zEntry.region) : null,
        county: county || zEntry.county || null,
        policies: zEntry.policies ?? null,
        avgPremium: zEntry.avgPremium ?? null,
        avgInsuredValue: zEntry.avgInsuredValue ?? null,
        year: paidScalesDataset.year ?? 2025,
        source: paidScalesDataset.source ?? null,
      };
    }
  }

  // 2. County-level paid average (when county has enough policies)
  if (county && Object.hasOwn(counties, county)) {
    const cEntry = counties[county];
    const regKey = cEntry?.region || null;
    const regEntry = regKey && Object.hasOwn(regions, regKey) ? regions[regKey] : null;
    if (cEntry && cEntry.level === "county" && (cEntry.policies ?? 0) >= minCounty && Number.isFinite(cEntry.factor) && cEntry.factor > 0) {
      return {
        factor: Number(clampFactor(cEntry.factor).toFixed(4)),
        level: "county",
        region: regKey,
        regionLabel: regEntry?.label || regKey,
        county,
        policies: cEntry.policies ?? null,
        avgPremium: cEntry.avgPremium ?? null,
        avgInsuredValue: cEntry.avgInsuredValue ?? null,
        year: paidScalesDataset.year ?? 2025,
        source: paidScalesDataset.source ?? null,
      };
    }
    // 3. Regional fallback (when county policy count is thin)
    if (regEntry && Number.isFinite(regEntry.factor) && regEntry.factor > 0) {
      return {
        factor: Number(clampFactor(regEntry.factor).toFixed(4)),
        level: "region",
        region: regKey,
        regionLabel: regEntry.label || regKey,
        county,
        policies: regEntry.policies ?? null,
        avgPremium: cEntry?.avgPremium ?? null,
        avgInsuredValue: cEntry?.avgInsuredValue ?? null,
        year: paidScalesDataset.year ?? 2025,
        source: paidScalesDataset.source ?? null,
      };
    }
  }

  // 4. Statewide fallback (unknown ZIP and county)
  const sw = paidScalesDataset.statewide || {};
  const swFactor = Number.isFinite(sw.factor) && sw.factor > 0 ? sw.factor : 0.5855;
  return {
    factor: Number(clampFactor(swFactor).toFixed(4)),
    level: "statewide",
    region: null,
    regionLabel: "Texas statewide",
    county: county || null,
    policies: sw.policies ?? null,
    avgPremium: sw.avgPremium ?? null,
    avgInsuredValue: null,
    year: paidScalesDataset.year ?? 2025,
    source: paidScalesDataset.source ?? null,
  };
}

// Current bill comparison — ONE consistent message tied to the middle range AND lower cards.
// Shared with the page, which re-runs it after detailed coverage choices change the prices.
export function describeBillComparison(currentBill, marketLow, marketMedian, marketHigh, openRows) {
let billComparison = null;
if (currentBill != null && marketLow > 0 && marketHigh > 0) {
  let status = "typical";
  let headline = "Your bill is in the middle of typical estimates here";
  const cheapestOpen = openRows.length ? openRows[0] : null;
  const cheapestStandard = openRows.find((r) => !r.isBasicCoverage && !r.isLowOutlier) || cheapestOpen;
  const lowerEstNote = cheapestOpen && currentBill - cheapestOpen.estimate >= 250
    ? (cheapestOpen.isBasicCoverage
      ? " Some lower-priced brands below estimate around ~$" + cheapestOpen.estimate.toLocaleString() + "/year (basic coverage — covers fewer situations than standard)."
      : cheapestOpen.isLowOutlier
        ? " The lowest-priced estimates below start around ~$" + cheapestOpen.estimate.toLocaleString() + "/year (check coverage details and eligibility on unusually low estimates)."
        : " Lower-priced brands below start around ~$" + cheapestOpen.estimate.toLocaleString() + "/year.")
    : "";
  let detail = "Most comparable estimates in this area run $" + marketLow.toLocaleString() + "–$" + marketHigh.toLocaleString() + "/year." + lowerEstNote;
  const savingsVsMedian = roundSignedEstimate(currentBill - marketMedian);

  if (currentBill > marketHigh) {
    status = "high";
    const diffLow = roundEstimate(currentBill - marketHigh);
    const diffHigh = roundEstimate(currentBill - marketLow);
    headline = "Your bill looks higher than the middle range here";
    detail = "Most comparable estimates run $" + marketLow.toLocaleString() + "–$" + marketHigh.toLocaleString() + "/year, so a mid-range brand could save roughly $" + diffLow.toLocaleString() + "–$" + diffHigh.toLocaleString() + "/year." + lowerEstNote;
  } else if (currentBill < marketLow) {
    status = "low";
    headline = "Your bill looks lower than the middle range here";
    const cheaperSuffix = cheapestOpen != null && currentBill - cheapestOpen.estimate >= 250
      ? ", though a few lower-priced brands below still estimate less."
      : ".";
    detail = "You are paying less than the middle range ($" + marketLow.toLocaleString() + "–$" + marketHigh.toLocaleString() + "/year) in this area" + cheaperSuffix;
  }
  billComparison = {
    currentBill,
    status,
    headline,
    detail,
    savingsVsMedian,
    cheapestStandardEstimate: cheapestStandard?.estimate ?? null,
  };
}
  return billComparison;
}

// Companies worth getting quotes from. Shared with the page, which re-runs it after
// detailed coverage choices change the prices and the sort order.
export function chooseTopPicks(openRows, restrictedRows, coverageA, marketHigh) {
// Smarter 3-4 companies worth getting quotes from: price + coverage + financial strength + membership
const MAJOR_BRANDS = new Set([
  "State Farm", "Progressive (ASI)", "The Hartford", "Amica", "AAA (Auto Club)",
  "Encompass (Allstate)", "National General (Allstate)", "Liberty Mutual",
  "Safeco (Liberty Mutual)", "Farmers", "Farmers (Mid-Century)", "Nationwide", "Travelers",
]);
const isStrongFin = (r) => r.amBest === "A+" || r.amBest === "A++";
const topPicks = [];
const pickedBrands = new Set();
const addPick = (row, reason) => {
  if (!row || pickedBrands.has(row.brand) || topPicks.length >= 4) return;
  pickedBrands.add(row.brand);
  topPicks.push({ ...row, pickReason: reason });
};

// 1. Lowest price (prefer standard coverage, non-outlier; fall back to cheapest open)
const lowestStd = openRows.find((r) => !r.isBasicCoverage && !r.isLowOutlier);
if (lowestStd) addPick(lowestStd, "Lowest price");
else if (openRows[0]) addPick(openRows[0], openRows[0].isBasicCoverage ? "Basic coverage" : "Lowest price");

// 2. Big name with strong financials (A+/A++, standard coverage)
const strongMajor = openRows.find((r) => !pickedBrands.has(r.brand) && !r.isBasicCoverage && !r.isLowOutlier && isStrongFin(r) && MAJOR_BRANDS.has(r.brand));
if (strongMajor) addPick(strongMajor, "Big name, strong financials");

// 3. Another well-known major standard brand (or strong financials)
const secondMajor = openRows.find((r) => !pickedBrands.has(r.brand) && !r.isBasicCoverage && !r.isLowOutlier && MAJOR_BRANDS.has(r.brand));
if (secondMajor) addPick(secondMajor, isStrongFin(secondMajor) ? "Big name, strong financials" : "Big name, solid financials");

// 4. Competitive membership-required brand (if priced at/below marketHigh), else next best open brand
const isHighValOnly = (r) => /\$1M|1,000,000|high-value/i.test(r.eligibilityNote || "");
const bestRestricted = restrictedRows.find((r) => !pickedBrands.has(r.brand) && !(isHighValOnly(r) && coverageA < 750000) && r.estimate <= (marketHigh || Infinity));
if (bestRestricted) addPick(bestRestricted, "Membership required");
for (const r of openRows) {
  if (topPicks.length >= 4) break;
  if (pickedBrands.has(r.brand)) continue;
  const reason = r.isBasicCoverage ? "Basic coverage" : (isStrongFin(r) ? "Strong financials" : "Competitive price");
  addPick(r, reason);
}
  return topPicks;
}

export function estimateZipMarket(input, zipDataset, profilesDataset, paidScalesDataset = PAID_SCALES, rateTrendsDataset = RATE_TRENDS) {
  const cleanZip = String(input.zip || DEFAULT_FALLBACK_ZIP).trim().slice(0, 5);
  const isOutOfStateZip = /^\d{5}$/.test(cleanZip) && !isTexasZip(cleanZip, zipDataset);
  const zipsObj = zipDataset.zips || {};
  const fbObj = zipDataset.countyFallback || {};
  const zipEntry = Object.hasOwn(zipsObj, cleanZip) ? zipsObj[cleanZip] : null;
  const hints = zipDataset.zipCountyHints || {};
  const hintCounty = !zipEntry && Object.hasOwn(hints, cleanZip) && Object.hasOwn(fbObj, hints[cleanZip]) ? hints[cleanZip] : null;
  const reqCounty = typeof input.county === "string" && Object.hasOwn(fbObj, input.county) ? input.county : null;
  // Unknown ZIP: prefer the ZIP's own county (Census hint) over a leftover county selection.
  let county = zipEntry?.c || hintCounty || reqCounty || null;
  const countyUnknown = !county;
  if (!county) county = "Texas";
  const fb = countyUnknown ? getStatewideFallback(zipDataset) : (Object.hasOwn(fbObj, county) ? fbObj[county] : (fbObj["Denton"] || {}));
  const locationBasis = zipEntry ? "zip" : (countyUnknown ? "statewide-fallback" : "county-fallback");

  const isCondo = String(input.homeType || "house").toLowerCase() === "condo";
  const extCode = mapExteriorCode(input.exterior);
  const ageCode = mapHomeAgeCode(input.yearBuilt, input.ratingYear ?? 2026);
  const creditCode = mapCreditCode(input.creditProfile);
  const claimCode = input.discounts?.claimsFree === false ? "2" : "1";
  const coverageA = Number(input.coverageA || (isCondo ? 100000 : 350000));
  const currentBill = Number(input.currentBill || 0) > 0 ? Number(input.currentBill) : null;
  const advMult = input.applyAdvancedAdjustments ? computeAdvancedAdjustment(input) : 1.0;
  const paidScale = resolvePaidScale(cleanZip, countyUnknown ? null : county, paidScalesDataset);

  // Coastal only when THIS ZIP has no-wind coastal samples. A county fallback can
  // contain no-wind samples from the coastal part of a mixed county (Harris), so
  // for unknown ZIPs use the county's representative ZIP instead.
  const hasNw = (e) => Boolean(e?.nw && Object.keys(e.nw).length > 0);
  const isCoastal = zipEntry
    ? hasNw(zipEntry)
    : (!countyUnknown && (hasNw(zipsObj[fb?.z]) || countyFullyCoastal(zipDataset, county)));
  const isExtrapolated = isCondo ? coverageA > 150000 : coverageA > 450000;

  const inlandMedians = getInlandMedians(zipDataset);
  const rawW = zipEntry?.w || fb?.w || {};
  const rawNW = isCoastal ? (zipEntry ? (zipEntry.nw || {}) : (fb?.nw || {})) : {};
  const coastalMedianW = isCoastal ? median(Object.values(rawW).filter((v) => v > 0)) : 0;
  const zipSampleMedian = median(Object.entries(rawW).filter(([k, v]) => k !== "101" && v > 0).map(([, v]) => v)) || 0;

  // Compute TWIA standalone windstorm estimate if available on this coastal ZIP/county (or coastal statewide median)
  let twiaEstimate = null;
  let twiaBase = isCondo
    ? (fb?.cw?.["101"] || null)
    : (zipEntry?.w?.["101"] || fb?.w?.["101"] || null);
  if (!twiaBase && isCoastal) {
    const twiaVals = Object.values(zipDataset.zips || {}).map((e) => e.w?.["101"]).filter((v) => v > 0);
    if (twiaVals.length > 0) twiaBase = median(twiaVals);
  }
  if (twiaBase && twiaBase > 0) {
    const twiaPf = profilesDataset.profileFactors?.["101"];
    const rcF = interpolateCoverageFactor(coverageA, isCondo ? twiaPf?.condoRc : twiaPf?.rc, isCondo);
    const extF = isCondo ? (twiaPf?.condoExt?.[extCode] ?? 1.0) : (twiaPf?.ext?.[extCode] ?? 1.0);
    const ageF = isCondo ? 1.0 : (twiaPf?.age?.[ageCode] ?? 1.0);
    twiaEstimate = roundEstimate(twiaBase * rcF * extF * ageF);
  }

  const allCarrierRows = [];
  const noWindRows = [];

  for (const [id, meta] of Object.entries(zipDataset.insurers || {})) {
    if (meta.isTwia || id === "101") continue;

    const pfMap = profilesDataset.profileFactors || {};
    const hoMap = profilesDataset.holdoutSummary?.byInsurer || {};
    const pf = Object.hasOwn(pfMap, id) ? pfMap[id] : {};
    const holdout = Object.hasOwn(hoMap, id) ? hoMap[id] : null;

    let baseW = null;
    let baseNW = null;
    let usedFallback = locationBasis !== "zip";
    let extMult = 1.0;

    if (isCondo) {
      baseW = fb?.cw?.[id] ?? null;
      baseNW = isCoastal ? (fb?.cnw?.[id] ?? null) : null;
      usedFallback = true; // Condo base is county-representative ZIP
      extMult = pf.condoExt?.[extCode] ?? 1.0;
    } else {
      baseW = zipEntry?.w?.[id] ?? fb?.w?.[id] ?? null;
      baseNW = isCoastal ? (zipEntry ? (zipEntry.nw?.[id] ?? fb?.nw?.[id] ?? null) : (fb?.nw?.[id] ?? null)) : null;
      if (zipEntry && !zipEntry.w?.[id] && fb?.w?.[id]) usedFallback = true;
      extMult = pf.ext?.[extCode] ?? 1.0;

      // Frame-only carriers (e.g. Travelers 204): use county Frame baseline when user picks wood/frame!
      if (!baseW && !baseNW && extCode === "1") {
        baseW = fb?.fw?.[id] ?? null;
        baseNW = fb?.fnw?.[id] ?? null;
        if (!isCoastal) baseNW = null;
        if (baseW || baseNW) {
          usedFallback = true;
          extMult = 1.0;
        }
      }
    }

    if (!baseW && !baseNW) continue;

    let rcMult = interpolateCoverageFactor(coverageA, isCondo ? pf.condoRc : pf.rc, isCondo);
    const curveZip = zipEntry ? cleanZip : (fb?.z || cleanZip);
    if (!isCondo) rcMult = largeHomeCoverageFactor(curveZip, fb?.z, coverageA, rcMult);
    const dedMult = deductibleRelativity(curveZip, fb?.z, coverageA, input.aopDed || "1%", input.whDed || "2%");
    const ageMult = isCondo ? 1.0 : (pf.age?.[ageCode] ?? 1.0);
    const creditMult = isCondo ? (pf.condoCredit?.[creditCode] ?? 1.0) : (pf.credit?.[creditCode] ?? 1.0);
    const claimMult = isCondo ? (pf.condoClaim?.[claimCode] ?? 1.0) : (pf.claim?.[claimCode] ?? 1.0);
    const totalProfileMult = extMult * ageMult * rcMult * creditMult * claimMult * advMult * dedMult;

    // Reliability grounded strictly in measured holdout error (NEVER inflated by currentBill!)
    const medErr = isCoastal
      ? (holdout?.coastalMedianErrPct ?? holdout?.medianErrPct ?? 15)
      : (holdout?.inlandMedianErrPct ?? holdout?.medianErrPct ?? 10);

    let reliability = "Moderate";
    if (!usedFallback && !isCoastal && !isExtrapolated && medErr <= 8) {
      reliability = "Higher";
    } else if (usedFallback || isExtrapolated || medErr > 18 || (isCoastal && medErr > 12)) {
      reliability = "Rough";
    }

    // Range width grounded in measured holdout error, widened for coastal & extrapolated homes
    const baseHalf = Math.max(0.10, Math.min(0.32, (medErr / 100) * 1.6 + 0.06));
    const coastalPad = isCoastal ? 0.08 : 0;
    const fallbackPad = usedFallback ? 0.05 : 0;
    const extrapPad = isExtrapolated ? 0.08 : 0;
    const halfWidth = Math.min(0.45, baseHalf + coastalPad + fallbackPad + extrapPad);

    // Check if wind-included is missing OR suspiciously low on a coastal ZIP
    const suspiciousWind = isCoastal && baseW != null && (isCondo
      ? isSuspiciousCoastalCondoRate(baseW, baseNW || 0)
      : isSuspiciousCoastalWindRate(baseW, baseNW || 0, inlandMedians[id] || 0, coastalMedianW));

    const insurerPaidFactor = resolveInsurerPaidFactor(id, paidScalesDataset);
    const rateTrend = resolveRateTrendFactor(id, countyUnknown ? null : county, rateTrendsDataset);

    // Guard against double-discounting extreme low-tail HelpInsure samples when
    // no per-carrier calibration factor is present.
    let effectivePaidScale = paidScale.factor;
    if (!paidScalesDataset?.disabled && insurerPaidFactor === 1.0 && !isCondo && zipSampleMedian > 0 && baseW != null && baseW > 0 && paidScale.factor < 1.0) {
      const sampleRatio = baseW / zipSampleMedian;
      if (sampleRatio < 0.55) {
        effectivePaidScale = Math.min(1.0, paidScale.factor * (0.55 / sampleRatio));
      }
    }

    if (baseW != null && !suspiciousWind) {
      const rawSample = baseW * totalProfileMult;
      const sampleEstimate = roundEstimate(rawSample);
      const rawEst = rawSample * rateTrend.factor * effectivePaidScale * insurerPaidFactor;
      const estimate = roundEstimate(rawEst);
      const low = roundEstimate(rawEst * (1 - halfWidth));
      const high = roundEstimate(rawEst * (1 + halfWidth));
      const savingsVsBill = currentBill != null ? roundSignedEstimate(currentBill - estimate) : null;

      allCarrierRows.push({
        insurerId: id,
        modelId: meta.modelId,
        brand: meta.brand,
        legalName: meta.legalName,
        restricted: Boolean(meta.restricted),
        eligibilityNote: meta.eligibilityNote || null,
        policyForm: isCondo ? (meta.condoForm || "HO-6") : (meta.houseForm || "HO-3"),
        amBest: meta.amBest || null,
        complaintIndex: meta.complaintIndex ?? null,
        estimate,
        sampleEstimate,
        low,
        high,
        savingsVsBill,
        reliability,
        holdoutErrPct: Number(medErr.toFixed(1)),
        locationBasis: usedFallback ? "county-fallback" : "zip",
        windIncluded: true,
        likelyNoWind: false,
      });
    } else {
      // No-wind or likely-no-wind coastal policy — keep out of comparable ranking!
      const rawBase = baseNW ?? baseW;
      const rawSample = rawBase * totalProfileMult;
      const sampleEstimate = roundEstimate(rawSample);
      const rawEst = rawSample * rateTrend.factor * paidScale.factor * insurerPaidFactor;
      const policyOnly = roundEstimate(rawEst);
      const combinedWithTwia = twiaEstimate ? roundEstimate(policyOnly + twiaEstimate) : null;
      const savingsVsBill = currentBill != null && combinedWithTwia != null
        ? roundSignedEstimate(currentBill - combinedWithTwia)
        : null;

      noWindRows.push({
        insurerId: id,
        modelId: meta.modelId,
        brand: meta.brand,
        legalName: meta.legalName,
        restricted: Boolean(meta.restricted),
        eligibilityNote: meta.eligibilityNote || null,
        policyForm: isCondo ? (meta.condoForm || "HO-6") : (meta.houseForm || "HO-3"),
        amBest: meta.amBest || null,
        complaintIndex: meta.complaintIndex ?? null,
        estimate: policyOnly,
        sampleEstimate,
        twiaEstimate,
        combinedWithTwia,
        savingsVsBill,
        reliability: "Rough",
        holdoutErrPct: Number(medErr.toFixed(1)),
        locationBasis: usedFallback ? "county-fallback" : "zip",
        windIncluded: false,
        likelyNoWind: Boolean(suspiciousWind),
        reason: suspiciousWind
          ? "Coastal sample price is unusually low and likely excludes wind/hail (you'd need a separate wind & hail policy)"
          : "Excludes wind/hail coverage in this coastal ZIP (you'd need a separate wind & hail policy)",
      });
    }
  }

  // Group by consumer brand name (Finding #6) — one row per brand, keeping cheapest comparable affiliate
  function groupByBrand(rows) {
    const byBrand = new Map();
    for (const r of rows) {
      const existing = byBrand.get(r.brand);
      if (!existing) {
        byBrand.set(r.brand, { ...r, affiliates: [r] });
      } else {
        existing.affiliates.push(r);
        if (r.estimate < existing.estimate) {
          const affiliates = existing.affiliates;
          byBrand.set(r.brand, { ...r, affiliates });
        }
      }
    }
    const grouped = [...byBrand.values()].sort((a, b) => a.estimate - b.estimate || a.brand.localeCompare(b.brand));
    grouped.forEach((g, idx) => {
      g.rank = idx + 1;
      g.affiliateCount = g.affiliates.length;
    });
    return grouped;
  }

  const openRows = groupByBrand(allCarrierRows.filter((r) => !r.restricted));
  const restrictedRows = groupByBrand(allCarrierRows.filter((r) => r.restricted));
  const noWindGrouped = groupByBrand(noWindRows);

  // Market typical range from comparable open-market brands (25th to 75th percentile, rounded)
  let pricePool = openRows.length >= 3 ? openRows.map((r) => r.estimate) : allCarrierRows.map((r) => r.estimate);
  let rangeBasis = "wind-included";
  if (pricePool.length === 0 && noWindGrouped.length > 0) {
    // Every policy here excludes wind/hail: base the range on the combined cost
    // (policy + separate wind & hail policy) instead of showing $0.
    const combined = noWindGrouped.map((r) => r.combinedWithTwia ?? r.estimate).filter((v) => v > 0);
    if (combined.length > 0) {
      pricePool = combined;
      rangeBasis = "combined-no-wind";
    }
  }
  const marketLow = roundEstimate(quantile(pricePool, 0.25));
  const marketMedian = roundEstimate(quantile(pricePool, 0.50));
  const marketHigh = roundEstimate(quantile(pricePool, 0.75));
  const samplePool = openRows.length >= 3 ? openRows.map((r) => r.sampleEstimate) : allCarrierRows.map((r) => r.sampleEstimate);
  const sampleMarket = samplePool.length ? {
    low: roundEstimate(quantile(samplePool, 0.25)),
    median: roundEstimate(quantile(samplePool, 0.50)),
    high: roundEstimate(quantile(samplePool, 0.75)),
  } : null;

  // Tag basic coverage and low outliers so UI and picks treat them consistently
  const isBasicForm = (form) => Boolean(!isCondo && form && /HO-?A/i.test(form));
  for (const row of [...openRows, ...restrictedRows]) {
    row.isBasicCoverage = isBasicForm(row.policyForm);
    row.isLowOutlier = Boolean(marketMedian > 0 && row.estimate < marketMedian * 0.55);
  }

  // Unified comparable brand list (open + membership-required together, sorted by estimate)
  const allComparableBrands = [...openRows, ...restrictedRows]
    .sort((a, b) => a.estimate - b.estimate || a.brand.localeCompare(b.brand))
    .map((r, idx) => ({ ...r, unifiedRank: idx + 1 }));

  const billComparison = describeBillComparison(currentBill, marketLow, marketMedian, marketHigh, openRows);

  const topPicks = chooseTopPicks(openRows, restrictedRows, coverageA, marketHigh);

  // Overall page reliability label (closed list) — consistent with per-company badges
  const overallHoldoutErr = isCoastal
    ? (profilesDataset.holdoutSummary?.coastal?.medianErrPct ?? 5.0)
    : (profilesDataset.holdoutSummary?.inland?.medianErrPct ?? 3.5);
  let overallReliability = "Higher";
  if (locationBasis !== "zip" || isCondo || isExtrapolated) overallReliability = "Rough";
  else if (isCoastal || overallHoldoutErr > 8) overallReliability = "Moderate";

  return {
    zip: cleanZip,
    county,
    locationBasis,
    isOutOfStateZip,
    isCoastal,
    isCondo,
    isExtrapolated,
    countyUnknown,
    rangeBasis,
    effectiveDate: zipDataset.effectiveDate,
    effectiveDateFormatted: formatEffectiveDate(zipDataset.effectiveDate),
    paidScale,
    rateTrends: {
      asOfDate: rateTrendsDataset?.asOfDate ?? null,
      asOfLabel: rateTrendsDataset?.asOfLabel ?? null,
      disabled: Boolean(rateTrendsDataset?.disabled),
    },
    sampleMarket,
    assumptions: {
      homeType: isCondo ? "Condo policy" : "House (standard policy)",
      exterior: extCode === "1" ? "Wood / Frame" : extCode === "2" ? "Stucco / cement board" : "Brick / Stone",
      homeAge: isCondo ? "age not used for condo estimate" : (ageCode === "1" ? "1–9 years old" : ageCode === "2" ? "10–34 years old" : "35+ years old"),
      credit: creditCode === "1" ? "Below average" : creditCode === "3" ? "Good" : "Average",
      claims: claimCode === "2" ? "1 recent claim" : "no claims in 5 years",
      whDed: input.whDed || "2%",
      aopDed: input.aopDed || "1%",
      coverageA,
    },
    market: {
      low: marketLow,
      median: marketMedian,
      high: marketHigh,
      comparableBrandCount: openRows.length,
      restrictedBrandCount: restrictedRows.length,
      noWindBrandCount: noWindGrouped.length,
      twiaEstimate,
      overallReliability,
      holdoutMedianErrPct: overallHoldoutErr,
    },
    billComparison,
    topPicks,
    openBrands: openRows,
    restrictedBrands: restrictedRows,
    allComparableBrands,
    noWindBrands: noWindGrouped,
  };
}
