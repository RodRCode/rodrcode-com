import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as eng from "../engine/index.js";
import { openBrowser, skipBrowser } from "./browser-helper.mjs";

const txDir = path.resolve(import.meta.dirname, "..");
const counties = JSON.parse(fs.readFileSync(path.join(txDir, "data/tx-counties.json"), "utf8"));

test("Encompass: a 1% deductible below the $1,000 minimum is priced as $1,000, with no price drop as coverage rises past $100,000", () => {
  eng.setCountyDataset(counties);
  const p8 = eng.createModel08Plugin(JSON.parse(fs.readFileSync(path.join(txDir, "data/model-08.json"), "utf8")));
  const base = { county: "Denton", zip: "75068", coverageA: 350000, rebuildCost: 350000, covCPct: 50, liability: 300000, medPay: 5000, aopDed: "1%", whDed: "1%", yearBuilt: 2006, ratingYear: 2026, roofAge: 10, impactClass: 0, creditProfile: "good", endorsements: {}, discounts: { claimsFree: true } };
  for (const c of [50000, 60000, 75000, 90000, 100000]) {
    const pct = p8.estimate({ ...base, coverageA: c, rebuildCost: c }).total;
    const flat = p8.estimate({ ...base, coverageA: c, rebuildCost: c, aopDed: "$1,000", whDed: "$1,000" }).total;
    assert.ok(Math.abs(pct - flat) < 0.01, c + ": 1% (" + pct + ") should equal $1,000 (" + flat + ")");
  }
  const at100 = p8.estimate({ ...base, coverageA: 100000, rebuildCost: 100000 }).total;
  const at105 = p8.estimate({ ...base, coverageA: 105000, rebuildCost: 105000 }).total;
  assert.ok(at105 >= at100 - 0.01, "price should not drop from $100,000 (" + at100 + ") to $105,000 (" + at105 + ")");
  // Unchanged where the 1% option exists in the table.
  const at350 = p8.estimate(base).total;
  assert.ok(Number.isFinite(at350) && at350 > at105);
});

test("Glossary coastal label matches the label shown on comparison cards", () => {
  const html = fs.readFileSync(path.join(txDir, "index.html"), "utf8");
  const app = fs.readFileSync(path.join(txDir, "app.js"), "utf8");
  assert.ok(app.includes("Wind & hail may need a separate policy"));
  assert.ok(html.includes("Wind &amp; hail may need a separate policy\" label"));
  assert.ok(!html.includes("Wind/hail may be separate (TWIA)\" label"));
});

test("Dollar-sign negative amounts are rejected instead of flipped positive", { skip: skipBrowser }, async () => {
  const b = await openBrowser({ width: 390, height: 844 });
  try {
    for (const v of ["$-250000", "-$250000", "-250000"]) {
      await b.set("input-cov-a", v);
      assert.match(await b.text("err-cov-a"), /between \$50,000 and \$5,000,000/, v + " -> " + (await b.value("input-cov-a")));
    }
    await b.set("input-cov-a", "$350,000.00");
    assert.equal(await b.value("input-cov-a"), "350,000");
    assert.equal(await b.text("err-cov-a"), "");
    await b.set("input-cal-premium", "$-4000");
    await b.click("btn-apply-cal");
    assert.match(await b.text("err-cal"), /between \$300 and \$100,000/);
    assert.deepEqual(b.errors, []);
  } finally {
    await b.close();
  }
});
