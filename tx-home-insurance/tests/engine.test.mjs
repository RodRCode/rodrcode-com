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
  const expectedSfAvg = Math.round(avgRes.anchorEstimate.total * (sfPolicy.avgCreditRate / model04Policy.avgCreditRate) * 100) / 100;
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
