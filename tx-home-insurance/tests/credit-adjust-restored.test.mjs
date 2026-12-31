import test from "node:test";
import assert from "node:assert/strict";
import * as engine from "../engine/index.js";
import { HOME, allPlugins, carrier, carrierData, compare, deals, helpInsure } from "./helpers.mjs";

const REAL = ["model-01", "model-02", "model-04", "model-05", "model-06", "model-07", "model-08", "model-09"];
const detailed = REAL.map(carrier);

function expectedRatio(p) {
  const names = p.helpInsureNames.map((n) => n.toUpperCase());
  const rows = helpInsure.policies.filter((x) => names.includes(x.insurer.toUpperCase()));
  assert.ok(rows.length > 0, p.id);
  return rows.reduce((a, x) => a + x.avgCreditRate / x.goodCreditRate, 0) / rows.length;
}
const calibration = (amount = 4321.5, creditProfile = "good") => ({
  mode: "declarations",
  currentAnnualPremium: amount,
  baselineInput: { ...HOME, creditProfile },
});
const rows = (creditProfile, anchor = carrier("model-01"), cal) => {
  const res = compare(HOME, allPlugins, { anchor, calibration: cal, creditProfile });
  return { res, map: new Map([...res.rows, ...(res.unvalidatedRows ?? [])].map((r) => [r.carrierId, r])) };
};
const constraints = {
  minCoverageA: 400000,
  minCovCPct: 50,
  minLiability: 300000,
  maxAopDedDollars: 8000,
  maxWhDedDollars: 12000,
  requiredEndorsements: { homeProtector: true },
  includeCallOnlyDeductibles: true,
  topN: 40,
};
function search(creditProfile, anchor = carrier("model-01"), cal) {
  const res = deals(HOME, allPlugins, { ...constraints, creditProfile }, { anchor, calibration: cal });
  const byName = new Map([...res.detailedOptions, ...res.estimatedOptions].map((o) => [o.insurer, o]));
  const map = new Map(allPlugins.filter((p) => byName.has(p.name)).map((p) => [p.id, byName.get(p.name)]));
  return { res, map };
}
function assertAdjusted(p, good, average) {
  assert.ok(average > good, p.id + " average credit should cost more");
  if (p.id === "model-08") {
    // model-08 uses its own published policy-group credit factors.
    assert.ok(Math.abs(average / good - expectedRatio(p)) < 0.02, p.id);
  } else {
    assert.ok(Math.abs(average - good * expectedRatio(p)) <= 0.5, p.id + " " + average + " vs " + good * expectedRatio(p));
  }
}

test("credit multipliers match each carrier's public sample-rate tier ratio", () => {
  for (const p of detailed) {
    const m = engine.averageCreditMultiplier(p, helpInsure, allPlugins);
    assert.ok(Math.abs(m - expectedRatio(p)) < 1e-9, p.id);
    assert.ok(m > 1, p.id);
    assert.equal(engine.getCreditMultiplier(p.id, "good"), 1);
    assert.ok(Math.abs(engine.getCreditMultiplier(p.id, "average") - expectedRatio(p)) < 1e-9, p.id);
  }
});

test("comparison list: default (Good) credit leaves full-data model prices unchanged", () => {
  const { map } = rows("good");
  const { creditProfile, ...unspecified } = HOME;
  for (const id of REAL) {
    const direct = carrier(id).estimate({ ...unspecified, creditProfile: "good" }).total;
    assert.equal(map.get(id).estimatedAnnual, direct, id);
    assert.equal(carrier(id).estimate(unspecified).total, direct, id);
  }
});

test("comparison list: Average credit raises each of the 10 full-data insurers by its tier ratio", () => {
  const good = rows("good").map;
  const avg = rows("average");
  for (const id of REAL) {
    const g = good.get(id), a = avg.map.get(id);
    assertAdjusted(carrier(id), g.estimatedAnnual, a.estimatedAnnual);
    assert.ok(a.range.low > g.range.low, id + " range low");
  }
  // model-01 backs two insurers (10 insurers total), shown as one combined option.
  assert.deepEqual(carrier("model-01").helpInsureNames, ["LIBERTY MUTUAL PERSONAL INSURANCE COMPANY", "PEERLESS INDEMNITY INSURANCE COMPANY"]);
  assert.equal(avg.res.rows.filter((r) => r.carrierId === "model-01").length, 1);
  assert.match(avg.map.get("model-01").insurer, /Liberty Mutual/);
});

test("comparison list: estimated models keep their existing credit behavior", () => {
  const good = rows("good").map;
  const avg = rows("average").map;
  for (let i = 10; i <= 28; i++) {
    const id = "model-" + i;
    const p = carrier(id);
    const g = p.estimate({ ...HOME, creditProfile: "good" }).total;
    const a = p.estimate({ ...HOME, creditProfile: "average" }).total;
    assert.equal(avg.get(id).estimatedAnnual, a, id);
    assert.equal(good.get(id).estimatedAnnual, g, id);
    const f = carrierData(id).creditFactors;
    if (f.average === f.good) assert.equal(a, g, id);
    else assert.ok(a > g, id);
    assert.ok(Math.abs(a / g - f.average / f.good) < 0.03, id + " credit factor");
  }
});

test("comparison list: calibrated estimates do not change with credit", () => {
  for (const p of allPlugins) {
    for (const baselineCredit of ["good", "average"]) {
      const cal = calibration(4321.5, baselineCredit);
      const g = rows("good", p, cal);
      const a = rows("average", p, cal);
      const gr = g.map.get(p.id), ar = a.map.get(p.id);
      assert.ok(Math.abs(gr.estimatedAnnual - 4321.5) <= 0.01, p.id);
      assert.equal(ar.estimatedAnnual, gr.estimatedAnnual, p.id);
      assert.equal(a.res.anchorEstimate, g.res.anchorEstimate, p.id);
      assert.equal(gr.confidence, p.isEstimated || !gr.validated ? "Low" : "High", p.id);
    }
    const cal = calibration();
    const other = p.id === "model-01" ? "model-02" : "model-01";
    assert.ok(rows("average", p, cal).map.get(other).estimatedAnnual > rows("good", p, cal).map.get(other).estimatedAnnual, other);
  }
});

test("lowest-price search: Average credit raises each full-data model, Good leaves them unchanged", () => {
  const good = search("good");
  const avg = search("average");
  for (const p of detailed) {
    const g = good.map.get(p.id), a = avg.map.get(p.id);
    assert.ok(g && a, p.id);
    assert.equal(g.estimatedAnnual, p.estimate({ ...g.recommendedInput, creditProfile: "good" }).total, p.id);
    assertAdjusted(p, g.estimatedAnnual, a.estimatedAnnual);
  }
  assert.ok(avg.res.currentEstimate > good.res.currentEstimate);
});

test("lowest-price search: calibrated anchor estimate does not change with credit", () => {
  for (const id of REAL) {
    const p = carrier(id), cal = calibration(5000);
    const g = search("good", p, cal);
    const a = search("average", p, cal);
    assert.equal(a.res.currentEstimate, g.res.currentEstimate, id);
    assert.equal(a.map.get(id).estimatedAnnual, g.map.get(id).estimatedAnnual, id);
  }
});

test("selected-carrier estimate: credit multiplier applies only when uncalibrated", () => {
  for (const p of allPlugins) {
    for (const baseCredit of ["good", "average"]) {
      const cal = calibration(4321.5, baseCredit);
      assert.equal(
        p.estimate({ ...HOME, creditProfile: "average" }, cal).total,
        p.estimate({ ...HOME, creditProfile: "good" }, cal).total,
        p.id
      );
      const changed = { ...HOME, coverageA: 500000, rebuildCost: 500000 };
      const g = p.estimate({ ...changed, creditProfile: "good" }, cal);
      const a = p.estimate({ ...changed, creditProfile: "average" }, cal);
      assert.equal(a.total, g.total, p.id + " calibrated what-if");
      assert.ok(g.total > 4321.5, p.id + " calibrated estimate still responds to coverage");
    }
  }
  for (const p of detailed) {
    const raw = p.estimate(HOME);
    const selected = p.estimate({ ...HOME, creditProfile: "average" });
    assertAdjusted(p, raw.total, selected.total);
    const cal = p.estimate(HOME, calibration());
    assert.equal(engine.selectedEstimateCreditMultiplier(p, cal, helpInsure, allPlugins, "average"), 1);
    assert.equal(engine.applyCreditMultiplier(cal, 1.2), cal);
  }
});

test("fallback: a full-data model without usable tier samples uses the average of the others", () => {
  const p = carrier("model-02");
  const stripped = { ...helpInsure, policies: helpInsure.policies.filter((x) => x.insurer !== "STATE FARM LLOYDS") };
  const others = Array.from({ length: 9 }, (_, i) => "model-0" + (i + 1)).filter((x) => x !== "model-02").map((x) => expectedRatio(carrier(x)));
  const mean = others.reduce((a, b) => a + b, 0) / others.length;
  assert.ok(Math.abs(engine.averageCreditMultiplier(p, stripped, allPlugins) - mean) < 1e-9);
});
