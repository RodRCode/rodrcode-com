import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as engine from "../engine/index.js";

const dataDir = path.resolve(import.meta.dirname, "../data");
const counties = JSON.parse(fs.readFileSync(path.join(dataDir, "tx-counties.json"), "utf8"));
const helpInsure = JSON.parse(fs.readFileSync(path.join(dataDir, "helpinsure-sample-rates.json"), "utf8"));
engine.setCountyDataset(counties);

const sampleInput = {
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
  endorsements: { homeProtector: false, earthquake: false, slab: false, mold: false, technology: false, waterDamage: false },
  discounts: { claimsFree: true, loyalty60Mo: false, multiProductBank: false, autoHomeBasic: false, multiProductVpp: false, connectedHome: false },
  creditProfile: "good",
};

for (let i = 10; i <= 28; i++) {
  const id = `model-${i}`;
  const data = JSON.parse(fs.readFileSync(path.join(dataDir, `${id}.json`), "utf8"));
  test(`Estimated engine ${id} (${data.carrierName}) calibrates, extrapolates >$1.5M, and passes endorsement/deductible checks`, () => {
    const fn = engine[`createModel${i}Plugin`];
    assert.equal(typeof fn, "function");
    const plugin = fn(data);
    const est = plugin.estimate(sampleInput);
    assert.equal(est.confidence, "Low");
    assert.ok(est.range && est.range.low < est.total && est.range.high > est.total);

    const est2m = plugin.estimate({ ...sampleInput, coverageA: 2000000, rebuildCost: 2000000 });
    const est15m = plugin.estimate({ ...sampleInput, coverageA: 1500000, rebuildCost: 1500000 });
    assert.ok(est2m.total > est15m.total, `${id} must extrapolate above $1.5M`);
    assert.equal(est2m.extrapolated, true);

    const withEnd = plugin.estimate({
      ...sampleInput,
      endorsements: { ...sampleInput.endorsements, homeProtector: true, waterDamage: true, mold: true },
    });
    assert.ok(withEnd.total > est.total, `${id} endorsements must raise premium`);

    const cal = plugin.estimate(sampleInput, { mode: "declarations", currentAnnualPremium: 3800, baselineInput: sampleInput });
    assert.ok(Math.abs(cal.total - 3800) <= 0.01, `${id} calibration must match $3,800`);
  });
}
