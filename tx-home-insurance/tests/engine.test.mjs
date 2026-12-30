import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createModel04Plugin, createModel05Plugin, createModel06Plugin, createModel07Plugin, createModel08Plugin, createModel09Plugin, CarrierRegistry, interpolateDeductible, getItvFactor } from "../engine/index.js";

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

import {
  estimateAcrossCarriers,
  findBestDeals,
  deductibleToDollars,
} from "../engine/index.js";

const helpInsureData = JSON.parse(
  fs.readFileSync(new URL("../data/helpinsure-sample-rates.json", import.meta.url), "utf8")
);

test("Cross-carrier comparison scales TDI HelpInsure relativities and badges model-04 as detailed-model", () => {
  const registry = new CarrierRegistry();
  registry.register(plugin);

  const res = estimateAcrossCarriers(GENERIC_TX_HOME, registry, helpInsureData, {
    creditProfile: "good",
  });

  assert.equal(res.rows.length, helpInsureData.policies.length);
  // Sorted cheapest to most expensive
  for (let i = 1; i < res.rows.length; i++) {
    assert.ok(
      res.rows[i].annualEstimate >= res.rows[i - 1].annualEstimate,
      "Rows must be sorted ascending by annualEstimate"
    );
    assert.equal(res.rows[i].rank, i + 1);
  }

  // model-04 main entity must be detailed-model with Medium confidence (uncalibrated)
  const model04Row = res.rows.find((r) => r.insurer === "UNITED SERVICES AUTOMOBILE ASSOCIATION");
  assert.ok(model04Row, "model-04 row should exist");
  assert.equal(model04Row.sourceType, "detailed-model");
  assert.equal(model04Row.confidence, "Medium");
  assert.equal(model04Row.annualEstimate, res.anchorEstimate.total);
  assert.equal(model04Row.relativityToAnchor, 1);

  // State Farm Lloyds must be sample-based with exact ratio to model-04 goodCreditRate
  const sfPolicy = helpInsureData.policies.find((p) => p.insurer === "STATE FARM LLOYDS");
  const model04Policy = helpInsureData.policies.find(
    (p) => p.insurer === "UNITED SERVICES AUTOMOBILE ASSOCIATION"
  );
  const sfRow = res.rows.find((r) => r.insurer === "STATE FARM LLOYDS");
  assert.ok(sfRow, "State Farm Lloyds row should exist");
  assert.equal(sfRow.sourceType, "sample-based");
  assert.equal(sfRow.confidence, "Low");
  const expectedSf = Math.round(res.anchorEstimate.total * (sfPolicy.goodCreditRate / model04Policy.goodCreditRate) * 100) / 100;
  assert.equal(sfRow.annualEstimate, expectedSf);

  // Average credit profile changes relativities
  const avgRes = estimateAcrossCarriers(GENERIC_TX_HOME, registry, helpInsureData, {
    creditProfile: "average",
  });
  const sfAvg = avgRes.rows.find((r) => r.insurer === "STATE FARM LLOYDS");
  // Sample-based rows still scale from the anchor model's own (unadjusted) estimate;
  // the anchor row itself now carries the approximate credit adjustment.
  const rawAnchor = plugin.estimate(GENERIC_TX_HOME).total;
  const expectedSfAvg = Math.round(rawAnchor * (sfPolicy.avgCreditRate / model04Policy.avgCreditRate) * 100) / 100;
  assert.equal(sfAvg.annualEstimate, expectedSfAvg);
});

test("Cross-carrier comparison upgrades detailed-model confidence to High when calibrated and filters military-only", () => {
  const registry = new CarrierRegistry();
  registry.register(plugin);

  const cal = {
    mode: "declarations",
    currentAnnualPremium: 4500,
    baselineInput: GENERIC_TX_HOME,
  };
  const res = estimateAcrossCarriers(GENERIC_TX_HOME, registry, helpInsureData, {
    calibrationByCarrier: { [plugin.id]: cal },
    creditProfile: "good",
  });
  const model04Row = res.rows.find((r) => r.insurer === "UNITED SERVICES AUTOMOBILE ASSOCIATION");
  assert.equal(model04Row.confidence, "High");
  assert.ok(Math.abs(model04Row.annualEstimate - 4500) <= 0.05);

  const nonMil = estimateAcrossCarriers(GENERIC_TX_HOME, registry, helpInsureData, {
    includeMilitaryOnly: false,
  });
  assert.ok(nonMil.rows.every((r) => !r.isMilitaryOnly));
  assert.ok(nonMil.rows.length < helpInsureData.policies.length);
});

test("Best-deal mode strictly enforces coverage, deductible, and endorsement constraints", () => {
  const registry = new CarrierRegistry();
  registry.register(plugin);

  const constraints = {
    minCoverageA: 420000,
    minCovCPct: 50,
    minLiability: 500000,
    maxAopDed: "1%",
    maxWhDed: "2%",
    requiredEndorsements: {
      homeProtector: true,
      slab: true,
      waterDamage: true,
    },
    includeMilitaryOnly: true,
    allowCallOnlyDeductibles: false,
    creditProfile: "good",
    topN: 5,
  };

  const deals = findBestDeals(GENERIC_TX_HOME, constraints, registry, helpInsureData);
  assert.equal(deals.options.length, 5);
  assert.ok(deals.bestDetailedModel, "Should surface best detailed-model option");
  assert.equal(deals.bestDetailedModel.sourceType, "detailed-model");
  assert.ok(deals.candidatesEvaluated > 0);

  const maxAopDollars = deductibleToDollars(constraints.maxAopDed, constraints.minCoverageA);
  const maxWhDollars = deductibleToDollars(constraints.maxWhDed, constraints.minCoverageA);

  for (let i = 0; i < deals.options.length; i++) {
    const opt = deals.options[i];
    if (i > 0) {
      assert.ok(opt.estimatedAnnual >= deals.options[i - 1].estimatedAnnual);
    }
    assert.ok(opt.recommendedInput.coverageA >= constraints.minCoverageA);
    assert.ok(opt.recommendedInput.covCPct >= constraints.minCovCPct);
    assert.ok(opt.recommendedInput.liability >= constraints.minLiability);
    assert.ok(
      deductibleToDollars(opt.recommendedInput.aopDed, opt.recommendedInput.coverageA) <= maxAopDollars
    );
    assert.ok(
      deductibleToDollars(opt.recommendedInput.whDed, opt.recommendedInput.coverageA) <= maxWhDollars
    );
    assert.equal(opt.recommendedInput.endorsements.homeProtector, true);
    assert.equal(opt.recommendedInput.endorsements.slab, true);
    assert.equal(opt.recommendedInput.endorsements.waterDamage, true);
    assert.equal(opt.recommendedInput.endorsements.earthquake, false);
    assert.equal(opt.callOnlyDeductible, false);
    assert.ok(opt.tradeoffs.length > 0);
  }
});

test("Best-deal mode finds savings when user relaxes deductibles and records trade-offs", () => {
  const registry = new CarrierRegistry();
  registry.register(plugin);

  const tightHome = {
    ...GENERIC_TX_HOME,
    aopDed: "$1,000",
    whDed: "$2,000",
    endorsements: {
      ...GENERIC_TX_HOME.endorsements,
      earthquake: true,
    },
  };

  const deals = findBestDeals(
    tightHome,
    {
      minCoverageA: 400000,
      minCovCPct: 35,
      minLiability: 300000,
      maxAopDed: "2%",
      maxWhDed: "5%",
      requiredEndorsements: { homeProtector: false },
      includeMilitaryOnly: true,
      allowCallOnlyDeductibles: true,
      creditProfile: "good",
      topN: 3,
    },
    registry,
    helpInsureData
  );

  assert.ok(deals.bestDetailedModel.estimatedAnnual < deals.currentEstimate);
  assert.ok(deals.bestDetailedModel.savingsVsCurrent > 0);
  assert.ok(
    deals.bestDetailedModel.tradeoffs.some((t) => t.includes("Raises Wind & Hail deductible")),
    "Should note raised wind/hail deductible in tradeoffs"
  );
  assert.ok(
    deals.bestDetailedModel.tradeoffs.some((t) => t.includes("Drops Earthquake")),
    "Should note dropped Earthquake endorsement in tradeoffs"
  );
});

// --- State Farm Lloyds (HW-2143) Model Plugin Tests ---
import { createModel02Plugin,
  createModel01Plugin,
  createModel03Plugin } from "../engine/index.js";

const sfData = JSON.parse(fs.readFileSync(path.join(__dirname, "../data/model-02.json"), "utf8"));
const sfPlugin = createModel02Plugin(sfData);
const sfHelpInsure = JSON.parse(fs.readFileSync(path.join(__dirname, "../data/helpinsure-sample-rates.json"), "utf8"));

test("State Farm plugin registers alongside model-04 and returns valid uncalibrated range", () => {
  const registry = new CarrierRegistry();
  registry.register(plugin);
  registry.register(sfPlugin);
  assert.equal(registry.list().length, 2);
  const est = sfPlugin.estimate(GENERIC_TX_HOME);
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
  const est = sfPlugin.estimate(GENERIC_TX_HOME);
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
  const base = sfPlugin.estimate(GENERIC_TX_HOME).total;

  // Higher AOP deductible never raises premium
  const aop2 = sfPlugin.estimate({ ...GENERIC_TX_HOME, aopDed: "2%" }).total;
  const aop5 = sfPlugin.estimate({ ...GENERIC_TX_HOME, aopDed: "5%" }).total;
  assert.ok(aop2 < base && aop5 < aop2, `Expected aop5 (${aop5}) < aop2 (${aop2}) < base (${base})`);

  // Higher Wind/Hail deductible never raises premium
  const wh1 = sfPlugin.estimate({ ...GENERIC_TX_HOME, whDed: "1%" }).total;
  const wh3 = sfPlugin.estimate({ ...GENERIC_TX_HOME, whDed: "3%" }).total;
  const wh5 = sfPlugin.estimate({ ...GENERIC_TX_HOME, whDed: "5%" }).total;
  assert.ok(wh5 < wh3 && wh3 < base && base < wh1, `Expected wh5 < wh3 < wh2 < wh1`);

  // Impact-resistant Class 3 & Class 4 roofs save money; new Class 4 saves more than 8-yr Class 4
  const c3 = sfPlugin.estimate({ ...GENERIC_TX_HOME, impactClass: 3 }).total;
  const c4Age8 = sfPlugin.estimate({ ...GENERIC_TX_HOME, impactClass: 4, roofAge: 8 }).total;
  const c4Age0 = sfPlugin.estimate({ ...GENERIC_TX_HOME, impactClass: 4, roofAge: 0 }).total;
  assert.ok(c4Age0 < c4Age8 && c4Age8 < c3 && c3 < base);

  // Newer home (Utilities Rating Plan) saves vs 16+ yr old home
  const newer = sfPlugin.estimate({ ...GENERIC_TX_HOME, yearBuilt: 2022 }).total;
  assert.ok(newer < base);

  // Home/Auto (-30%/-25%) and Loyal Customer (60-71 mo) discounts reduce premium
  const withAuto = sfPlugin.estimate({
    ...GENERIC_TX_HOME,
    discounts: { ...GENERIC_TX_HOME.discounts, autoHomeBasic: true },
  }).total;
  const withLoyalty = sfPlugin.estimate({
    ...GENERIC_TX_HOME,
    discounts: { ...GENERIC_TX_HOME.discounts, loyalty60Mo: true },
  }).total;
  assert.ok(withAuto < base * 0.78);
  assert.ok(withLoyalty < base);
});

test("State Farm declarations calibration reproduces entered premium within $0.05", () => {
  const target = 6250.00;
  const cal = {
    mode: "declarations",
    currentAnnualPremium: target,
    baselineInput: GENERIC_TX_HOME,
  };
  const est = sfPlugin.estimate(GENERIC_TX_HOME, cal);
  assert.equal(est.mode, "calibrated_declarations");
  assert.ok(Math.abs(est.total - target) <= 0.05, `Expected ${est.total} within $0.05 of ${target}`);
});

test("State Farm HelpInsure $350k Denton profile sanity check and cross-carrier/best-deal upgrade", () => {
  // HelpInsure profile: $350k Brick Veneer, 16+ yrs old, 0 claims, 1% AOP / 1% WH, 75% Cov B
  const hiProfile = {
    ...GENERIC_TX_HOME,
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
  const cc = estimateAcrossCarriers(GENERIC_TX_HOME, registry, sfHelpInsure, { creditProfile: "good" });
  const sfRow = cc.rows.find((r) => r.insurer === "STATE FARM LLOYDS");
  assert.ok(sfRow);
  assert.equal(sfRow.sourceType, "detailed-model");
  assert.equal(sfRow.confidence, "Medium");
  assert.equal(sfRow.carrierId, "model-02");

  const bd = findBestDeals(GENERIC_TX_HOME, {
    minCoverageA: 400000,
    minCovCPct: 50,
    minLiability: 300000,
    maxAopDed: "2%",
    maxWhDed: "3%",
    requiredEndorsements: { homeProtector: true },
    includeMilitaryOnly: true,
    allowCallOnlyDeductibles: true,
    creditProfile: "good",
    topN: 29,
  }, registry, sfHelpInsure);
  const sfDeal = bd.options.find((o) => o.insurer === "STATE FARM LLOYDS");
  assert.ok(sfDeal);
  assert.equal(sfDeal.sourceType, "detailed-model");
  assert.equal(sfDeal.carrierId, "model-02");
});

test("State Farm TX-PUBLIC exact Personal Liability factors and per-peril Wind/Hail deductible curves", () => {
  const base1pct = sfPlugin.estimate({ ...GENERIC_TX_HOME, whDed: "1%", liability: 300000, medPay: 1000 });
  const wh5pct = sfPlugin.estimate({ ...GENERIC_TX_HOME, whDed: "5%", liability: 300000, medPay: 1000 });

  // Exact TX-PUBLIC pp. 38-39 ratios at 5% vs 1%
  assert.ok(Math.abs(wh5pct.perils.Wind / base1pct.perils.Wind - 0.555) < 0.002);
  assert.ok(Math.abs(wh5pct.perils.Hail / base1pct.perils.Hail - 0.428) < 0.002);
  assert.ok(Math.abs(wh5pct.perils.Hurricane / base1pct.perils.Hurricane - 0.64) < 0.002);

  // Exact TX-PUBLIC p. 37 Personal Liability factors on SectionII peril
  const liab500 = sfPlugin.estimate({ ...GENERIC_TX_HOME, whDed: "1%", liability: 500000, medPay: 1000 });
  const liab1m = sfPlugin.estimate({ ...GENERIC_TX_HOME, whDed: "1%", liability: 1000000, medPay: 1000 });
  assert.ok(Math.abs(liab500.perils.SectionII / base1pct.perils.SectionII - 1.98 / 1.61) < 0.005);
  assert.ok(Math.abs(liab1m.perils.SectionII / base1pct.perils.SectionII - 2.61 / 1.61) < 0.005);

  // No interim Wind/Hail warning or Liability warning in assumedVariables for percentage WH & $1k MedPay
  const joined = wh5pct.assumedVariables.join(" | ");
  assert.ok(!/interim/i.test(joined), "Should not flag Wind/Hail as interim");
  assert.ok(!/Liability|Medical Payments/i.test(joined), "Should not flag Liability or $1k MedPay");
});

const libData = JSON.parse(
  fs.readFileSync(path.join(__dirname, "../data/model-01.json"), "utf8")
);
const libPlugin = createModel01Plugin(libData);

test("Liberty Mutual plugin registers, computes valid range, and sums line items to the cent", () => {
  const registry = new CarrierRegistry();
  registry.register(plugin);
  registry.register(sfPlugin);
  registry.register(libPlugin);
  assert.equal(registry.get("model-01")?.id, "model-01");

  const est = libPlugin.estimate(GENERIC_TX_HOME);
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
  const base = libPlugin.estimate({ ...GENERIC_TX_HOME, whDed: "1%", impactClass: 0, roofAge: 12 });
  const wh2 = libPlugin.estimate({ ...GENERIC_TX_HOME, whDed: "2%", impactClass: 0, roofAge: 12 });
  const wh5 = libPlugin.estimate({ ...GENERIC_TX_HOME, whDed: "5%", impactClass: 0, roofAge: 12 });
  assert.ok(wh2.total < base.total, "2% WH should be cheaper than 1% WH");
  assert.ok(wh5.total < wh2.total, "5% WH should be cheaper than 2% WH");

  const ir4 = libPlugin.estimate({ ...GENERIC_TX_HOME, whDed: "1%", impactClass: 4, roofAge: 12 });
  assert.ok(ir4.total < base.total, "Class 4 impact roof should lower Hail peril");

  const newRoof = libPlugin.estimate({ ...GENERIC_TX_HOME, whDed: "1%", impactClass: 0, roofAge: 2 });
  assert.ok(newRoof.total < base.total, "Newer roof should lower premium");

  const noAuto = libPlugin.estimate({
    ...GENERIC_TX_HOME,
    discounts: { ...GENERIC_TX_HOME.discounts, autoHomeBasic: false },
  });
  const withAuto = libPlugin.estimate({
    ...GENERIC_TX_HOME,
    discounts: { ...GENERIC_TX_HOME.discounts, autoHomeBasic: true },
  });
  assert.ok(withAuto.total < noAuto.total, "Auto+home bundle should lower premium");
});

test("Liberty Mutual declarations calibration reproduces entered premium within $0.05", () => {
  const entered = 5432.10;
  const est = libPlugin.estimate(GENERIC_TX_HOME, {
    mode: "declarations",
    currentAnnualPremium: entered,
    baselineInput: GENERIC_TX_HOME,
  });
  assert.equal(est.mode, "calibrated_declarations");
  assert.ok(Math.abs(est.total - entered) <= 0.05, `Expected ${entered}, got ${est.total}`);
});

test("Liberty Mutual HelpInsure $350k Denton sanity check and cross-carrier upgrade", () => {
  const hiProfile = {
    ...GENERIC_TX_HOME,
    coverageA: 350000,
    rebuildCost: 350000,
    aopDed: "1%",
    whDed: "1%",
    yearBuilt: 2006,
    roofAge: 15,
    medPay: 1000,
    discounts: { ...GENERIC_TX_HOME.discounts, autoHomeBasic: false },
  };
  const hiEst = libPlugin.estimate(hiProfile);
  // HelpInsure 2025-06-01 LMPIC/Peerless sample: $5,761 good / $6,552 avg (+1.8% 2026 = ~$5,865 / ~$6,670)
  assert.ok(hiEst.total >= 5300 && hiEst.total <= 6800, `Unexpected Liberty HelpInsure sanity estimate: ${hiEst.total}`);

  const registry = new CarrierRegistry();
  registry.register(plugin);
  registry.register(sfPlugin);
  registry.register(libPlugin);
  const cc = estimateAcrossCarriers(GENERIC_TX_HOME, registry, sfHelpInsure, { creditProfile: "good" });
  const lmRow = cc.rows.find((r) => r.insurer === "LIBERTY MUTUAL PERSONAL INSURANCE COMPANY");
  const prRow = cc.rows.find((r) => r.insurer === "PEERLESS INDEMNITY INSURANCE COMPANY");
  assert.ok(lmRow && prRow);
  assert.equal(lmRow.sourceType, "detailed-model");
  assert.equal(prRow.sourceType, "detailed-model");
  assert.equal(lmRow.carrierId, "model-01");
});

const trvData = JSON.parse(
  fs.readFileSync(path.join(__dirname, "../data/model-03.json"), "utf8")
);
const trvPlugin = createModel03Plugin(trvData);

test("Travelers QH 2.0 plugin registers, computes valid range, and sums line items to the cent", () => {
  const registry = new CarrierRegistry();
  registry.register(plugin);
  registry.register(sfPlugin);
  registry.register(libPlugin);
  registry.register(trvPlugin);
  assert.equal(registry.get("model-03")?.id, "model-03");

  const est = trvPlugin.estimate(GENERIC_TX_HOME);
  assert.equal(est.mode, "uncalibrated_range");
  assert.ok(est.range && est.range.low < est.total && est.total < est.range.high);
  assert.ok(est.total > 4000 && est.total < 14000, `Unexpected Travelers estimate: ${est.total}`);

  const sumPerils = Object.values(est.perils).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sumPerils - est.sec12ExFee) < 0.02);
  assert.ok(Math.abs(est.sec12ExFee + est.expenseFee - est.sec12Total) < 0.02);
  assert.ok(Math.abs(est.sec12Total + est.endorsementsTotal + est.surcharges.total - est.total) < 0.02);
});

test("Travelers QH 2.0 property checks: higher deductibles, impact roof, newer roof, and protective devices reduce premium", () => {
  const base = trvPlugin.estimate({ ...GENERIC_TX_HOME, whDed: "1%", impactClass: 0, roofAge: 12 });
  const wh2 = trvPlugin.estimate({ ...GENERIC_TX_HOME, whDed: "2%", impactClass: 0, roofAge: 12 });
  const wh5 = trvPlugin.estimate({ ...GENERIC_TX_HOME, whDed: "5%", impactClass: 0, roofAge: 12 });
  assert.ok(wh2.total < base.total);
  assert.ok(wh5.total < wh2.total);

  const ir4 = trvPlugin.estimate({ ...GENERIC_TX_HOME, whDed: "1%", impactClass: 4, roofAge: 12 });
  assert.ok(ir4.total < base.total);

  const newRoof = trvPlugin.estimate({ ...GENERIC_TX_HOME, whDed: "1%", impactClass: 0, roofAge: 2 });
  assert.ok(newRoof.total < base.total);

  const conn = trvPlugin.estimate({
    ...GENERIC_TX_HOME,
    discounts: { ...GENERIC_TX_HOME.discounts, connectedHome: true },
  });
  const noConn = trvPlugin.estimate({
    ...GENERIC_TX_HOME,
    discounts: { ...GENERIC_TX_HOME.discounts, connectedHome: false },
  });
  assert.ok(conn.total < noConn.total);
});

test("Travelers QH 2.0 declarations calibration reproduces entered premium within $0.05", () => {
  const entered = 7890.50;
  const est = trvPlugin.estimate(GENERIC_TX_HOME, {
    mode: "declarations",
    currentAnnualPremium: entered,
    baselineInput: GENERIC_TX_HOME,
  });
  assert.equal(est.mode, "calibrated_declarations");
  assert.ok(Math.abs(est.total - entered) <= 0.05, `Expected ${entered}, got ${est.total}`);
});

test("Travelers QH 2.0 HelpInsure $350k Denton sanity check and cross-carrier upgrade", () => {
  const hiProfile = {
    ...GENERIC_TX_HOME,
    coverageA: 350000,
    rebuildCost: 350000,
    aopDed: "1%",
    whDed: "1%",
    yearBuilt: 2006,
    roofAge: 8,
    medPay: 1000,
    discounts: { ...GENERIC_TX_HOME.discounts, autoHomeBasic: false },
  };
  const hiEst = trvPlugin.estimate(hiProfile);
  // HelpInsure 2025-06-01 Travelers sample: $7,890 good / $8,513 avg
  assert.ok(hiEst.total >= 7200 && hiEst.total <= 9200, `Unexpected Travelers HelpInsure sanity estimate: ${hiEst.total}`);

  const registry = new CarrierRegistry();
  registry.register(plugin);
  registry.register(sfPlugin);
  registry.register(libPlugin);
  registry.register(trvPlugin);
  const cc = estimateAcrossCarriers(GENERIC_TX_HOME, registry, sfHelpInsure, { creditProfile: "good" });
  const trvRow = cc.rows.find((r) => r.insurer === "TRAVELERS PERSONAL INSURANCE COMPANY");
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
    assert.ok(/^(?:model-\d+|helpinsure-sample-rates)\.json$/.test(m[1]), "Neutral JSON fetches in app.js");
  }
  const forbidden = ["fil" + "ing", "SER" + "FF", "TDI-" + "relativity"];
  for (const word of forbidden) {
    assert.ok(!html.toLowerCase().includes(word.toLowerCase()), "Neutral public presentation in index.html");
  }
});

const m05Data = JSON.parse(fs.readFileSync(path.join(__dirname, "../data/model-05.json"), "utf8"));
const m05Plugin = createModel05Plugin(m05Data);

test("model-05 affiliate shares model-04 rating with its own base rates and maps to its compare row", () => {
  assert.equal(m05Plugin.id, "model-05");
  const hiProfile = {
    ...GENERIC_TX_HOME,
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
  const cc = estimateAcrossCarriers(GENERIC_TX_HOME, registry, sfHelpInsure, { creditProfile: "good" });
  const row = cc.rows.find((r) => r.insurer === "USAA CASUALTY INSURANCE COMPANY");
  assert.ok(row);
  assert.equal(row.sourceType, "detailed-model");
  assert.equal(row.carrierId, "model-05");
});

const m06Data = JSON.parse(fs.readFileSync(path.join(__dirname, "../data/model-06.json"), "utf8"));
const m06Plugin = createModel06Plugin(m06Data);

test("model-06 affiliate shares model-04 rating with its own base rates and maps to its compare row", () => {
  assert.equal(m06Plugin.id, "model-06");
  const hiProfile = {
    ...GENERIC_TX_HOME,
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
  const cc = estimateAcrossCarriers(GENERIC_TX_HOME, registry, sfHelpInsure, { creditProfile: "good" });
  const row = cc.rows.find((r) => r.insurer === "USAA GENERAL INDEMNITY COMPANY");
  assert.ok(row);
  assert.equal(row.sourceType, "detailed-model");
  assert.equal(row.carrierId, "model-06");
});

const m07Data = JSON.parse(fs.readFileSync(path.join(__dirname, "../data/model-07.json"), "utf8"));
const m07Plugin = createModel07Plugin(m07Data);

test("model-07 affiliate shares model-04 rating with its own base rates and maps to its compare row", () => {
  assert.equal(m07Plugin.id, "model-07");
  const hiProfile = {
    ...GENERIC_TX_HOME,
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
  const cc = estimateAcrossCarriers(GENERIC_TX_HOME, registry, sfHelpInsure, { creditProfile: "good" });
  const row = cc.rows.find((r) => r.insurer === "GARRISON PROPERTY AND CASUALTY INSURANCE COMPANY");
  assert.ok(row);
  assert.equal(row.sourceType, "detailed-model");
  assert.equal(row.carrierId, "model-07");
});

const m08Data = JSON.parse(fs.readFileSync(path.join(__dirname, "../data/model-08.json"), "utf8"));
const m08Plugin = createModel08Plugin(m08Data);

test("model-08 component engine reproduces the public Denton $350k good-credit sample within 2%", () => {
  assert.equal(m08Plugin.id, "model-08");
  const hiProfile = {
    ...GENERIC_TX_HOME,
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
  const cc = estimateAcrossCarriers(GENERIC_TX_HOME, registry, sfHelpInsure, { creditProfile: "good" });
  const row = cc.rows.find((r) => r.insurer === "ENCOMPASS INDEPENDENT INSURANCE COMPANY");
  assert.ok(row);
  assert.equal(row.sourceType, "detailed-model");
  assert.equal(row.carrierId, "model-08");
});

const m09Data = JSON.parse(fs.readFileSync(path.join(__dirname, "../data/model-09.json"), "utf8"));
const m09Plugin = createModel09Plugin(m09Data);

test("model-09 peril engine lands within 5% of the public Denton $350k good-credit sample", () => {
  assert.equal(m09Plugin.id, "model-09");
  const hiProfile = {
    ...GENERIC_TX_HOME,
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
  const cc = estimateAcrossCarriers(GENERIC_TX_HOME, registry, sfHelpInsure, { creditProfile: "good" });
  const row = cc.rows.find((r) => r.insurer === "INTEGON NATIONAL INSURANCE COMPANY");
  assert.ok(row);
  assert.equal(row.sourceType, "detailed-model");
  assert.equal(row.carrierId, "model-09");
});
