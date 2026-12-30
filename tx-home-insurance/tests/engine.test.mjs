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
  setCountyDataset,
  classifyForm,
  matchesFormFilter,
  resolveCountyFromZip,
  deductibleToDollars,
} from "../engine/index.js";

const dataDir = path.resolve(import.meta.dirname, "../data");
const counties = JSON.parse(fs.readFileSync(path.join(dataDir, "tx-counties.json"), "utf8"));
const shared04Tables = JSON.parse(fs.readFileSync(path.join(dataDir, "model-04-tables.json"), "utf8"));
setCountyDataset(counties);

const load = (f) => JSON.parse(fs.readFileSync(path.join(dataDir, f), "utf8"));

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
  endorsements: { homeProtector: false, earthquake: false, slab: false, mold: false, technology: false, waterDamage: false },
  discounts: { claimsFree: true, loyalty60Mo: false, multiProductBank: false, autoHomeBasic: false, multiProductVpp: false, connectedHome: false },
  creditProfile: "good",
};

test("All 9 detailed carrier models instantiate and produce valid estimates", () => {
  const models = [
    createModel01Plugin(load("model-01.json")),
    createModel02Plugin(load("model-02.json")),
    createModel03Plugin(load("model-03.json")),
    createModel04Plugin(load("model-04.json"), shared04Tables),
    createModel05Plugin(load("model-05.json"), shared04Tables),
    createModel06Plugin(load("model-06.json"), shared04Tables),
    createModel07Plugin(load("model-07.json"), shared04Tables),
    createModel08Plugin(load("model-08.json")),
    createModel09Plugin(load("model-09.json")),
  ];
  for (const m of models) {
    const est = m.estimate(baseInput);
    assert.ok(est.total > 500 && est.total < 25000, `${m.id} unexpected total $${est.total}`);
    const curve = m.windHailSensitivity(baseInput);
    assert.ok(curve.length >= 4, `${m.id} should return WH curve`);
  }
});

test("Policy form classification and like-for-like filtering", () => {
  assert.equal(classifyForm("HO-3 HO 3 - Special Form"), "HO-3");
  assert.equal(classifyForm("HW-2143"), "HO-3-eq");
  assert.equal(classifyForm("HO-3RTX Special Form"), "HO-3-eq");
  assert.equal(classifyForm("HO 00 05 ISO HO 5 - Comprehensive Form"), "HO-5");
  assert.equal(classifyForm("HV-3 High Value HO Policy"), "HV-3");
  assert.equal(classifyForm("HO-A"), "HO-A");

  assert.equal(matchesFormFilter("HO-3-eq", "HO-3", "same"), false);
  assert.equal(matchesFormFilter("HO-3-eq", "HO-3", "ho3-equivalent"), true);
  assert.equal(matchesFormFilter("HO-A", "HO-3", "ho3-equivalent"), false);
  assert.equal(matchesFormFilter("HV-3", "HO-3", "ho3-equivalent"), false);
  assert.equal(matchesFormFilter("HO-A", "HO-3", "all"), true);
});

test("County & ZIP resolution covers all 254 Texas counties", () => {
  assert.equal(Object.keys(counties.counties).length, 254);
  assert.equal(resolveCountyFromZip("76201", counties), "Denton");
  assert.equal(resolveCountyFromZip("77550", counties), "Galveston");
  assert.equal(resolveCountyFromZip("78701", counties), "Travis");
  assert.equal(resolveCountyFromZip("79901", counties), "El Paso");
  assert.equal(deductibleToDollars("2%", 400000), 8000);
  assert.equal(deductibleToDollars("$2,500", 400000), 2500);
});
