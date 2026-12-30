import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { CarrierRegistry, interpolateCurve, computeItvKey, deductibleToDollars, createModel01Plugin } from "../engine/index.js";
import { root, HOME, allPlugins, carrier, carrierData, compare, deals, sharedTables, helpInsure } from "./helpers.mjs";

const __dirname = path.join(root, "tests");
const plugin = carrier("model-04");

test("CarrierRegistry registers and runs model-04 TX HO-3 plugin", () => {
  const registry = new CarrierRegistry();
  registry.register(plugin);
  assert.equal(registry.list().length, 1);
  const results = registry.estimateAll(HOME);
  assert.equal(results.length, 1);
  assert.equal(results[0].carrierId, "model-04");
  assert.equal(results[0].mode, "uncalibrated_range");
  assert.ok(results[0].range);
  assert.ok(results[0].range.low < results[0].range.typical);
  assert.ok(results[0].range.typical < results[0].range.high);
});

test("Total equals exact sum of line items to the cent", () => {
  const est = plugin.estimate(HOME);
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
  const totals = order.map((whDed) => plugin.estimate({ ...HOME, whDed }).total);
  for (let i = 1; i < totals.length; i++) {
    assert.ok(totals[i] <= totals[i - 1], `Expected ${order[i]} (${totals[i]}) <= ${order[i - 1]} (${totals[i - 1]})`);
  }
});

test("Property check: higher impact roof class never raises premium", () => {
  const totals = [0, 1, 2, 3, 4].map((impactClass) =>
    plugin.estimate({ ...HOME, impactClass }).total
  );
  for (let i = 1; i < totals.length; i++) {
    assert.ok(totals[i] <= totals[i - 1], `Expected Class ${i} (${totals[i]}) <= Class ${i - 1} (${totals[i - 1]})`);
  }
});

test("Property check: adding endorsements never lowers premium", () => {
  const base = plugin.estimate(HOME).total;
  for (const key of ["earthquake", "slab", "mold", "technology", "waterDamage"]) {
    const withEnd = plugin.estimate({
      ...HOME,
      endorsements: { ...HOME.endorsements, [key]: true },
    }).total;
    assert.ok(withEnd > base, `Expected adding ${key} (${withEnd}) > base (${base})`);
  }
});

test("Declarations calibration reproduces entered current premium within $0.05", () => {
  const target = 4250.00;
  const cal = {
    mode: "declarations",
    currentAnnualPremium: target,
    baselineInput: HOME,
  };
  const atBase = plugin.estimate(HOME, cal);
  assert.equal(atBase.mode, "calibrated_declarations");
  assert.ok(Math.abs(atBase.total - target) <= 0.05, `Expected ${atBase.total} within $0.05 of ${target}`);

  const higherDed = plugin.estimate({ ...HOME, whDed: "3%" }, cal);
  assert.ok(higherDed.total < atBase.total);
  assert.ok(higherDed.deltaVsBaseline < 0);
});

test("Linear interpolation & ITV clamping", () => {
  const curve = sharedTables.amtInsDeductible.Fire["1%"];
  const f400 = interpolateCurve(curve, 400000).value;
  const f450 = interpolateCurve(curve, 450000).value;
  const f425 = interpolateCurve(curve, 425000).value;
  assert.ok(Math.abs(f425 - (f400 + f450) / 2) < 1e-9);

  assert.equal(computeItvKey(200000, 400000), "79");
  assert.equal(computeItvKey(100000, 400000), "79");
  assert.equal(computeItvKey(600000, 400000), "120");
  assert.equal(computeItvKey(400000, 400000), "100");
  const lower = plugin.estimate({ ...HOME, coverageA: 200000, rebuildCost: 800000 });
  const boundary = plugin.estimate({ ...HOME, coverageA: 200000, rebuildCost: 250000 });
  assert.equal(lower.perils.Fire, boundary.perils.Fire, "ITV factor is clamped below 80%");
  assert.equal(sharedTables.itvFactors["100"], 0.95);
  const low = plugin.estimate({ ...HOME, coverageA: 200000, rebuildCost: 400000 });
  const full = plugin.estimate({ ...HOME, coverageA: 200000, rebuildCost: 200000 });
  assert.equal(low.inputs.itvPct, 50);
  assert.equal(full.inputs.itvPct, 100);
  assert.ok(Math.abs(low.perils.Fire / full.perils.Fire - 1 / 0.95) < 0.001);
});

test("Cross-carrier comparison sorts each confidence group and badges model-04 as detailed-model", () => {
  const res = compare(HOME, allPlugins, { anchor: plugin, creditProfile: "good" });
  assert.equal(res.rows.length, 28);
  assert.equal(res.detailedRows.length, 9);
  assert.equal(res.estimatedRows.length, 19);
  for (const group of [res.detailedRows, res.estimatedRows]) {
    for (let i = 0; i < group.length; i++) {
      assert.equal(group[i].rank, i + 1);
      if (i > 0) assert.ok(group[i].estimatedAnnual >= group[i - 1].estimatedAnnual);
    }
  }
  const row04 = res.rows.find((r) => r.carrierId === "model-04");
  assert.equal(row04.sourceType, "detailed-model");
  assert.equal(row04.confidence, "Medium");
  assert.equal(row04.estimatedAnnual, res.anchorEstimate);
  assert.equal(row04.deltaVsSelected, 0);

  const sfRow = res.rows.find((r) => r.carrierId === "model-02");
  assert.equal(sfRow.sourceType, "detailed-model");
  assert.equal(sfRow.estimatedAnnual, sfPlugin.estimate({ ...HOME, creditProfile: "good" }).total);

  for (const row of res.estimatedRows) {
    const p = carrier(row.carrierId);
    assert.equal(row.sourceType, "estimated-model");
    assert.equal(row.confidence, "Low");
    assert.equal(row.estimatedAnnual, p.estimate({ ...HOME, creditProfile: "good" }).total);
    assert.equal(row.deltaVsSelected, null);
    assert.ok(row.range.low < row.estimatedAnnual && row.estimatedAnnual < row.range.high);
  }

  const avg = compare(HOME, allPlugins, { anchor: plugin, creditProfile: "average" });
  for (const row of res.rows) {
    const avgRow = avg.rows.find((r) => r.carrierId === row.carrierId);
    const sample = carrierData(row.carrierId);
      if (sample.creditFactors && sample.creditFactors.average === sample.creditFactors.good) {
        // This carrier's public sample rates are identical for Good and Average credit.
        assert.equal(avgRow.estimatedAnnual, row.estimatedAnnual, row.carrierId);
      } else {
        assert.ok(avgRow.estimatedAnnual > row.estimatedAnnual, row.carrierId);
      }
  }
});

test("Cross-carrier comparison upgrades detailed-model confidence to High when calibrated and filters military-only", async () => {
  const cal = { mode: "declarations", currentAnnualPremium: 4500, baselineInput: HOME };
  const res = compare(HOME, allPlugins, { anchor: plugin, calibration: cal, creditProfile: "good" });
  const row = res.rows.find((r) => r.carrierId === "model-04");
  assert.equal(row.confidence, "High");
  assert.ok(Math.abs(row.estimatedAnnual - 4500) <= 0.05);
  assert.equal(res.rows.find((r) => r.carrierId === "model-02").confidence, "Medium");

  const restricted = res.rows.filter((r) => r.isMilitaryOnly);
  assert.ok(restricted.length > 0);
  const filtered = deals(HOME, allPlugins, { includeMilitaryOnly: false }, { anchor: plugin });
  assert.ok([...filtered.detailedOptions, ...filtered.estimatedOptions].every((o) => !o.isMilitaryOnly));
});

test("Lowest-price search strictly enforces coverage, deductible, and endorsement constraints", () => {
  const constraints = {
    minCoverageA: 420000,
    minCovCPct: 50,
    minLiability: 500000,
    maxAopDedDollars: deductibleToDollars("1%", 420000),
    maxWhDedDollars: deductibleToDollars("2%", 420000),
    requiredEndorsements: { homeProtector: true, slab: true, waterDamage: true },
    includeMilitaryOnly: true,
    includeCallOnlyDeductibles: false,
    creditProfile: "good",
    topN: 28,
  };
  const res = deals(HOME, allPlugins, constraints, { anchor: plugin });
  assert.equal(res.detailedOptions.length + res.estimatedOptions.length, 28);
  assert.ok(res.bestDetailedModel);
  assert.equal(res.bestDetailedModel.sourceType, "detailed-model");
  assert.ok(res.candidatesEvaluated > 0);
  for (const group of [res.detailedOptions, res.estimatedOptions]) {
    for (let i = 0; i < group.length; i++) {
      const opt = group[i];
      if (i > 0) assert.ok(opt.estimatedAnnual >= group[i - 1].estimatedAnnual);
      assert.ok(opt.recommendedInput.coverageA >= constraints.minCoverageA);
      assert.ok(opt.recommendedInput.covCPct >= constraints.minCovCPct);
      assert.ok(opt.recommendedInput.liability >= constraints.minLiability);
      assert.ok(deductibleToDollars(opt.recommendedInput.aopDed, opt.recommendedInput.coverageA) <= constraints.maxAopDedDollars + 1);
      assert.ok(deductibleToDollars(opt.recommendedInput.whDed, opt.recommendedInput.coverageA) <= constraints.maxWhDedDollars + 1);
      assert.equal(opt.recommendedInput.endorsements.homeProtector, true);
      assert.equal(opt.recommendedInput.endorsements.slab, true);
      assert.equal(opt.recommendedInput.endorsements.waterDamage, true);
      assert.equal(opt.recommendedInput.endorsements.earthquake, false);
      assert.equal(opt.callOnlyDeductible, false);
      assert.ok(opt.tradeoffs.length > 0);
    }
  }
});

test("Lowest-price search records deductible trade-offs and preserves existing endorsements", () => {
  const tightHome = {
    ...HOME,
    aopDed: "$1,000",
    whDed: "$2,000",
    endorsements: { ...HOME.endorsements, earthquake: true },
  };
  const res = deals(tightHome, [plugin], {
    minCoverageA: 400000,
    minCovCPct: 35,
    minLiability: 300000,
    maxAopDedDollars: 8000,
    maxWhDedDollars: 20000,
    requiredEndorsements: { homeProtector: false },
  });
  const opt = res.bestDetailedModel;
  assert.ok(opt.estimatedAnnual < res.currentEstimate);
  assert.notEqual(opt.recommendedInput.whDed, tightHome.whDed);
  assert.ok(opt.tradeoffs.includes("Wind/Hail deductible: " + opt.recommendedInput.whDed));
  assert.equal(opt.recommendedInput.endorsements.earthquake, true);
  assert.equal(opt.recommendedInput.endorsements.homeProtector, false);
  assert.ok(opt.recommendedInput.coverageA >= 400000);
});

// --- State Farm Lloyds (HW-2143) Model Plugin Tests ---


const sfData = carrierData("model-02");
const sfPlugin = carrier("model-02");


test("State Farm plugin registers alongside model-04 and returns valid uncalibrated range", () => {
  const registry = new CarrierRegistry();
  registry.register(plugin);
  registry.register(sfPlugin);
  assert.equal(registry.list().length, 2);
  const est = sfPlugin.estimate(HOME);
  assert.equal(est.carrierId, "model-02");
  assert.equal(est.form, "HW-2143");
  assert.equal(est.mode, "uncalibrated_range");
  assert.ok(est.range);
  assert.ok(est.range.low < est.range.typical);
  assert.ok(est.range.typical < est.range.high);
  assert.equal(est.sources.length, 1);
  assert.equal(est.sources[0].id, "TX-PUBLIC");
});

test("State Farm total equals exact sum of perils + endorsements + surcharges to the cent", () => {
  const est = sfPlugin.estimate(HOME);
  const perilSum = Math.round(Object.values(est.perils).reduce((a, b) => a + b, 0) * 100) / 100;
  assert.equal(est.sec12ExFee, perilSum);
  assert.equal(est.sec12Total, perilSum);
  const endSum = Math.round(Object.values(est.endorsements).reduce((a, b) => a + b, 0) * 100) / 100;
  assert.equal(est.endorsementsTotal, endSum);
  const surSum = Math.round((est.surcharges.fairPlan + est.surcharges.vff) * 100) / 100;
  assert.equal(est.surcharges.total, surSum);
  assert.equal(est.total, Math.round((est.sec12Total + est.endorsementsTotal + est.surcharges.total) * 100) / 100);
});

test("State Farm property checks: higher deductibles, impact roof, newer home, and discounts reduce premium", () => {
  const base = sfPlugin.estimate(HOME).total;

  // Higher AOP deductible never raises premium
  const aop2 = sfPlugin.estimate({ ...HOME, aopDed: "2%" }).total;
  const aop5 = sfPlugin.estimate({ ...HOME, aopDed: "5%" }).total;
  assert.ok(aop2 < base && aop5 < aop2, `Expected aop5 (${aop5}) < aop2 (${aop2}) < base (${base})`);

  // Higher Wind/Hail deductible never raises premium
  const wh1 = sfPlugin.estimate({ ...HOME, whDed: "1%" }).total;
  const wh3 = sfPlugin.estimate({ ...HOME, whDed: "3%" }).total;
  const wh5 = sfPlugin.estimate({ ...HOME, whDed: "5%" }).total;
  assert.ok(wh5 < wh3 && wh3 < base && base < wh1, `Expected wh5 < wh3 < wh2 < wh1`);

  // Impact-resistant Class 3 & Class 4 roofs save money; new Class 4 saves more than 8-yr Class 4
  const c3 = sfPlugin.estimate({ ...HOME, impactClass: 3 }).total;
  const c4Age8 = sfPlugin.estimate({ ...HOME, impactClass: 4, roofAge: 8 }).total;
  const c4Age0 = sfPlugin.estimate({ ...HOME, impactClass: 4, roofAge: 0 }).total;
  assert.ok(c4Age0 < c4Age8 && c4Age8 < c3 && c3 < base);

  // Newer home (Utilities Rating Plan) saves vs 16+ yr old home
  const newer = sfPlugin.estimate({ ...HOME, yearBuilt: 2022 }).total;
  assert.ok(newer < base);

  // Home/Auto (-30%/-25%) and Loyal Customer (60-71 mo) discounts reduce premium
  const withAuto = sfPlugin.estimate({
    ...HOME,
    discounts: { ...HOME.discounts, autoHomeBasic: true },
  }).total;
  const withLoyalty = sfPlugin.estimate({
    ...HOME,
    discounts: { ...HOME.discounts, loyalty60Mo: true },
  }).total;
  assert.ok(withAuto < base * 0.78);
  assert.ok(withLoyalty < base);
});

test("State Farm declarations calibration reproduces entered premium within $0.05", () => {
  const target = 6250.00;
  const cal = {
    mode: "declarations",
    currentAnnualPremium: target,
    baselineInput: HOME,
  };
  const est = sfPlugin.estimate(HOME, cal);
  assert.equal(est.mode, "calibrated_declarations");
  assert.ok(Math.abs(est.total - target) <= 0.05, `Expected ${est.total} within $0.05 of ${target}`);
});

test("State Farm HelpInsure $350k Denton profile sanity check and cross-carrier/best-deal upgrade", () => {
  // HelpInsure profile: $350k Brick Veneer, 16+ yrs old, 0 claims, 1% AOP / 1% WH, 75% Cov B
  const hiProfile = {
    ...HOME,
    coverageA: 350000,
    rebuildCost: 350000,
    covCPct: 75,
    liability: 300000,
    medPay: 1000,
    aopDed: "1%",
    whDed: "1%",
    yearBuilt: 2005,
    endorsements: { homeProtector: false, earthquake: false, slab: false, mold: false, technology: false, waterDamage: false },
  };
  const sfHiEst = sfPlugin.estimate(hiProfile);
  // HelpInsure 2025-06-01 State Farm Lloyds sample: $5,163 good / $5,851 avg (+4.1% 2026-09-01 = ~$5,375 / ~$6,091)
  assert.ok(sfHiEst.total >= 5000 && sfHiEst.total <= 6800, `Unexpected HelpInsure sanity estimate: ${sfHiEst.total}`);

  // Cross-carrier & Best-deal upgrade STATE FARM LLOYDS to Detailed model (Medium)
  const registry = new CarrierRegistry();
  registry.register(plugin);
  registry.register(sfPlugin);
  const cc = compare(HOME, registry.list(), { creditProfile: "good" });
  const sfRow = cc.rows.find((r) => r.carrierId === "model-02");
  assert.ok(sfRow);
  assert.equal(sfRow.sourceType, "detailed-model");
  assert.equal(sfRow.confidence, "Medium");
  assert.equal(sfRow.carrierId, "model-02");

  const bd = deals(HOME, registry.list(), {
    minCoverageA: 400000,
    minCovCPct: 50,
    minLiability: 300000,
    maxAopDedDollars: deductibleToDollars("2%", 400000),
    maxWhDedDollars: deductibleToDollars("3%", 400000),
    requiredEndorsements: { homeProtector: true },
    includeMilitaryOnly: true,
    includeCallOnlyDeductibles: true,
    creditProfile: "good",
    topN: 29,
  });
  const sfDeal = bd.options.find((o) => o.insurer === carrier("model-02").name);
  assert.ok(sfDeal);
  assert.equal(sfDeal.sourceType, "detailed-model");
  assert.equal(sfDeal.carrierId, "model-02");
});

test("State Farm TX-PUBLIC exact Personal Liability factors and per-peril Wind/Hail deductible curves", () => {
  const base1pct = sfPlugin.estimate({ ...HOME, whDed: "1%", liability: 300000, medPay: 1000 });
  const wh5pct = sfPlugin.estimate({ ...HOME, whDed: "5%", liability: 300000, medPay: 1000 });

  // Exact TX-PUBLIC pp. 38-39 ratios at 5% vs 1%
  assert.ok(Math.abs(wh5pct.perils.Wind / base1pct.perils.Wind - 0.555) < 0.002);
  assert.ok(Math.abs(wh5pct.perils.Hail / base1pct.perils.Hail - 0.428) < 0.002);
  assert.ok(Math.abs(wh5pct.perils.Hurricane / base1pct.perils.Hurricane - 0.64) < 0.002);

  // Exact TX-PUBLIC p. 37 Personal Liability factors on SectionII peril
  const liab500 = sfPlugin.estimate({ ...HOME, whDed: "1%", liability: 500000, medPay: 1000 });
  const liab1m = sfPlugin.estimate({ ...HOME, whDed: "1%", liability: 1000000, medPay: 1000 });
  assert.ok(Math.abs(liab500.perils.SectionII / base1pct.perils.SectionII - 1.98 / 1.61) < 0.005);
  assert.ok(Math.abs(liab1m.perils.SectionII / base1pct.perils.SectionII - 2.61 / 1.61) < 0.005);

  // No interim Wind/Hail warning or Liability warning in assumedVariables for percentage WH & $1k MedPay
  const joined = wh5pct.assumedVariables.join(" | ");
  assert.ok(!/interim/i.test(joined), "Should not flag Wind/Hail as interim");
  assert.ok(!/Liability|Medical Payments/i.test(joined), "Should not flag Liability or $1k MedPay");
});

const libData = carrierData("model-01");
const libPlugin = carrier("model-01");

test("Liberty Mutual plugin registers, computes valid range, and sums line items to the cent", () => {
  const registry = new CarrierRegistry();
  registry.register(plugin);
  registry.register(sfPlugin);
  registry.register(libPlugin);
  assert.equal(registry.get("model-01")?.id, "model-01");

  const est = libPlugin.estimate(HOME);
  assert.equal(est.mode, "uncalibrated_range");
  assert.ok(est.range && est.range.low < est.total && est.total < est.range.high);
  assert.ok(est.total > 2500 && est.total < 9000, `Unexpected Liberty Mutual estimate: ${est.total}`);

  const sumPerils = Object.values(est.perils).reduce((a, b) => a + b, 0);
  const sumEnd = Object.values(est.endorsements).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sumPerils - est.sec12Total) < 0.02);
  assert.ok(Math.abs(sumEnd - est.endorsementsTotal) < 0.02);
  assert.ok(Math.abs(est.sec12Total + est.endorsementsTotal + est.surcharges.total - est.total) < 0.02);
});

test("Liberty Mutual property checks: higher deductibles, impact roof, newer roof, and auto bundle reduce premium", () => {
  const base = libPlugin.estimate({ ...HOME, whDed: "1%", impactClass: 0, roofAge: 12 });
  const wh2 = libPlugin.estimate({ ...HOME, whDed: "2%", impactClass: 0, roofAge: 12 });
  const wh5 = libPlugin.estimate({ ...HOME, whDed: "5%", impactClass: 0, roofAge: 12 });
  assert.ok(wh2.total < base.total, "2% WH should be cheaper than 1% WH");
  assert.ok(wh5.total < wh2.total, "5% WH should be cheaper than 2% WH");

  const ir4 = libPlugin.estimate({ ...HOME, whDed: "1%", impactClass: 4, roofAge: 12 });
  assert.ok(ir4.total < base.total, "Class 4 impact roof should lower Hail peril");

  const newRoof = libPlugin.estimate({ ...HOME, whDed: "1%", impactClass: 0, roofAge: 2 });
  assert.ok(newRoof.total < base.total, "Newer roof should lower premium");

  const noAuto = libPlugin.estimate({
    ...HOME,
    discounts: { ...HOME.discounts, autoHomeBasic: false },
  });
  const withAuto = libPlugin.estimate({
    ...HOME,
    discounts: { ...HOME.discounts, autoHomeBasic: true },
  });
  assert.ok(withAuto.total < noAuto.total, "Auto+home bundle should lower premium");
});

test("Liberty Mutual declarations calibration reproduces entered premium within $0.05", () => {
  const entered = 5432.10;
  const est = libPlugin.estimate(HOME, {
    mode: "declarations",
    currentAnnualPremium: entered,
    baselineInput: HOME,
  });
  assert.equal(est.mode, "calibrated_declarations");
  assert.ok(Math.abs(est.total - entered) <= 0.05, `Expected ${entered}, got ${est.total}`);
});

test("Liberty Mutual HelpInsure $350k Denton sanity check and cross-carrier upgrade", () => {
  const hiProfile = {
    ...HOME,
    coverageA: 350000,
    rebuildCost: 350000,
    aopDed: "1%",
    whDed: "1%",
    yearBuilt: 2006,
    roofAge: 15,
    medPay: 1000,
    discounts: { ...HOME.discounts, autoHomeBasic: false },
  };
  const hiEst = libPlugin.estimate(hiProfile);
  // HelpInsure 2025-06-01 LMPIC/Peerless sample: $5,761 good / $6,552 avg (+1.8% 2026 = ~$5,865 / ~$6,670)
  assert.ok(hiEst.total >= 5300 && hiEst.total <= 6800, `Unexpected Liberty HelpInsure sanity estimate: ${hiEst.total}`);

  const registry = new CarrierRegistry();
  registry.register(plugin);
  registry.register(sfPlugin);
  registry.register(libPlugin);
  const cc = compare(HOME, registry.list(), { creditProfile: "good" });
  const lmRow = cc.rows.find((r) => r.carrierId === "model-01");
  const prRow = cc.rows.find((r) => r.carrierId === "model-01");
  assert.ok(lmRow && prRow);
  assert.equal(lmRow.sourceType, "detailed-model");
  assert.equal(prRow.sourceType, "detailed-model");
  assert.equal(lmRow.carrierId, "model-01");
});

const trvData = carrierData("model-03");
const trvPlugin = carrier("model-03");

test("Travelers QH 2.0 plugin registers, computes valid range, and sums line items to the cent", () => {
  const registry = new CarrierRegistry();
  registry.register(plugin);
  registry.register(sfPlugin);
  registry.register(libPlugin);
  registry.register(trvPlugin);
  assert.equal(registry.get("model-03")?.id, "model-03");

  const est = trvPlugin.estimate(HOME);
  assert.equal(est.mode, "uncalibrated_range");
  assert.ok(est.range && est.range.low < est.total && est.total < est.range.high);
  assert.ok(est.total > 4000 && est.total < 14000, `Unexpected Travelers estimate: ${est.total}`);

  const sumPerils = Object.values(est.perils).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sumPerils - est.sec12ExFee) < 0.02);
  assert.ok(Math.abs(est.sec12ExFee + est.expenseFee - est.sec12Total) < 0.02);
  assert.ok(Math.abs(est.sec12Total + est.endorsementsTotal + est.surcharges.total - est.total) < 0.02);
});

test("Travelers QH 2.0 property checks: higher deductibles, impact roof, newer roof, and protective devices reduce premium", () => {
  const base = trvPlugin.estimate({ ...HOME, whDed: "1%", impactClass: 0, roofAge: 12 });
  const wh2 = trvPlugin.estimate({ ...HOME, whDed: "2%", impactClass: 0, roofAge: 12 });
  const wh5 = trvPlugin.estimate({ ...HOME, whDed: "5%", impactClass: 0, roofAge: 12 });
  assert.ok(wh2.total < base.total);
  assert.ok(wh5.total < wh2.total);

  const ir4 = trvPlugin.estimate({ ...HOME, whDed: "1%", impactClass: 4, roofAge: 12 });
  assert.ok(ir4.total < base.total);

  const newRoof = trvPlugin.estimate({ ...HOME, whDed: "1%", impactClass: 0, roofAge: 2 });
  assert.ok(newRoof.total < base.total);

  const conn = trvPlugin.estimate({
    ...HOME,
    discounts: { ...HOME.discounts, connectedHome: true },
  });
  const noConn = trvPlugin.estimate({
    ...HOME,
    discounts: { ...HOME.discounts, connectedHome: false },
  });
  assert.ok(conn.total < noConn.total);
});

test("Travelers QH 2.0 declarations calibration reproduces entered premium within $0.05", () => {
  const entered = 7890.50;
  const est = trvPlugin.estimate(HOME, {
    mode: "declarations",
    currentAnnualPremium: entered,
    baselineInput: HOME,
  });
  assert.equal(est.mode, "calibrated_declarations");
  assert.ok(Math.abs(est.total - entered) <= 0.05, `Expected ${entered}, got ${est.total}`);
});

test("Travelers QH 2.0 HelpInsure $350k Denton sanity check and cross-carrier upgrade", () => {
  const hiProfile = {
    ...HOME,
    coverageA: 350000,
    rebuildCost: 350000,
    aopDed: "1%",
    whDed: "1%",
    yearBuilt: 2006,
    roofAge: 8,
    medPay: 1000,
    discounts: { ...HOME.discounts, autoHomeBasic: false },
  };
  const hiEst = trvPlugin.estimate(hiProfile);
  // HelpInsure 2025-06-01 Travelers sample: $7,890 good / $8,513 avg
  assert.ok(hiEst.total >= 7200 && hiEst.total <= 9200, `Unexpected Travelers HelpInsure sanity estimate: ${hiEst.total}`);

  const registry = new CarrierRegistry();
  registry.register(plugin);
  registry.register(sfPlugin);
  registry.register(libPlugin);
  registry.register(trvPlugin);
  const cc = compare(HOME, registry.list(), { creditProfile: "good" });
  const trvRow = cc.rows.find((r) => r.carrierId === "model-03");
  assert.ok(trvRow);
  assert.equal(trvRow.sourceType, "detailed-model");
  assert.equal(trvRow.carrierId, "model-03");
});

test("Public HTML and app.js use neutral presentation and neutral model data", () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const app = fs.readFileSync(path.join(__dirname, "../app.js"), "utf8");
  assert.ok(!/\b[A-Z]{4}-G?\d{9}\b/i.test(html), "No tracking IDs in index.html");
  assert.ok(!/vs\. [^<]+ · Featured/i.test(html), "No featured carrier in index.html");
  for (const m of app.matchAll(/\.\/data\/([\w.-]+\.json)/g)) {
    assert.ok(/^(?:model-\d+(?:-tables)?|helpinsure-sample-rates|manifest|tx-counties)\.json$/.test(m[1]), "Neutral JSON fetches in app.js");
  }
  const forbidden = ["fil" + "ing", "SER" + "FF", "TDI-" + "relativity"];
  for (const word of forbidden) {
    assert.ok(!html.toLowerCase().includes(word.toLowerCase()), "Neutral public presentation in index.html");
  }
});

const m05Data = carrierData("model-05");
const m05Plugin = carrier("model-05");

test("model-05 affiliate shares model-04 rating with its own base rates and maps to its compare row", () => {
  assert.equal(m05Plugin.id, "model-05");
  const hiProfile = {
    ...HOME,
    coverageA: 350000,
    rebuildCost: 350000,
    aopDed: "1%",
    whDed: "1%",
    yearBuilt: 2006,
    roofAge: 15,
    medPay: 1000,
  };
  const e05 = m05Plugin.estimate(hiProfile);
  const e04 = plugin.estimate(hiProfile);
  assert.ok(e05.total > 0);
  assert.notEqual(e05.total, e04.total);
  // Same rating structure: identical inputs except base rates, so totals stay within 15% of model-04
  assert.ok(Math.abs(e05.total / e04.total - 1) < 0.15, `model-05 diverges from model-04: ${e05.total} vs ${e04.total}`);
  const lineSum = Object.values(e05.perils).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(lineSum - e05.sec12ExFee) < 0.05);

  const registry = new CarrierRegistry();
  registry.register(createModel01Plugin(JSON.parse(fs.readFileSync(path.join(__dirname, "../data/model-01.json"), "utf8"))));
  registry.register(plugin);
  registry.register(m05Plugin);
  const cc = compare(HOME, registry.list(), { creditProfile: "good" });
  const row = cc.rows.find((r) => r.carrierId === "model-05");
  assert.ok(row);
  assert.equal(row.sourceType, "detailed-model");
  assert.equal(row.carrierId, "model-05");
});

const m06Data = carrierData("model-06");
const m06Plugin = carrier("model-06");

test("model-06 affiliate shares model-04 rating with its own base rates and maps to its compare row", () => {
  assert.equal(m06Plugin.id, "model-06");
  const hiProfile = {
    ...HOME,
    coverageA: 350000,
    rebuildCost: 350000,
    aopDed: "1%",
    whDed: "1%",
    yearBuilt: 2006,
    roofAge: 15,
    medPay: 1000,
  };
  const e05 = m06Plugin.estimate(hiProfile);
  const e04 = plugin.estimate(hiProfile);
  assert.ok(e05.total > 0);
  assert.notEqual(e05.total, e04.total);
  // Same rating structure: identical inputs except base rates, so totals stay within 15% of model-04
  assert.ok(Math.abs(e05.total / e04.total - 1) < 0.15, `model-06 diverges from model-04: ${e05.total} vs ${e04.total}`);
  const lineSum = Object.values(e05.perils).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(lineSum - e05.sec12ExFee) < 0.05);

  const registry = new CarrierRegistry();
  registry.register(createModel01Plugin(JSON.parse(fs.readFileSync(path.join(__dirname, "../data/model-01.json"), "utf8"))));
  registry.register(plugin);
  registry.register(m06Plugin);
  const cc = compare(HOME, registry.list(), { creditProfile: "good" });
  const row = cc.rows.find((r) => r.carrierId === "model-06");
  assert.ok(row);
  assert.equal(row.sourceType, "detailed-model");
  assert.equal(row.carrierId, "model-06");
});

const m07Data = carrierData("model-07");
const m07Plugin = carrier("model-07");

test("model-07 affiliate shares model-04 rating with its own base rates and maps to its compare row", () => {
  assert.equal(m07Plugin.id, "model-07");
  const hiProfile = {
    ...HOME,
    coverageA: 350000,
    rebuildCost: 350000,
    aopDed: "1%",
    whDed: "1%",
    yearBuilt: 2006,
    roofAge: 15,
    medPay: 1000,
  };
  const e05 = m07Plugin.estimate(hiProfile);
  const e04 = plugin.estimate(hiProfile);
  assert.ok(e05.total > 0);
  assert.notEqual(e05.total, e04.total);
  // Same rating structure: identical inputs except base rates, so totals stay within 15% of model-04
  assert.ok(Math.abs(e05.total / e04.total - 1) < 0.15, `model-07 diverges from model-04: ${e05.total} vs ${e04.total}`);
  const lineSum = Object.values(e05.perils).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(lineSum - e05.sec12ExFee) < 0.05);

  const registry = new CarrierRegistry();
  registry.register(createModel01Plugin(JSON.parse(fs.readFileSync(path.join(__dirname, "../data/model-01.json"), "utf8"))));
  registry.register(plugin);
  registry.register(m07Plugin);
  const cc = compare(HOME, registry.list(), { creditProfile: "good" });
  const row = cc.rows.find((r) => r.carrierId === "model-07");
  assert.ok(row);
  assert.equal(row.sourceType, "detailed-model");
  assert.equal(row.carrierId, "model-07");
});

const m08Data = carrierData("model-08");
const m08Plugin = carrier("model-08");

test("model-08 component engine reproduces the public Denton $350k good-credit sample within 2%", () => {
  assert.equal(m08Plugin.id, "model-08");
  const hiProfile = {
    ...HOME,
    // Reference ZIP and base policy used by the public Denton sample.
    zip: "76201",
    endorsements: { ...HOME.endorsements, homeProtector: false },
    coverageA: 350000,
    rebuildCost: 350000,
    aopDed: "1%",
    whDed: "1%",
    yearBuilt: 2006,
    roofAge: 15,
    medPay: 1000,
  };
  const e = m08Plugin.estimate(hiProfile);
  assert.ok(Math.abs(e.total / 4472 - 1) < 0.02, `model-08 sample check: ${e.total} vs 4472`);
  const lineSum = Object.values(e.perils).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(lineSum - e.sec12ExFee) < 0.05);
  assert.ok(m08Plugin.estimate({ ...hiProfile, whDed: "2%" }).total < e.total);
  assert.ok(m08Plugin.estimate({ ...hiProfile, coverageA: 500000, rebuildCost: 500000 }).total > e.total);

  const registry = new CarrierRegistry();
  registry.register(createModel01Plugin(JSON.parse(fs.readFileSync(path.join(__dirname, "../data/model-01.json"), "utf8"))));
  registry.register(m08Plugin);
  const cc = compare(HOME, registry.list(), { creditProfile: "good" });
  const row = cc.rows.find((r) => r.carrierId === "model-08");
  assert.ok(row);
  assert.equal(row.sourceType, "detailed-model");
  assert.equal(row.carrierId, "model-08");
});

const m09Data = carrierData("model-09");
const m09Plugin = carrier("model-09");

test("model-09 peril engine lands within 5% of the public Denton $350k good-credit sample", () => {
  assert.equal(m09Plugin.id, "model-09");
  const hiProfile = {
    ...HOME,
    // Reference ZIP and base policy used by the public Denton sample.
    zip: "76201",
    endorsements: { ...HOME.endorsements, homeProtector: false },
    coverageA: 350000,
    rebuildCost: 350000,
    aopDed: "1%",
    whDed: "1%",
    yearBuilt: 2006,
    roofAge: 15,
    medPay: 1000,
  };
  const e = m09Plugin.estimate(hiProfile);
  assert.ok(Math.abs(e.total / 3781 - 1) < 0.05, `model-09 sample check: ${e.total} vs 3781`);
  const lineSum = Object.values(e.perils).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(lineSum - e.sec12ExFee) < 1.5);
  assert.ok(m09Plugin.estimate({ ...hiProfile, whDed: "2%" }).total < e.total);
  assert.ok(m09Plugin.estimate({ ...hiProfile, whDed: "3%" }).total < m09Plugin.estimate({ ...hiProfile, whDed: "2%" }).total);

  const registry = new CarrierRegistry();
  registry.register(createModel01Plugin(JSON.parse(fs.readFileSync(path.join(__dirname, "../data/model-01.json"), "utf8"))));
  registry.register(m09Plugin);
  const cc = compare(HOME, registry.list(), { creditProfile: "good" });
  const row = cc.rows.find((r) => r.carrierId === "model-09");
  assert.ok(row);
  assert.equal(row.sourceType, "detailed-model");
  assert.equal(row.carrierId, "model-09");
});

test("model-08 and model-09 apply roof, impact-resistant roof, and extended replacement adjustments", () => {
  for (const id of ["model-08", "model-09"]) {
    const p = carrier(id);
    const base = { ...HOME, zip: "76201", endorsements: { ...HOME.endorsements, homeProtector: false }, impactClass: 0 };
    const total = p.estimate(base).total;
    assert.ok(p.estimate({ ...base, roofAge: 0 }).total < p.estimate({ ...base, roofAge: 20 }).total, id + " roof age");
    assert.ok(p.estimate({ ...base, impactClass: 4 }).total < total, id + " impact roof");
    assert.ok(p.estimate({ ...base, endorsements: { ...base.endorsements, homeProtector: true } }).total > total, id + " extended replacement");
  }
});

test("model-09 applies dollar All Other Perils deductible factors", () => {
  const p = carrier("model-09");
  const base = { ...HOME, zip: "76201", coverageA: 350000, rebuildCost: 350000 };
  const low = p.estimate({ ...base, aopDed: "$250" });
  const mid = p.estimate({ ...base, aopDed: "$2,500" });
  const high = p.estimate({ ...base, aopDed: "$5,000" });
  const onePct = p.estimate({ ...base, aopDed: "1%" });
  assert.ok(low.total > mid.total);
  assert.ok(mid.total > onePct.total);
  assert.ok(onePct.total > high.total);
  const data = carrierData("model-09");
  const row = data.tables.aopDeductible["350000"];
  const keys = data.perils;
  for (const i of [0, 1, 3]) {
    const expected = row["5000"][i] / row["2500"][i];
    assert.ok(Math.abs(high.perils[keys[i]] / mid.perils[keys[i]] - expected) < 0.01, keys[i] + " deductible factor");
  }
  for (const i of [2, 4]) assert.equal(high.perils[keys[i]], mid.perils[keys[i]]);
});
