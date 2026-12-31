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

const nameToId = new Map();
for (const p of allPlugins) {
  for (const n of p.helpInsureNames ?? []) nameToId.set(n.toUpperCase(), p.id);
}

const TOLERANCE_DETAILED = 20;
const TOLERANCE_ESTIMATED = 25;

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
const carriersOut = {};
const countyErrs = {};
for (const c of allCountyNames) countyErrs[c] = [];

let totalPairsChecked = 0;

for (const plugin of [...allPlugins].sort((a, b) => a.id.localeCompare(b.id))) {
  const tol = plugin.isEstimated ? TOLERANCE_ESTIMATED : TOLERANCE_DETAILED;
  const errs = [];
  const missingCounties = [];
  const failedCounties = {};
  const countyErrPct = {};
  let validatedCount = 0;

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
      continue;
    }

    // Evaluate at the county's HelpInsure benchmark ZIP
    const est = plugin.estimate({
      ...STD_BASE,
      county,
      zip: rec.zip,
    });
    const absErr = Number((Math.abs((est.total - sampleRate) / sampleRate) * 100).toFixed(2));
    totalPairsChecked++;
    errs.push(absErr);
    countyErrs[county].push(absErr);

    if (absErr > tol) {
      failedCounties[county] = absErr;
    } else {
      validatedCount++;
      // Only store per-county error if > 5% to keep JSON compact
      if (absErr >= 5) countyErrPct[county] = Number(absErr.toFixed(1));
    }
  }

  errs.sort((a, b) => a - b);
  const medianErrPct = errs.length > 0 ? Number(errs[Math.floor(errs.length / 2)].toFixed(2)) : null;
  const maxErrPct = errs.length > 0 ? Number(errs[errs.length - 1].toFixed(2)) : null;

  const entry = {
    isEstimated: Boolean(plugin.isEstimated),
    tolerancePct: tol,
    sampleCounties: errs.length,
    validatedCounties: validatedCount,
    medianErrPct,
    maxErrPct,
  };
  if (errs.length === 0) {
    entry.noSamplesAnywhere = true;
  } else {
    if (missingCounties.length > 0) entry.missingCounties = missingCounties;
    if (Object.keys(failedCounties).length > 0) entry.failedCounties = failedCounties;
    if (Object.keys(countyErrPct).length > 0) entry.countyErrPct = countyErrPct;
  }
  carriersOut[plugin.id] = entry;
}

const out = {
  generatedAt: "2026-12-30",
  countyCount: allCountyNames.length,
  totalPairsChecked,
  tolerances: { detailedPct: TOLERANCE_DETAILED, estimatedPct: TOLERANCE_ESTIMATED },
  carriers: carriersOut,
};

fs.writeFileSync(path.join(dataDir, "validation-status.json"), JSON.stringify(out));

console.log("=== V3 VALIDATION SUMMARY (28 models x 254 counties, pairs checked:", totalPairsChecked, ") ===");
for (const [cid, c] of Object.entries(carriersOut)) {
  const p = allPlugins.find((x) => x.id === cid);
  const failCount = c.failedCounties ? Object.keys(c.failedCounties).length : 0;
  const missCount = c.noSamplesAnywhere ? 254 : (c.missingCounties?.length ?? 0);
  console.log(
    cid,
    (c.isEstimated ? "[EST]" : "[DET]"),
    p.name.slice(0, 28).padEnd(29),
    "val=" + String(c.validatedCounties).padStart(3) + "/254",
    "miss=" + String(missCount).padStart(3),
    "fail=" + String(failCount).padStart(3),
    "med=" + (c.medianErrPct === null ? "  n/a" : String(c.medianErrPct.toFixed(1)).padStart(5) + "%"),
    "max=" + (c.maxErrPct === null ? "  n/a" : String(c.maxErrPct.toFixed(1)).padStart(5) + "%")
  );
}
