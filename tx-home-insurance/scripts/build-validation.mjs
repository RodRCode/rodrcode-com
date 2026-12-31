import fs from "node:fs";
import path from "node:path";
import * as engine from "../engine/index.js";

const root = path.resolve(import.meta.dirname, "..");
const dataDir = path.join(root, "data");
const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));

const manifest = readJson(path.join(dataDir, "manifest.json"));
const counties = readJson(path.join(dataDir, "tx-counties.json"));
const helpInsure = readJson(path.join(dataDir, "helpinsure-sample-rates.json"));
const hi254 = readJson(path.join(root, "tests/fixtures/county-samples-254.json"));
const holdout = readJson(path.join(root, "tests/fixtures/holdout-profiles.json"));

engine.setCountyDataset(counties);
engine.setValidationDataset(null);

const allPlugins = manifest.models.map((m) => {
  const data = readJson(path.join(dataDir, m.dataFile));
  return m.isEstimated
    ? engine.createEstimatedCarrierPlugin(data)
    : engine["createModel" + m.id.split("-")[1] + "Plugin"](
        data,
        m.sharedTablesFile ? readJson(path.join(dataDir, m.sharedTablesFile)) : undefined
      );
});
engine.setCreditRatiosFromSample(helpInsure, allPlugins);

// Tolerances grounded in real 12-profile holdout errors:
// Detailed models median holdout error ~14.7% -> 15% county sample-match tolerance
// Rough estimate models p75 holdout error ~21.5% -> 20% county sample-match tolerance
const TOLERANCE_DETAILED = 15;
const TOLERANCE_ESTIMATED = 20;

const STD_BASE = {
  coverageA: 350000,
  rebuildCost: 350000,
  otherStructuresPct: 10,
  covCPct: 50,
  lossOfUsePct: 20,
  liability: 300000,
  medPay: 5000,
  aopDed: "1%",
  whDed: "1%",
  yearBuilt: 2006,
  ratingYear: 2026,
  roofAge: 20,
  impactClass: 0,
  endorsements: {
    homeProtector: false,
    earthquake: false,
    slab: false,
    mold: false,
    technology: false,
    waterDamage: false,
  },
  discounts: {
    claimsFree: true,
    loyalty60Mo: false,
    multiProductBank: false,
    autoHomeBasic: false,
    multiProductVpp: false,
    connectedHome: false,
  },
  creditProfile: "good",
};

const allCountyNames = Object.keys(hi254.counties).sort();
const countyZipsMap = {};
for (const [z, c] of Object.entries(counties.zipToCounty)) {
  if (!countyZipsMap[c]) countyZipsMap[c] = [];
  countyZipsMap[c].push(z);
}

// 1. Real holdout check (profiles NOT used to calibrate county multipliers)
const holdoutByCarrier = {};
const detHoldoutErrs = [];
const estHoldoutErrs = [];

for (const plugin of [...allPlugins].sort((a, b) => a.id.localeCompare(b.id))) {
  const errs = [];
  for (const prof of holdout.profiles) {
    const sample = prof.rates?.[plugin.id];
    if (!sample || sample <= 0) continue;
    const est = plugin.estimate({
      ...STD_BASE,
      county: prof.county,
      zip: prof.zip,
      coverageA: prof.covA,
      rebuildCost: prof.covA,
      yearBuilt: prof.yearBuilt,
      roofAge: Math.max(0, 2026 - prof.yearBuilt),
      creditProfile: prof.creditTier,
    });
    const absErr = Number((Math.abs((est.total - sample) / sample) * 100).toFixed(2));
    errs.push(absErr);
    (plugin.isEstimated ? estHoldoutErrs : detHoldoutErrs).push(absErr);
  }
  errs.sort((a, b) => a - b);
  holdoutByCarrier[plugin.id] = {
    pairs: errs.length,
    medianErrPct: errs.length ? Number(errs[Math.floor(errs.length / 2)].toFixed(2)) : null,
    maxErrPct: errs.length ? Number(errs[errs.length - 1].toFixed(2)) : null,
  };
}

detHoldoutErrs.sort((a, b) => a - b);
estHoldoutErrs.sort((a, b) => a - b);
const pctile = (arr, p) => (arr.length ? Number(arr[Math.min(arr.length - 1, Math.floor(arr.length * p))].toFixed(2)) : null);

// 2. County sample-match check at the ZIP the page actually auto-fills (county.z)
const carriersOut = {};
let totalPairsChecked = 0;
let totalPairsSkippedNoSample = 0;
let totalPairsFailedTolerance = 0;

for (const plugin of [...allPlugins].sort((a, b) => a.id.localeCompare(b.id))) {
  const tol = plugin.isEstimated ? TOLERANCE_ESTIMATED : TOLERANCE_DETAILED;
  const errs = [];
  const missingCounties = [];
  const failedCounties = {};
  const countyErrPct = {};
  let matchedCount = 0;
  let multiZipChecked = 0;
  let multiZipOverTol = 0;

  for (const county of allCountyNames) {
    const rec = hi254.counties[county];
    let sampleRate = null;
    for (const n of plugin.helpInsureNames ?? []) {
      const r = rec.rates?.[n.toUpperCase()];
      if (r && r > 0) {
        sampleRate = r;
        break;
      }
    }
    if (sampleRate === null) {
      missingCounties.push(county);
      totalPairsSkippedNoSample++;
      continue;
    }

    // Evaluate at the county's Census most-populous ZIP (what the page auto-fills)
    const pageZip = counties.counties[county]?.z ?? rec.zip;
    const est = plugin.estimate({
      ...STD_BASE,
      county,
      zip: pageZip,
    });
    const absErr = Number((Math.abs((est.total - sampleRate) / sampleRate) * 100).toFixed(2));
    totalPairsChecked++;
    errs.push(absErr);

    if (absErr > tol) {
      failedCounties[county] = absErr;
      totalPairsFailedTolerance++;
    } else {
      matchedCount++;
      if (absErr >= 5) countyErrPct[county] = Number(absErr.toFixed(1));
    }

    // For ZIP-priced carriers, also check additional ZIPs in the same county
    if (plugin.locationBasis === "zip-table") {
      const extraZips = [...new Set([rec.zip, ...(countyZipsMap[county] ?? []).slice(0, 4)])].filter((z) => z && z !== pageZip).slice(0, 3);
      for (const ez of extraZips) {
        const ezEst = plugin.estimate({ ...STD_BASE, county, zip: ez });
        const ezErr = Math.abs((ezEst.total - sampleRate) / sampleRate) * 100;
        multiZipChecked++;
        if (ezErr > tol) multiZipOverTol++;
      }
    }
  }

  errs.sort((a, b) => a - b);
  const medianErrPct = errs.length > 0 ? Number(errs[Math.floor(errs.length / 2)].toFixed(2)) : null;
  const maxErrPct = errs.length > 0 ? Number(errs[errs.length - 1].toFixed(2)) : null;
  const ho = holdoutByCarrier[plugin.id];

  const entry = {
    isEstimated: Boolean(plugin.isEstimated),
    tolerancePct: tol,
    sampleCounties: errs.length,
    skippedCounties: missingCounties.length,
    validatedCounties: matchedCount,
    medianErrPct,
    maxErrPct,
    holdoutPairs: ho.pairs,
    holdoutMedianErrPct: ho.medianErrPct,
    holdoutMaxErrPct: ho.maxErrPct,
  };
  if (plugin.locationBasis === "zip-table") {
    entry.extraZipsChecked = multiZipChecked;
    entry.extraZipsOverTolerance = multiZipOverTol;
  }
  if (errs.length === 0) {
    entry.noSamplesAnywhere = true;
  } else {
    if (missingCounties.length > 0) entry.missingCounties = missingCounties;
    if (Object.keys(failedCounties).length > 0) entry.failedCounties = failedCounties;
    if (Object.keys(countyErrPct).length > 0) entry.countyErrPct = countyErrPct;
  }
  carriersOut[plugin.id] = entry;
}

const totalPossiblePairs = allPlugins.length * allCountyNames.length;
const out = {
  generatedAt: "2026-12-30",
  methodology: "County multipliers are matched to TDI HelpInsure with-wind state sample prices ($350k, 2006 home, good credit) — not independently validated. Real holdout accuracy is measured separately on 12 non-calibration profiles (different coverage amounts, home ages, and credit tiers across 5 counties).",
  countyCount: allCountyNames.length,
  totalPossiblePairs,
  totalPairsChecked,
  totalPairsSkippedNoSample,
  totalPairsFailedTolerance,
  totalPairsMatched: totalPairsChecked - totalPairsFailedTolerance,
  tolerances: { detailedPct: TOLERANCE_DETAILED, estimatedPct: TOLERANCE_ESTIMATED },
  holdoutSummary: {
    profileCount: holdout.profiles.length,
    detailed: { pairs: detHoldoutErrs.length, medianErrPct: pctile(detHoldoutErrs, 0.5), p90ErrPct: pctile(detHoldoutErrs, 0.9), maxErrPct: pctile(detHoldoutErrs, 1.0) },
    estimated: { pairs: estHoldoutErrs.length, medianErrPct: pctile(estHoldoutErrs, 0.5), p90ErrPct: pctile(estHoldoutErrs, 0.9), maxErrPct: pctile(estHoldoutErrs, 1.0) },
  },
  carriers: carriersOut,
};

fs.writeFileSync(path.join(dataDir, "validation-status.json"), JSON.stringify(out));

console.log("=== SAMPLE-MATCH & HOLDOUT ACCURACY HARNESS ===");
console.log(
  `Possible pairs: ${totalPossiblePairs} | Checked at county.z: ${totalPairsChecked} | Matched: ${out.totalPairsMatched} | Failed (>tol -> Not enough data): ${totalPairsFailedTolerance} | Skipped (no sample): ${totalPairsSkippedNoSample}`
);
console.log(
  `Holdout (12 non-calibration profiles): DET n=${out.holdoutSummary.detailed.pairs} med=${out.holdoutSummary.detailed.medianErrPct}% p90=${out.holdoutSummary.detailed.p90ErrPct}% max=${out.holdoutSummary.detailed.maxErrPct}% | EST n=${out.holdoutSummary.estimated.pairs} med=${out.holdoutSummary.estimated.medianErrPct}% p90=${out.holdoutSummary.estimated.p90ErrPct}% max=${out.holdoutSummary.estimated.maxErrPct}%`
);
for (const [cid, c] of Object.entries(carriersOut)) {
  const p = allPlugins.find((x) => x.id === cid);
  const failCount = c.failedCounties ? Object.keys(c.failedCounties).length : 0;
  console.log(
    cid,
    c.isEstimated ? "[EST]" : "[DET]",
    p.name.slice(0, 24).padEnd(25),
    "match=" + String(c.validatedCounties).padStart(3),
    "skip=" + String(c.skippedCounties).padStart(3),
    "fail=" + String(failCount).padStart(2),
    "sMed=" + (c.medianErrPct === null ? "  n/a" : String(c.medianErrPct.toFixed(1)).padStart(5) + "%"),
    "hoMed=" + (c.holdoutMedianErrPct === null ? "  n/a" : String(c.holdoutMedianErrPct.toFixed(1)).padStart(5) + "%"),
    "hoMax=" + (c.holdoutMaxErrPct === null ? "  n/a" : String(c.holdoutMaxErrPct.toFixed(1)).padStart(5) + "%")
  );
}
