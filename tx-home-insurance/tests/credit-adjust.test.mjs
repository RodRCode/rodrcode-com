import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as engine from "../engine/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
const dataDir = path.join(root, "data");
const readJson = (f) => JSON.parse(fs.readFileSync(path.join(dataDir, f), "utf8"));
const helpInsure = readJson("helpinsure-sample-rates.json");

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
  endorsements: { homeProtector: true, earthquake: false, slab: false, mold: false, technology: false, waterDamage: false },
  discounts: { claimsFree: true, loyalty60Mo: false, multiProductBank: false, autoHomeBasic: false, multiProductVpp: false, connectedHome: false },
};

function buildRegistry() {
  const registry = new engine.CarrierRegistry();
  for (let i = 1; i <= 28; i++) {
    const id = "model-" + String(i).padStart(2, "0");
    const factory = engine["createModel" + String(i).padStart(2, "0") + "Plugin"];
    registry.register(factory(readJson(id + ".json")));
  }
  return registry;
}

const REAL = ["model-01", "model-02", "model-03", "model-04", "model-05", "model-06", "model-07", "model-08", "model-09"];
const registry = buildRegistry();
const plugins = registry.list();

function expectedRatio(plugin) {
  const names = plugin.helpInsureNames.map((n) => n.toUpperCase());
  const rows = helpInsure.policies.filter((p) => names.includes(p.insurer.toUpperCase()));
  return rows.reduce((a, p) => a + p.avgCreditRate / p.goodCreditRate, 0) / rows.length;
}

function rowsByCarrier(creditProfile, calibrationByCarrier) {
  const res = engine.estimateAcrossCarriers(DEFAULT_INPUT, registry, helpInsure, {
    creditProfile,
    calibrationByCarrier,
    anchorCarrierId: "model-01",
  });
  const map = new Map();
  for (const r of res.rows) if (r.carrierId && !map.has(r.carrierId)) map.set(r.carrierId, r);
  return { res, map };
}

test("credit multipliers match each carrier's public sample-rate tier ratio", () => {
  for (const id of REAL) {
    const p = registry.get(id);
    const m = engine.averageCreditMultiplier(p, helpInsure, plugins);
    assert.ok(Math.abs(m - expectedRatio(p)) < 1e-9, id);
    assert.ok(m > 1, id + " average credit costs more than good");
    assert.equal(engine.creditMultiplierFor(p, helpInsure, plugins, "good"), 1);
    assert.equal(engine.creditMultiplierFor(p, helpInsure, plugins, undefined), 1);
  }
});

test("comparison list: default (Good) credit leaves full-data model prices unchanged", () => {
  const { map } = rowsByCarrier("good");
  for (const id of REAL) {
    const direct = registry.get(id).estimate(DEFAULT_INPUT).total;
    assert.equal(map.get(id).annualEstimate, direct, id);
  }
});

test("comparison list: Average credit raises each of the 10 full-data insurers by its tier ratio", () => {
  const good = rowsByCarrier("good").map;
  const avg = rowsByCarrier("average");
  for (const id of REAL) {
    const p = registry.get(id);
    const ratio = expectedRatio(p);
    const g = good.get(id).annualEstimate;
    const a = avg.map.get(id).annualEstimate;
    assert.ok(a > g, id + " should change with credit");
    assert.ok(Math.abs(a - Math.round(g * ratio * 100) / 100) <= 0.011, id + " " + a + " vs " + g * ratio);
    assert.ok(avg.map.get(id).range.low > good.get(id).range.low, id + " range low");
  }
  // model-01 backs two insurers (10 insurers total)
  const m01rows = avg.res.rows.filter((r) => r.carrierId === "model-01");
  assert.equal(m01rows.length, 2);
});

test("comparison list: estimated models keep their existing credit behavior", () => {
  const good = rowsByCarrier("good").map;
  const avg = rowsByCarrier("average").map;
  for (let i = 10; i <= 28; i++) {
    const id = "model-" + i;
    const p = registry.get(id);
    const direct = p.estimate({ ...DEFAULT_INPUT, creditProfile: "average" }).total;
    assert.equal(avg.get(id).annualEstimate, direct, id);
    assert.equal(good.get(id).annualEstimate, p.estimate({ ...DEFAULT_INPUT, creditProfile: "good" }).total, id);
  }
});

test("comparison list: calibrated estimates do not change with credit", () => {
  for (const id of REAL) {
    const cal = { [id]: { mode: "declarations", currentAnnualPremium: 4321.5, baselineInput: DEFAULT_INPUT } };
    const run = (creditProfile) =>
      engine.estimateAcrossCarriers(DEFAULT_INPUT, registry, helpInsure, { creditProfile, calibrationByCarrier: cal, anchorCarrierId: id });
    const g = run("good");
    const a = run("average");
    const gr = g.rows.filter((r) => r.carrierId === id);
    const ar = a.rows.filter((r) => r.carrierId === id);
    assert.ok(gr.length > 0);
    gr.forEach((r, i) => {
      assert.equal(ar[i].annualEstimate, r.annualEstimate, id);
      assert.notEqual(r.confidence, "Medium", id + " should be calibrated");
    });
    assert.equal(a.anchorEstimate.total, g.anchorEstimate.total, id + " anchor");
    // Other full-data models are not calibrated, so they still respond to credit.
    const other = REAL.find((x) => x !== id);
    assert.ok(a.rows.find((r) => r.carrierId === other).annualEstimate > g.rows.find((r) => r.carrierId === other).annualEstimate, other);
  }
});

const CONSTRAINTS = {
  minCoverageA: 400000,
  minCovCPct: 50,
  minLiability: 300000,
  maxAopDed: "2%",
  maxWhDed: "3%",
  requiredEndorsements: { homeProtector: true, earthquake: false, slab: false, mold: false, technology: false, waterDamage: false },
  includeMilitaryOnly: true,
  allowCallOnlyDeductibles: true,
};

function deals(creditProfile, calibrationByCarrier, anchorCarrierId = "model-01") {
  const res = engine.findBestDeals(DEFAULT_INPUT, { ...CONSTRAINTS, creditProfile, topN: 40 }, registry, helpInsure, {
    anchorCarrierId,
    calibrationByCarrier,
  });
  const map = new Map();
  for (const o of res.options) if (o.carrierId && !map.has(o.carrierId)) map.set(o.carrierId, o);
  return { res, map };
}

test("best deal: Average credit raises each full-data model, Good leaves them unchanged", () => {
  const good = deals("good");
  const avg = deals("average");
  for (const id of REAL) {
    const p = registry.get(id);
    const g = good.map.get(id);
    const a = avg.map.get(id);
    assert.ok(g && a, id);
    assert.ok(a.estimatedAnnual > g.estimatedAnnual, id);
    const ratio = expectedRatio(p);
    assert.ok(Math.abs(a.estimatedAnnual / g.estimatedAnnual - ratio) < 0.0005, id);
  }
  assert.ok(avg.res.currentEstimate > good.res.currentEstimate, "current estimate follows credit");
});

test("best deal: calibrated anchor estimate does not change with credit", () => {
  const cal = { "model-02": { mode: "declarations", currentAnnualPremium: 5000, baselineInput: DEFAULT_INPUT } };
  const g = deals("good", cal, "model-02");
  const a = deals("average", cal, "model-02");
  assert.equal(a.res.currentEstimate, g.res.currentEstimate);
  assert.equal(a.map.get("model-02").estimatedAnnual, g.map.get("model-02").estimatedAnnual);
  assert.ok(a.map.get("model-03").estimatedAnnual > g.map.get("model-03").estimatedAnnual);
});

test("selected-carrier estimate: credit multiplier applies only when uncalibrated", () => {
  for (const id of REAL) {
    const p = registry.get(id);
    const raw = p.estimate(DEFAULT_INPUT);
    const m = engine.selectedEstimateCreditMultiplier(p, raw, helpInsure, plugins, "average");
    assert.ok(m > 1, id);
    const adj = engine.applyCreditMultiplier(raw, m);
    assert.ok(Math.abs(adj.total - Math.round(raw.total * m * 100) / 100) <= 0.011, id);
    assert.equal(engine.applyCreditMultiplier(raw, engine.selectedEstimateCreditMultiplier(p, raw, helpInsure, plugins, "good")).total, raw.total);
    const cal = p.estimate(DEFAULT_INPUT, { mode: "declarations", currentAnnualPremium: 4321.5, baselineInput: DEFAULT_INPUT });
    assert.notEqual(cal.mode, "uncalibrated_range");
    assert.equal(engine.selectedEstimateCreditMultiplier(p, cal, helpInsure, plugins, "average"), 1);
    assert.equal(engine.applyCreditMultiplier(cal, 1.2), cal);
  }
  const est = registry.get("model-10");
  const e = est.estimate(DEFAULT_INPUT);
  assert.equal(engine.selectedEstimateCreditMultiplier(est, e, helpInsure, plugins, "average"), 1);
});

test("fallback: a full-data model without usable tier samples uses the average of the others", () => {
  const stripped = { ...helpInsure, policies: helpInsure.policies.filter((p) => p.insurer !== "STATE FARM LLOYDS") };
  const p = registry.get("model-02");
  const others = REAL.filter((x) => x !== "model-02").map((x) => expectedRatio(registry.get(x)));
  const mean = others.reduce((a, b) => a + b, 0) / others.length;
  assert.ok(Math.abs(engine.averageCreditMultiplier(p, stripped, plugins) - mean) < 1e-9);
});
