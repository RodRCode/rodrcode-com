import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createModel04Plugin, CarrierRegistry, interpolateDeductible, getItvFactor } from "../engine/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const data = JSON.parse(fs.readFileSync(path.join(__dirname, "../data/model-04.json"), "utf8"));
const plugin = createModel04Plugin(data);

const GENERIC_TX_HOME = {
  coverageA: 400000,
  rebuildCost: 400000,
  otherStructuresPct: 10,
  covCPct: 50,
  lossOfUsePct: 20,
  liability: 300000,
  medPay: 5000,
  aopDed: "1%",
  whDed: "2%",
  yearBuilt: 2010,
  ratingYear: 2026,
  roofAge: 8,
  impactClass: 0,
  endorsements: {
    homeProtector: true,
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
};

test("CarrierRegistry registers and runs model-04 TX HO-3 plugin", () => {
  const registry = new CarrierRegistry();
  registry.register(plugin);
  assert.equal(registry.list().length, 1);
  const results = registry.estimateAll(GENERIC_TX_HOME);
  assert.equal(results.length, 1);
  assert.equal(results[0].carrierId, "model-04");
  assert.equal(results[0].mode, "uncalibrated_range");
  assert.ok(results[0].range);
  assert.ok(results[0].range.low < results[0].range.typical);
  assert.ok(results[0].range.typical < results[0].range.high);
});

test("Total equals exact sum of line items to the cent", () => {
  const est = plugin.estimate(GENERIC_TX_HOME);
  const perilSum = Math.round(Object.values(est.perils).reduce((a, b) => a + b, 0) * 100) / 100;
  assert.equal(est.sec12ExFee, perilSum);
  assert.equal(est.sec12Total, Math.round((perilSum + est.expenseFee) * 100) / 100);
  const endSum = Math.round(Object.values(est.endorsements).reduce((a, b) => a + b, 0) * 100) / 100;
  assert.equal(est.endorsementsTotal, endSum);
  const surSum = Math.round((est.surcharges.fairPlan + est.surcharges.vff) * 100) / 100;
  assert.equal(est.surcharges.total, surSum);
  assert.equal(est.total, Math.round((est.sec12Total + est.endorsementsTotal + est.surcharges.total) * 100) / 100);
});

test("Property check: higher wind/hail deductible never raises premium", () => {
  // Ordered by actual dollar deductible at $400,000 Coverage A ($2k, $4k, $5k, $8k, $10k, $12k, $20k)
  const order = ["$2,000", "1%", "$5,000", "2%", "$10,000", "3%", "5%"];
  const totals = order.map((whDed) => plugin.estimate({ ...GENERIC_TX_HOME, whDed }).total);
  for (let i = 1; i < totals.length; i++) {
    assert.ok(totals[i] <= totals[i - 1], `Expected ${order[i]} (${totals[i]}) <= ${order[i - 1]} (${totals[i - 1]})`);
  }
});

test("Property check: higher impact roof class never raises premium", () => {
  const totals = [0, 1, 2, 3, 4].map((impactClass) =>
    plugin.estimate({ ...GENERIC_TX_HOME, impactClass }).total
  );
  for (let i = 1; i < totals.length; i++) {
    assert.ok(totals[i] <= totals[i - 1], `Expected Class ${i} (${totals[i]}) <= Class ${i - 1} (${totals[i - 1]})`);
  }
});

test("Property check: adding endorsements never lowers premium", () => {
  const base = plugin.estimate(GENERIC_TX_HOME).total;
  for (const key of ["earthquake", "slab", "mold", "technology", "waterDamage"]) {
    const withEnd = plugin.estimate({
      ...GENERIC_TX_HOME,
      endorsements: { ...GENERIC_TX_HOME.endorsements, [key]: true },
    }).total;
    assert.ok(withEnd > base, `Expected adding ${key} (${withEnd}) > base (${base})`);
  }
});

test("Declarations calibration reproduces entered current premium within $0.05", () => {
  const target = 4250.00;
  const cal = {
    mode: "declarations",
    currentAnnualPremium: target,
    baselineInput: GENERIC_TX_HOME,
  };
  const atBase = plugin.estimate(GENERIC_TX_HOME, cal);
  assert.equal(atBase.mode, "calibrated_declarations");
  assert.ok(Math.abs(atBase.total - target) <= 0.05, `Expected ${atBase.total} within $0.05 of ${target}`);

  const higherDed = plugin.estimate({ ...GENERIC_TX_HOME, whDed: "3%" }, cal);
  assert.ok(higherDed.total < atBase.total);
  assert.ok(higherDed.deltaVsBaseline < 0);
});

test("Linear interpolation & ITV clamping", () => {
  const f400 = interpolateDeductible(data.tables.amtInsDeductible, "Fire", 400000, "1%");
  const f450 = interpolateDeductible(data.tables.amtInsDeductible, "Fire", 450000, "1%");
  const f425 = interpolateDeductible(data.tables.amtInsDeductible, "Fire", 425000, "1%");
  assert.ok(Math.abs(f425 - (f400 + f450) / 2) < 1e-9);

  const itvLow = getItvFactor(data.tables.itvFactors, 200000, 400000);
  assert.equal(itvLow.factor, 1.0);
  const itvFull = getItvFactor(data.tables.itvFactors, 400000, 400000);
  assert.equal(itvFull.factor, 0.95);
});
