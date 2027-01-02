import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { estimateZipMarket, roundEstimate, roundSignedEstimate, describeBillComparison, chooseTopPicks } from "../engine/zipEstimator.js";
import * as da from "../engine/detailAdjust.js";
import { recommendedCoverage } from "../engine/coverageDefaults.js";
import { openBrowser, skipBrowser } from "./browser-helper.mjs";

const root = new URL("..", import.meta.url);
const realFetch = globalThis.fetch;
// Only local data files are served from disk; browser-test DevTools calls still use the real fetch.
globalThis.fetch = async (u, o) => String(u).startsWith("./") ? new Response(fs.readFileSync(new URL(String(u), root)), { status: 200 }) : realFetch(u, o);
const readJson = (rel) => JSON.parse(fs.readFileSync(new URL(rel, root), "utf8"));

function pageDetailChoices() {
  const src = fs.readFileSync(new URL("app.js", root), "utf8");
  const slice = src.slice(src.indexOf("function quantileOf"), src.indexOf("function renderDetailStatus(result)"));
  const ctx = vm.createContext({
    fmtDollars: (n) => "$" + Math.round(n).toLocaleString("en-US"),
    roundEstimate, roundSignedEstimate, describeBillComparison, chooseTopPicks, ...da,
    detailChoice: () => ctx.current,
  });
  vm.runInContext(slice + "\nthis.applyDetailChoices = applyDetailChoices;", ctx);
  return ctx;
}

test("Repo Clean 2027-01-01: bill message keeps the middle-range wording after coverage defaults change prices", async () => {
  await da.loadDetailedModels();
  const z = readJson("data/helpinsure-zips.json");
  const p = readJson("data/helpinsure-profiles.json");
  const ctx = pageDetailChoices();
  for (const [coverageA, bill, word] of [[600000, 9000, "higher than the middle range"], [600000, 2000, "lower than the middle range"], [900000, 6000, "middle of typical estimates"]]) {
    const inp = { zip: "78245", coverageA, yearBuilt: 2006, exterior: "brick", aopDed: "1%", whDed: "2%", roofAge: 10, currentBill: bill, applyAdvancedAdjustments: true, discounts: { claimsFree: true } };
    const r0 = estimateZipMarket(inp, z, p);
    ctx.current = { covCPct: 50, otherStructuresPct: 10, lossOfUsePct: 20, ...recommendedCoverage(coverageA, "house") };
    const r = ctx.applyDetailChoices(r0, inp);
    assert.ok(r.detailStatus.changedRows > 0, "coverage defaults should change detailed prices at " + coverageA);
    assert.match(r.billComparison.headline, new RegExp(word), coverageA + " bill " + bill);
    assert.doesNotMatch(r.billComparison.headline + " " + r.billComparison.detail, /looks higher than typical|looks lower than typical|right in the typical range|most comparable estimates \(/i);
  }
});

test("Repo Clean 2027-01-01: 'Unusually low' labels match the prices after coverage defaults change them", async () => {
  await da.loadDetailedModels();
  const z = readJson("data/helpinsure-zips.json");
  const p = readJson("data/helpinsure-profiles.json");
  const ctx = pageDetailChoices();
  let checked = 0;
  for (const zip of ["75060", "75062", "75220", "75410", "77002", "78245"]) {
    for (const coverageA of [600000, 800000, 1200000]) {
      const inp = { zip, coverageA, yearBuilt: 2006, exterior: "brick", aopDed: "1%", whDed: "2%", roofAge: 10, applyAdvancedAdjustments: true, discounts: { claimsFree: true } };
      ctx.current = { covCPct: 50, otherStructuresPct: 10, lossOfUsePct: 20, ...recommendedCoverage(coverageA, "house") };
      const r = ctx.applyDetailChoices(estimateZipMarket(inp, z, p), inp);
      if (!r.detailStatus.changedRows) continue;
      checked++;
      for (const row of [...r.openBrands, ...r.restrictedBrands]) {
        assert.equal(row.isLowOutlier, Boolean(r.market.median > 0 && row.estimate < r.market.median * 0.55), zip + " " + coverageA + " " + row.brand);
      }
    }
  }
  assert.ok(checked >= 10, "expected detailed price changes, got " + checked);
});

test("Repo Clean 2027-01-01: describeBillComparison returns null without a bill", () => {
  assert.equal(describeBillComparison(null, 1000, 1200, 1400, []), null);
});

test("Repo Clean 2027-01-01: page does not claim nothing leaves the browser, and placeholders use the default ZIP", () => {
  const html = fs.readFileSync(new URL("index.html", root), "utf8");
  assert.doesNotMatch(html, /Nothing leaves your browser/i);
  assert.doesNotMatch(html, /100% In-Browser/i);
  assert.doesNotMatch(html, /ZIP 75068/);
  assert.match(html, /ZIP 78245 \(Bexar County\)/);
});

test("Repo Clean 2027-01-01 UI: bill verdict at a $600,000 rebuild uses the middle-range wording", { skip: skipBrowser, timeout: 120000 }, async () => {
  const b = await openBrowser({ width: 1280, height: 900 });
  try {
    await b.set("input-rebuild", "600000");
    await b.set("input-bill", "9000");
    await new Promise((r) => setTimeout(r, 1200));
    assert.match(await b.text("bill-verdict-headline"), /middle range/);
    assert.deepEqual(b.errors, []);
  } finally {
    await b.close();
  }
});

test("Repo Clean 2027-01-01: 'Lowest price' pick matches the cheapest standard company after coverage defaults change prices", async () => {
  await da.loadDetailedModels();
  const z = readJson("data/helpinsure-zips.json");
  const p = readJson("data/helpinsure-profiles.json");
  const ctx = pageDetailChoices();
  const inp = { zip: "75060", coverageA: 800000, yearBuilt: 2006, exterior: "brick", aopDed: "1%", whDed: "2%", roofAge: 10, applyAdvancedAdjustments: true, discounts: { claimsFree: true } };
  ctx.current = { covCPct: 50, otherStructuresPct: 10, lossOfUsePct: 20, ...recommendedCoverage(800000, "house") };
  const r = ctx.applyDetailChoices(estimateZipMarket(inp, z, p), inp);
  assert.ok(r.detailStatus.changedRows > 0);
  const pick = r.topPicks.find((x) => x.pickReason === "Lowest price");
  const lowestStd = r.openBrands.find((x) => !x.isBasicCoverage && !x.isLowOutlier);
  assert.ok(pick && lowestStd);
  assert.equal(pick.brand, lowestStd.brand);
  assert.equal(pick.estimate, lowestStd.estimate);
});
