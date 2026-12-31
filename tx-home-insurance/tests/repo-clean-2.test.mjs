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
  const at350 = p8.estimate(base).total;
  assert.ok(Number.isFinite(at350) && at350 > at105);
});

test("Coastal no-wind label is consistent between index.html and app.js", () => {
  const html = fs.readFileSync(path.join(txDir, "index.html"), "utf8");
  const app = fs.readFileSync(path.join(txDir, "app.js"), "utf8");
  assert.ok(html.includes("Policies without wind &amp; hail (you'd need a separate wind &amp; hail policy)"));
  assert.ok(app.includes("Excludes wind/hail"));
});

test("Dollar-sign negative amounts are rejected instead of flipped positive", { skip: skipBrowser }, async () => {
  const b = await openBrowser({ width: 390, height: 844 });
  try {
    await b.set("input-rebuild", "$-250000");
    await b.ev('document.getElementById("input-rebuild").dispatchEvent(new Event("blur"))');
    assert.equal(await b.value("input-rebuild"), "350,000");
    await b.set("input-bill", "$-4000");
    await b.ev('document.getElementById("input-bill").dispatchEvent(new Event("blur"))');
    assert.equal(await b.value("input-bill"), "");
    assert.deepEqual(b.errors, []);
  } finally {
    await b.close();
  }
});
