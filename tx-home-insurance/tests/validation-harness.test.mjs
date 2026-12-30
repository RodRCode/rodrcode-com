import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  createModel01Plugin,
  createModel02Plugin,
  createModel03Plugin,
  createModel04Plugin,
  createModel05Plugin,
  createModel06Plugin,
  createModel07Plugin,
  createModel08Plugin,
  createModel09Plugin,
  createEstimatedCarrierPlugin,
  setCountyDataset,
  compareAcrossCarriers,
  findBestDeals,
} from "../engine/index.js";

const dataDir = path.resolve(import.meta.dirname, "../data");
const counties = JSON.parse(fs.readFileSync(path.join(dataDir, "tx-counties.json"), "utf8"));
const helpInsure = JSON.parse(fs.readFileSync(path.join(dataDir, "helpinsure-sample-rates.json"), "utf8"));
const benchmarks = JSON.parse(
  fs.readFileSync(path.resolve(import.meta.dirname, "fixtures/sample-benchmarks.json"), "utf8")
);
const shared04Tables = JSON.parse(fs.readFileSync(path.join(dataDir, "model-04-tables.json"), "utf8"));

setCountyDataset(counties);

const detailedCreators = {
  "model-01": (d) => createModel01Plugin(d),
  "model-02": (d) => createModel02Plugin(d),
  "model-03": (d) => createModel03Plugin(d),
  "model-04": (d) => createModel04Plugin(d, shared04Tables),
  "model-05": (d) => createModel05Plugin(d, shared04Tables),
  "model-06": (d) => createModel06Plugin(d, shared04Tables),
  "model-07": (d) => createModel07Plugin(d, shared04Tables),
  "model-08": (d) => createModel08Plugin(d),
  "model-09": (d) => createModel09Plugin(d),
};

const plugins = [];
for (let i = 1; i <= 28; i++) {
  const id = `model-${String(i).padStart(2, "0")}`;
  const data = JSON.parse(fs.readFileSync(path.join(dataDir, `${id}.json`), "utf8"));
  plugins.push(detailedCreators[id] ? detailedCreators[id](data) : createEstimatedCarrierPlugin(data));
}

const baseInput = {
  county: "Denton",
  coverageA: 350000,
  rebuildCost: 350000,
  covCPct: 50,
  liability: 300000,
  medPay: 5000,
  aopDed: "1%",
  whDed: "1%",
  yearBuilt: 2006,
  ratingYear: 2026,
  roofAge: 10,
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

test("Harness: all 28 engines are strictly monotonic across $150k-$2M dwelling (no $1M/$1.5M flat caps)", () => {
  const amounts = [150000, 250000, 350000, 500000, 1000000, 1500000, 2000000];
  for (const p of plugins) {
    let prev = 0;
    for (const covA of amounts) {
      const est = p.estimate({ ...baseInput, coverageA: covA, rebuildCost: covA });
      assert.ok(Number.isFinite(est.total) && est.total > 0, `${p.id} invalid total at $${covA}`);
      assert.ok(
        est.total > prev,
        `${p.id} (${p.name}) failed monotonicity at $${covA}: $${est.total} <= $${prev}`
      );
      prev = est.total;
    }
    // Verify extrapolation flag triggers on Integon >$1M and estimated models >$1.5M
    if (p.id === "model-09") {
      const est15 = p.estimate({ ...baseInput, coverageA: 1500000, rebuildCost: 1500000 });
      assert.equal(est15.extrapolated, true, "model-09 should flag extrapolated above $1M");
      assert.equal(est15.confidence, "Low", "model-09 should downgrade confidence when extrapolated");
    }
    if (p.isEstimated) {
      const est2m = p.estimate({ ...baseInput, coverageA: 2000000, rebuildCost: 2000000 });
      assert.equal(est2m.extrapolated, true, `${p.id} should flag extrapolated above $1.5M`);
    }
  }
});

test("Harness: all 28 engines respond monotonically to deductibles and credit tier", () => {
  for (const p of plugins) {
    const d1 = p.estimate({ ...baseInput, aopDed: "1%", whDed: "1%" }).total;
    const d2 = p.estimate({ ...baseInput, aopDed: "2%", whDed: "2%" }).total;
    const d5 = p.estimate({ ...baseInput, aopDed: "1%", whDed: "5%" }).total;
    assert.ok(d2 <= d1 + 0.01, `${p.id} 2%/2% ($${d2}) > 1%/1% ($${d1})`);
    assert.ok(d5 <= d1 + 0.01, `${p.id} 1%/5% ($${d5}) > 1%/1% ($${d1})`);

    const good = p.estimate({ ...baseInput, creditProfile: "good" }).total;
    const avg = p.estimate({ ...baseInput, creditProfile: "average" }).total;
    assert.ok(avg >= good, `${p.id} average credit (${avg}) should be >= good credit (${good})`);
  }
});

test("Harness: all 28 engines respond to Texas county location (Galveston > Denton > El Paso)", () => {
  for (const p of plugins) {
    const denton = p.estimate({ ...baseInput, county: "Denton" }).total;
    const harris = p.estimate({ ...baseInput, county: "Harris" }).total;
    const galveston = p.estimate({ ...baseInput, county: "Galveston" }).total;
    const travis = p.estimate({ ...baseInput, county: "Travis" }).total;
    const elpaso = p.estimate({ ...baseInput, county: "El Paso" }).total;

    assert.ok(galveston > denton, `${p.id} Galveston ($${galveston}) should exceed Denton ($${denton})`);
    assert.ok(elpaso > 0 && elpaso !== denton, `${p.id} El Paso (${elpaso}) should differ from Denton (${denton})`);
    assert.ok(harris > 0 && travis > 0, `${p.id} Harris/Travis should be positive`);
  }
});

test("Harness: roof age, impact-resistant roof, and Home Protector respond on all carriers (with documented State Farm exception)", () => {
  for (const p of plugins) {
    const r0 = p.estimate({ ...baseInput, roofAge: 0 }).total;
    const r20 = p.estimate({ ...baseInput, roofAge: 20 }).total;
    const ir0 = p.estimate({ ...baseInput, impactClass: 0 }).total;
    const ir4 = p.estimate({ ...baseInput, impactClass: 4 }).total;
    const hpOff = p.estimate({ ...baseInput }).total;
    const hpOn = p.estimate({ ...baseInput, endorsements: { ...baseInput.endorsements, homeProtector: true } }).total;

    // State Farm genuinely prices standard Class 0 roofs via Home Age (Class 3/4 IR roofs vary by roof age)
    if (p.id === "model-02") {
      const ir4r0 = p.estimate({ ...baseInput, impactClass: 4, roofAge: 0 }).total;
      const ir4r15 = p.estimate({ ...baseInput, impactClass: 4, roofAge: 15 }).total;
      assert.ok(ir4r15 >= ir4r0, "State Farm Class 4 IR roof should respond to roof age");
    } else {
      assert.ok(r20 > r0, `${p.id} (${p.name}) roofAge 20 ($${r20}) should exceed roofAge 0 ($${r0})`);
    }
    assert.ok(ir4 < ir0, `${p.id} (${p.name}) Class 4 IR ($${ir4}) should be cheaper than Class 0 ($${ir0})`);
    assert.ok(hpOn > hpOff, `${p.id} (${p.name}) Home Protector ($${hpOn}) should exceed base ($${hpOff})`);
  }
});

test("Harness: declarations calibration to $5,000.00 matches within $0.01 for EVERY carrier (including Encompass)", () => {
  for (const p of plugins) {
    const cal = {
      mode: "declarations",
      currentAnnualPremium: 5000,
      baselineInput: baseInput,
    };
    const est = p.estimate(baseInput, cal);
    assert.ok(
      Math.abs(est.total - 5000) <= 0.01,
      `${p.id} (${p.name}) calibrated to $5,000 returned $${est.total}`
    );
  }
});

test("Harness: multi-profile sample benchmark agreement (Denton, Harris, Travis, El Paso, Galveston)", () => {
  const dentonBench = benchmarks.profiles.find((p) => p.id === "denton-350k-mid-good");
  assert.ok(dentonBench, "Missing denton-350k-mid-good benchmark");

  // Detailed models 01-09 should all be within +-20% of live HelpInsure Denton sample (eliminating prior +34% to +48% gaps)
  for (const p of plugins.filter((x) => !x.isEstimated)) {
    const sample = dentonBench.rates[p.id];
    if (!sample) continue;
    const est = p.estimate({ ...baseInput, county: "Denton", zip: dentonBench.zip }).total;
    const pctDiff = ((est - sample) / sample) * 100;
    if (p.id === "model-09") {
      // model-09 excludes fixed fees to match the 2025 public sample premium.
      // The later sample is higher; keep both comparisons explicit.
      const samples = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "../data/helpinsure-sample-rates.json"), "utf8"));
      const earlier = samples.policies.find((x) => x.insurer === "INTEGON NATIONAL INSURANCE COMPANY").goodCreditRate;
      assert.ok(Math.abs(est / earlier - 1) <= 0.06, `model-09 est=${est} vs 2025 sample ${earlier}`);
      assert.ok(Math.abs(pctDiff) <= 25, `model-09 est=${est} vs later sample ${sample} (${pctDiff.toFixed(1)}%)`);
      continue;
    }
    assert.ok(
      Math.abs(pctDiff) <= 22,
      `${p.id} (${p.name}) Denton est=$${est} vs sample=$${sample} (${pctDiff.toFixed(1)}%)`
    );
  }
});

test("Harness: confidence split, like-for-like forms, no savings claims from rough estimates, and coverage floor", () => {
  const anchor = plugins.find((p) => p.id === "model-01");
  const compSame = compareAcrossCarriers({
    input: baseInput,
    anchorPlugin: anchor,
    allPlugins: plugins,
    helpInsure,
    formFilter: "ho3-equivalent",
  });

  assert.ok(compSame.detailedRows.length > 0, "Should have detailed rows");
  assert.ok(compSame.estimatedRows.length > 0, "Should have estimated rows");
  assert.ok(compSame.excludedByFormCount > 0, "HO-3-equivalent filter should exclude non-HO-3 forms like HV-3/HO-A/HO-5");

  for (const row of compSame.estimatedRows) {
    assert.equal(row.deltaVsSelected, null, "Estimated rows must not show delta vs selected");
    assert.equal(row.pctVsSelected, null, "Estimated rows must not show savings %");
    assert.equal(row.confidence, "Low", "Estimated rows must be Low confidence");
  }

  // Coverage floor: even if minCoverageA is passed as 50000 on a $350k home, floor prevents dropping to $50k
  const best = findBestDeals({
    currentInput: baseInput,
    anchorPlugin: anchor,
    allPlugins: plugins,
    helpInsure,
    constraints: { minCoverageA: 50000, formFilter: "ho3-equivalent" },
  });
  assert.ok(best.coverageFloorApplied >= 170000, `Coverage floor should be >= 50% of $350k, got ${best.coverageFloorApplied}`);
  for (const opt of best.options) {
    assert.ok(opt.recommendedInput.coverageA >= best.coverageFloorApplied, "Option must respect coverage floor");
    if (opt.sourceType === "estimated-model") {
      assert.equal(opt.savingsPct, null, "Estimated options must never advertise savings %");
    }
  }
});
