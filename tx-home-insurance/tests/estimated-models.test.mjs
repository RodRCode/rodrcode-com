import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as engine from "../engine/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
const dataDir = path.join(root, "data");
const helpInsure = JSON.parse(fs.readFileSync(path.join(dataDir, "helpinsure-sample-rates.json"), "utf8"));
const byInsurer = new Map(helpInsure.policies.map((p) => [p.insurer.toUpperCase(), p]));

const DEFAULT_INPUT = {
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

const HELPINSURE_PROFILE = {
  coverageA: 350000,
  rebuildCost: 350000,
  otherStructuresPct: 10,
  covCPct: 50,
  lossOfUsePct: 20,
  liability: 300000,
  medPay: 1000,
  aopDed: "1%",
  whDed: "1%",
  yearBuilt: 2006,
  ratingYear: 2026,
  roofAge: 15,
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
};

const estimatedFiles = fs
  .readdirSync(dataDir)
  .filter((f) => /^model-(1\d|2\d)\.json$/.test(f))
  .sort();

const anchorData = JSON.parse(fs.readFileSync(path.join(dataDir, "model-01.json"), "utf8"));
const anchorPlugin = engine.createModel01Plugin(anchorData);

for (const file of estimatedFiles) {
  const id = file.replace(".json", "");
  const num = id.split("-")[1];
  const data = JSON.parse(fs.readFileSync(path.join(dataDir, file), "utf8"));
  const factory = engine["createModel" + num + "Plugin"];

  test(`Estimated engine ${id} (${data.carrierName}) calibrates within +-3% and passes monotonic & line-sum checks`, () => {
    assert.equal(typeof factory, "function");
    const plugin = factory(data);
    assert.equal(plugin.id, id);
    assert.equal(plugin.isEstimated, true);

    // 1. Finite premium at defaults + line-item exact sum
    const defEst = plugin.estimate(DEFAULT_INPUT);
    assert.ok(Number.isFinite(defEst.total) && defEst.total > 0);
    assert.ok(defEst.range && defEst.range.low < defEst.total && defEst.total < defEst.range.high);
    const perilSum = Object.values(defEst.perils).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(perilSum - defEst.sec12ExFee) <= 0.02);
    assert.ok(Math.abs(defEst.sec12ExFee + defEst.expenseFee - defEst.sec12Total) <= 0.02);
    assert.ok(
      Math.abs(defEst.sec12Total + defEst.endorsementsTotal + defEst.surcharges.total - defEst.total) <= 0.02
    );

    // 2. Calibration to HelpInsure Denton $350k sample (good & avg credit) within +-3%
    const sample = byInsurer.get(data.helpInsureNames[0].toUpperCase());
    assert.ok(sample, "HelpInsure sample exists");
    const goodEst = plugin.estimate({ ...HELPINSURE_PROFILE, creditProfile: "good" });
    const avgEst = plugin.estimate({ ...HELPINSURE_PROFILE, creditProfile: "average" });
    const goodErr = Math.abs(goodEst.total - sample.goodCreditRate) / sample.goodCreditRate;
    const avgErr = Math.abs(avgEst.total - sample.avgCreditRate) / sample.avgCreditRate;
    assert.ok(goodErr <= 0.03, `Good credit err ${(goodErr * 100).toFixed(2)}% (${goodEst.total} vs ${sample.goodCreditRate})`);
    assert.ok(avgErr <= 0.03, `Avg credit err ${(avgErr * 100).toFixed(2)}% (${avgEst.total} vs ${sample.avgCreditRate})`);

    // 3. Monotonicity checks
    const higherCov = plugin.estimate({ ...DEFAULT_INPUT, coverageA: 600000, rebuildCost: 600000 });
    assert.ok(higherCov.total > defEst.total, "Higher Coverage A raises premium");

    const higherAop = plugin.estimate({ ...DEFAULT_INPUT, aopDed: "3%" });
    assert.ok(higherAop.total < defEst.total, "Higher AOP deductible lowers premium");

    const wh1 = plugin.estimate({ ...DEFAULT_INPUT, whDed: "1%" });
    const wh2 = plugin.estimate({ ...DEFAULT_INPUT, whDed: "2%" });
    const wh5 = plugin.estimate({ ...DEFAULT_INPUT, whDed: "5%" });
    assert.ok(wh2.total < wh1.total && wh5.total < wh2.total, "Higher WH deductible lowers premium");

    const newRoof = plugin.estimate({ ...DEFAULT_INPUT, roofAge: 2 });
    const oldRoof = plugin.estimate({ ...DEFAULT_INPUT, roofAge: 25 });
    assert.ok(oldRoof.total > newRoof.total, "Older roof raises premium");

    const newHome = plugin.estimate({ ...DEFAULT_INPUT, yearBuilt: 2024 });
    const oldHome = plugin.estimate({ ...DEFAULT_INPUT, yearBuilt: 1980 });
    assert.ok(oldHome.total > newHome.total, "Older home raises premium");

    const ir4 = plugin.estimate({ ...DEFAULT_INPUT, impactClass: 4 });
    assert.ok(ir4.total < defEst.total, "Impact-resistant roof lowers premium");

    const withEnd = plugin.estimate({
      ...DEFAULT_INPUT,
      endorsements: { ...DEFAULT_INPUT.endorsements, waterDamage: true, slab: true },
    });
    assert.ok(withEnd.total > defEst.total, "Adding endorsements raises premium");

    const withBundle = plugin.estimate({
      ...DEFAULT_INPUT,
      discounts: { ...DEFAULT_INPUT.discounts, autoHomeBasic: true },
    });
    assert.ok(withBundle.total < defEst.total, "Auto bundle discount lowers premium");

    // 4. Declarations calibration within $0.05
    const cal = plugin.estimate(DEFAULT_INPUT, {
      mode: "declarations",
      currentAnnualPremium: 4321.5,
      baselineInput: DEFAULT_INPUT,
    });
    assert.equal(cal.mode, "calibrated_declarations");
    assert.ok(Math.abs(cal.total - 4321.5) <= 0.05);

    // 5. Cross-carrier & Best-Deal integration with Low confidence when uncalibrated
    const registry = new engine.CarrierRegistry();
    registry.register(anchorPlugin);
    registry.register(plugin);
    const cc = engine.estimateAcrossCarriers(DEFAULT_INPUT, registry, helpInsure, { creditProfile: "good" });
    const row = cc.rows.find((r) => r.insurer.toUpperCase() === data.helpInsureNames[0].toUpperCase());
    assert.ok(row);
    assert.equal(row.carrierId, id);
    assert.equal(row.sourceType, "estimated-model");
    assert.equal(row.confidence, "Low");
  });
}
