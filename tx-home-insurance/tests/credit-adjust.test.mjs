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
  setCreditRatiosFromSample,
} from "../engine/index.js";

const dataDir = path.resolve(import.meta.dirname, "../data");
const counties = JSON.parse(fs.readFileSync(path.join(dataDir, "tx-counties.json"), "utf8"));
const helpInsure = JSON.parse(fs.readFileSync(path.join(dataDir, "helpinsure-sample-rates.json"), "utf8"));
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
};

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
setCreditRatiosFromSample(helpInsure, models);

test("Average credit raises uncalibrated estimates for all 9 detailed models", () => {
  for (const m of models) {
    const good = m.estimate({ ...baseInput, creditProfile: "good" }).total;
    const avg = m.estimate({ ...baseInput, creditProfile: "average" }).total;
    assert.ok(avg > good, `${m.id}: average ($${avg}) should exceed good ($${good})`);
    const pct = ((avg - good) / good) * 100;
    assert.ok(pct >= 2 && pct <= 25, `${m.id}: credit bump ${pct.toFixed(1)}% out of expected 2-25% band`);
  }
});

test("Calibrated estimates are anchored to user premium regardless of credit tier", () => {
  for (const m of models) {
    const cal = { mode: "declarations", currentAnnualPremium: 4500, baselineInput: { ...baseInput, creditProfile: "good" } };
    const estGood = m.estimate({ ...baseInput, creditProfile: "good" }, cal).total;
    assert.ok(Math.abs(estGood - 4500) <= 0.01, `${m.id} calibrated should equal $4,500, got $${estGood}`);
  }
});
