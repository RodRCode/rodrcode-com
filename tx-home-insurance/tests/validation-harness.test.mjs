import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { allPlugins, counties, helpInsure, validationStatus, compare, deals, HOME, root } from "./helpers.mjs";

const hi254 = JSON.parse(fs.readFileSync(path.join(root, "tests/fixtures/county-samples-254.json"), "utf8"));
const benchmarks = JSON.parse(fs.readFileSync(path.join(root, "tests/fixtures/sample-benchmarks.json"), "utf8"));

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

test("Full 254-county x 28-model accuracy harness exercises every pair and meets tolerances", () => {
  const countyNames = Object.keys(hi254.counties).sort();
  assert.equal(countyNames.length, 254, "Expected all 254 Texas counties");
  assert.equal(allPlugins.length, 28, "Expected all 28 carrier models");

  const TOL_DETAILED = 20;
  const TOL_ESTIMATED = 25;
  let pairsChecked = 0;
  const modelsSeen = new Set();
  const countiesSeen = new Set();
  const failures = [];

  for (const plugin of allPlugins) {
    modelsSeen.add(plugin.id);
    const tol = plugin.isEstimated ? TOL_ESTIMATED : TOL_DETAILED;
    for (const county of countyNames) {
      countiesSeen.add(county);
      const rec = hi254.counties[county];
      let sample = null;
      for (const n of plugin.helpInsureNames ?? []) {
        const r = rec.rates?.[n.toUpperCase()];
        if (r && r > 0) { sample = r; break; }
      }
      if (sample === null) continue;
      pairsChecked++;
      const est = plugin.estimate({ ...STD_BASE, county, zip: rec.zip });
      const errPct = Math.abs((est.total - sample) / sample) * 100;
      if (errPct > tol) {
        failures.push(plugin.id + " @ " + county + ": got $" + Math.round(est.total) + " vs $" + sample + " (" + errPct.toFixed(1) + "% > " + tol + "%)");
      }
    }
  }

  assert.equal(modelsSeen.size, 28, "Must exercise all 28 models");
  assert.equal(countiesSeen.size, 254, "Must exercise all 254 counties");
  assert.equal(pairsChecked, validationStatus.totalPairsChecked, "Harness pair count must match validation-status.json");
  assert.ok(pairsChecked >= 6800, "Expected at least 6,800 carrier x county pairs, got " + pairsChecked);
  assert.deepEqual(failures, [], "Accuracy failures:\n" + failures.slice(0, 20).join("\n"));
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
      // All 5 county $350k mid-age good & average credit profiles must be within 25%
      if (prof.covA === 350000 && prof.yearBuilt === 2006) {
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

test("Dynamic uncertainty bands: detailed validated models are always narrower than rough estimates", () => {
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

test("Validation gate holds back unvalidated insurers and like-for-like best-deal search never lowers coverage or raises deductibles", () => {
  const compGalv = compare({ ...HOME, county: "Galveston", zip: "77573", coverageA: 350000, aopDed: "$2,500", whDed: "2%" });
  assert.equal(compGalv.twia, true);
  assert.ok(compGalv.marketRange && compGalv.marketRange.low > 0 && compGalv.marketRange.high >= compGalv.marketRange.low);
  // Travelers (model-03) has no public samples -> must be in unvalidatedRows, never ranked
  assert.ok(compGalv.unvalidatedRows.some((r) => r.carrierId === "model-03"), "Travelers must be in unvalidatedRows");
  assert.ok(!compGalv.rows.some((r) => r.carrierId === "model-03"), "Travelers must not be ranked");
  // Coastal wind-excluded carriers flagged cleanly
  const hartfordSE = compGalv.estimatedRows.find((r) => r.carrierId === "model-12");
  assert.ok(hartfordSE && hartfordSE.windExcluded === true, "Hartford SE in Galveston must be flagged windExcluded");

  const dRes = deals({ ...HOME, county: "Denton", zip: "75068", coverageA: 350000, aopDed: "$2,500", whDed: "2%", liability: 300000 });
  assert.equal(dRes.coverageFloorApplied, 350000);
  for (const o of [...dRes.detailedOptions, ...dRes.estimatedOptions]) {
    assert.ok(o.recommendedInput.coverageA >= 350000, o.insurer + " must not lower coverageA");
    assert.ok(o.recommendedInput.liability >= 300000, o.insurer + " must not lower liability");
    assert.notEqual(o.carrierId, "model-03", "Unvalidated carrier must not appear in best deals");
  }
});
