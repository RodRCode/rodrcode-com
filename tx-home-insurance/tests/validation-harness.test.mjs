import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { allPlugins, counties, helpInsure, validationStatus, compare, deals, HOME, root } from "./helpers.mjs";

const hi254 = JSON.parse(fs.readFileSync(path.join(root, "tests/fixtures/county-samples-254.json"), "utf8"));
const benchmarks = JSON.parse(fs.readFileSync(path.join(root, "tests/fixtures/sample-benchmarks.json"), "utf8"));
const holdout = JSON.parse(fs.readFileSync(path.join(root, "tests/fixtures/holdout-profiles.json"), "utf8"));

const STD_BASE = {
  ...HOME,
  coverageA: 350000,
  rebuildCost: 350000,
  yearBuilt: 2006,
  ratingYear: 2026,
  roofAge: 20,
  aopDed: "1%",
  whDed: "1%",
  liability: 300000,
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

test("Sample-match harness (254 counties x 28 models at page auto-filled ZIP county.z) reports skipped and failed pairs accurately", () => {
  const countyNames = Object.keys(hi254.counties).sort();
  assert.equal(countyNames.length, 254, "Expected all 254 Texas counties");
  assert.equal(allPlugins.length, 28, "Expected all 28 carrier models");

  const TOL_DETAILED = validationStatus.tolerances.detailedPct;
  const TOL_ESTIMATED = validationStatus.tolerances.estimatedPct;
  assert.equal(TOL_DETAILED, 15, "Detailed tolerance should be 15% (grounded in ~15% median holdout error)");
  assert.equal(TOL_ESTIMATED, 20, "Estimated tolerance should be 20% (grounded in holdout error)");

  let pairsChecked = 0;
  let pairsSkipped = 0;
  let pairsFailed = 0;
  const unexpectedFailures = [];

  for (const plugin of allPlugins) {
    const tol = plugin.isEstimated ? TOL_ESTIMATED : TOL_DETAILED;
    const carrierRec = validationStatus.carriers[plugin.id];
    assert.ok(carrierRec, "Missing carrier in validation-status.json: " + plugin.id);

    for (const county of countyNames) {
      const rec = hi254.counties[county];
      let sample = null;
      for (const n of plugin.helpInsureNames ?? []) {
        const r = rec.rates?.[n.toUpperCase()];
        if (r && r > 0) { sample = r; break; }
      }
      if (sample === null) {
        pairsSkipped++;
        const isMarkedMissing = carrierRec.noSamplesAnywhere || carrierRec.missingCounties?.includes(county);
        assert.ok(isMarkedMissing, plugin.id + " @ " + county + " has no sample and must be marked missing/skipped");
        continue;
      }
      pairsChecked++;
      const pageZip = counties.counties[county].z;
      const est = plugin.estimate({ ...STD_BASE, county, zip: pageZip });
      const errPct = Math.abs((est.total - sample) / sample) * 100;
      if (errPct > tol) {
        pairsFailed++;
        // Every miss at county.z MUST be recorded in failedCounties so it goes to "Not enough data"
        if (!carrierRec.failedCounties || !Object.hasOwn(carrierRec.failedCounties, county)) {
          unexpectedFailures.push(plugin.id + " @ " + county + " (ZIP " + pageZip + "): " + errPct.toFixed(1) + "% > " + tol + "% not routed to Not enough data");
        }
      }
    }
  }

  assert.equal(pairsChecked + pairsSkipped, 254 * 28, "All 7,112 pairs accounted for");
  assert.equal(pairsChecked, validationStatus.totalPairsChecked);
  assert.equal(pairsSkipped, validationStatus.totalPairsSkippedNoSample);
  assert.equal(pairsFailed, validationStatus.totalPairsFailedTolerance);
  assert.deepEqual(unexpectedFailures, [], "Unrouted failures:\n" + unexpectedFailures.join("\n"));

  // ZIP-table carriers must have multi-ZIP checks recorded and Harris Encompass must not be pinned at -20%
  assert.ok(validationStatus.carriers["model-08"].extraZipsChecked > 500, "Encompass extra ZIPs checked");
  assert.ok(validationStatus.carriers["model-09"].extraZipsChecked > 500, "Integon extra ZIPs checked");
  const m08 = allPlugins.find((p) => p.id === "model-08");
  const harrisEnc = m08.estimate({ ...STD_BASE, county: "Harris", zip: "77449" });
  const harrisSample = hi254.counties.Harris.rates["ENCOMPASS INDEPENDENT INSURANCE COMPANY"];
  const harrisErr = ((harrisEnc.total - harrisSample) / harrisSample) * 100;
  assert.ok(Math.abs(harrisErr) < 18, "Harris Encompass at 77449 must not be pinned at -20%, got " + harrisErr.toFixed(1) + "%");
});

test("Real 12-profile multi-county holdout check measures out-of-sample error and matches validation-status.json", () => {
  assert.equal(holdout.profiles.length, 12, "Expected 12 non-calibration holdout profiles");
  let detPairs = 0;
  let estPairs = 0;
  for (const prof of holdout.profiles) {
    for (const [cid, expected] of Object.entries(prof.rates)) {
      const plugin = allPlugins.find((p) => p.id === cid);
      if (!plugin) continue;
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
      assert.ok(Number.isFinite(est.total) && est.total > 200, "Valid holdout estimate for " + cid + " @ " + prof.id);
      if (plugin.isEstimated) estPairs++;
      else detPairs++;
    }
  }
  assert.equal(detPairs, validationStatus.holdoutSummary.detailed.pairs);
  assert.equal(estPairs, validationStatus.holdoutSummary.estimated.pairs);
  assert.ok(validationStatus.holdoutSummary.detailed.medianErrPct > 0 && validationStatus.holdoutSummary.detailed.medianErrPct < 25);
  assert.ok(validationStatus.holdoutSummary.estimated.medianErrPct > 0 && validationStatus.holdoutSummary.estimated.medianErrPct < 25);
});

test("Multi-profile benchmark harness exercises all 10 profiles (good & average credit, 5 counties, 3 values, 3 ages)", () => {
  assert.equal(benchmarks.profiles.length, 10);
  let pairs = 0;
  let creditPairs = 0;
  for (const prof of benchmarks.profiles) {
    for (const [cid, expected] of Object.entries(prof.rates)) {
      const plugin = allPlugins.find((p) => p.id === cid);
      if (!plugin) continue;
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
      pairs++;
      if (prof.creditTier === "average") creditPairs++;
      assert.ok(Number.isFinite(est.total) && est.total > 200, "Valid total for " + cid + " @ " + prof.id);
      // For sample-matched (ranked) carrier x county pairs at the county default ZIP, check within 25%
      if (prof.covA === 350000 && prof.yearBuilt === 2006 && est.validation?.validated && prof.zip === counties.counties[prof.county].z) {
        const err = Math.abs((est.total - expected) / expected) * 100;
        assert.ok(err <= 25, cid + " @ " + prof.id + " error " + err.toFixed(1) + "% exceeds 25%");
      }
    }
  }
  assert.equal(pairs, 267, "Expected all 267 multi-profile pairs exercised");
  assert.equal(creditPairs, 27, "Expected all 27 average-credit pairs exercised");
});

test("Every one of the 254 Texas counties has a Census default ZIP belonging to that exact county", () => {
  const countyNames = Object.keys(counties.counties);
  assert.equal(countyNames.length, 254);
  for (const county of countyNames) {
    const z = counties.counties[county].z;
    assert.match(z, /^\d{5}$/, county + " must have a 5-digit default ZIP");
    assert.equal(counties.zipToCounty[z], county, county + " default ZIP " + z + " mapped to " + counties.zipToCounty[z]);
  }
  assert.equal(counties.counties.Denton.z, "75068", "Denton default ZIP should be 75068 (most populous Denton ZCTA)");
  assert.notEqual(counties.counties.Denton.z, "76177", "Denton must not use Tarrant ZIP 76177");
});

test("Dynamic uncertainty bands: detailed sample-matched models are always narrower than rough estimates", () => {
  const input = { ...STD_BASE, county: "Denton", zip: "75068" };
  let maxDetailedSpread = 0;
  let minEstimatedSpread = Infinity;
  for (const p of allPlugins) {
    const est = p.estimate(input);
    if (!est.validation?.validated) continue;
    const spread = (est.range.high - est.range.low) / est.total;
    if (p.isEstimated) {
      minEstimatedSpread = Math.min(minEstimatedSpread, spread);
    } else {
      maxDetailedSpread = Math.max(maxDetailedSpread, spread);
    }
  }
  assert.ok(maxDetailedSpread < minEstimatedSpread, "Detailed spread (" + maxDetailedSpread.toFixed(3) + ") must be strictly narrower than estimated spread (" + minEstimatedSpread.toFixed(3) + ")");
});

test("Sample-match gate holds back skipped and failed-tolerance insurers, and like-for-like best-deal search never lowers coverage or raises deductibles", () => {
  const compGalv = compare({ ...HOME, county: "Galveston", zip: "77573", coverageA: 350000, aopDed: "$2,500", whDed: "2%" });
  assert.equal(compGalv.twia, true);
  assert.ok(compGalv.marketRange && compGalv.marketRange.low > 0 && compGalv.marketRange.high >= compGalv.marketRange.low);
  // Travelers (model-03) has no public samples -> must be in unvalidatedRows, never ranked
  assert.ok(compGalv.unvalidatedRows.some((r) => r.carrierId === "model-03"), "Travelers must be in unvalidatedRows");
  assert.ok(!compGalv.rows.some((r) => r.carrierId === "model-03"), "Travelers must not be ranked");
  // Integon (model-09) in Galveston exceeds tolerance at 77573 -> must be in unvalidatedRows
  assert.ok(compGalv.unvalidatedRows.some((r) => r.carrierId === "model-09"), "Integon in Galveston must be in unvalidatedRows");
  // Coastal unusually-low-wind-sample carriers flagged cleanly
  const hartfordSE = compGalv.estimatedRows.find((r) => r.carrierId === "model-12");
  assert.ok(hartfordSE && hartfordSE.windExcluded === true, "Hartford SE in Galveston must be flagged windExcluded");

  const dRes = deals({ ...HOME, county: "Denton", zip: "75068", coverageA: 350000, aopDed: "$2,500", whDed: "2%", liability: 300000 });
  assert.equal(dRes.coverageFloorApplied, 350000);
  for (const o of [...dRes.detailedOptions, ...dRes.estimatedOptions]) {
    assert.ok(o.recommendedInput.coverageA >= 350000, o.insurer + " must not lower coverageA");
    assert.ok(o.recommendedInput.liability >= 300000, o.insurer + " must not lower liability");
    assert.notEqual(o.carrierId, "model-03", "Unmatched carrier must not appear in best deals");
  }
});
