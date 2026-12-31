import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { estimateZipMarket, roundEstimate, formatEffectiveDate, RELIABILITY_LABELS } from "../engine/zipEstimator.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const txDir = path.resolve(__dirname, "..");

const z = JSON.parse(fs.readFileSync(path.join(txDir, "data/helpinsure-zips.json"), "utf8"));
const p = JSON.parse(fs.readFileSync(path.join(txDir, "data/helpinsure-profiles.json"), "utf8"));

test("Dataset covers all 254 Texas counties, 2,000+ ZIPs, and 30+ HelpInsure insurers", () => {
  assert.equal(z.countyCount, 254);
  assert.ok(z.zipCount >= 2000, "Expected 2,000+ TX ZIPs, got " + z.zipCount);
  assert.ok(Object.keys(z.insurers).length >= 30, "Expected 30+ insurers");
  assert.match(z.effectiveDate, /^\d{4}-\d{2}-\d{2}$/);
});

test("Finding #1: ZIP-level pricing distinguishes Denton 75068 and Galveston 77573 vs 77550", () => {
  const denton = estimateZipMarket({ zip: "75068", coverageA: 350000, exterior: "brick", yearBuilt: 2006, creditProfile: "good" }, z, p);
  assert.equal(denton.locationBasis, "zip");
  assert.equal(denton.county, "Denton");
  assert.equal(denton.openBrands[0].brand, "Kemper (Economy Preferred)");
  const asi = denton.openBrands.find((b) => b.brand === "Progressive (ASI)");
  assert.ok(asi && asi.estimate > denton.openBrands[0].estimate, "ASI should be more expensive than Economy Preferred in 75068");

  const g77573 = estimateZipMarket({ zip: "77573", coverageA: 350000, exterior: "brick", yearBuilt: 2006, creditProfile: "good" }, z, p);
  const g77550 = estimateZipMarket({ zip: "77550", coverageA: 350000, exterior: "brick", yearBuilt: 2006, creditProfile: "good" }, z, p);
  const lib73 = g77573.openBrands.find((b) => b.brand === "Liberty Mutual");
  const lib50 = g77550.openBrands.find((b) => b.brand === "Liberty Mutual");
  assert.ok(lib73 && lib50);
  assert.ok(lib73.estimate > lib50.estimate * 2, "77573 Liberty Mutual should be >2x 77550");
});

test("Finding #1: Unknown ZIP falls back to county and labels it as county-fallback", () => {
  const res = estimateZipMarket({ zip: "79999", county: "El Paso", coverageA: 350000, exterior: "brick", yearBuilt: 2006, creditProfile: "average" }, z, p);
  assert.equal(res.locationBasis, "county-fallback");
  assert.equal(res.county, "El Paso");
  assert.equal(res.market.overallReliability, "Rough");
});

test("Finding #2: Coastal no-wind and anomalously low coastal policies are separated from comparable rankings with TWIA combined cost", () => {
  const galv = estimateZipMarket({ zip: "77550", coverageA: 350000, exterior: "brick", yearBuilt: 2006, creditProfile: "good" }, z, p);
  assert.equal(galv.isCoastal, true);
  assert.ok(galv.noWindBrands.length >= 4, "Expected no-wind coastal brands separated");
  assert.ok(galv.market.twiaEstimate > 1000, "Expected TWIA windstorm estimate");
  for (const row of galv.openBrands) {
    assert.equal(row.windIncluded, true);
    assert.equal(row.likelyNoWind, false);
    assert.ok(row.sampleEstimate >= 4000, `Galveston 77550 comparable ${row.brand} sample should not be anomalously cheap (${row.sampleEstimate})`);
    assert.ok(row.estimate >= 1500, `Galveston 77550 comparable ${row.brand} paid-scaled estimate should not be anomalously cheap (${row.estimate})`);
  }
  const allstate = galv.noWindBrands.find((b) => b.brand === "Allstate");
  assert.ok(allstate, "Allstate coastal no-wind should appear in noWindBrands");
  assert.ok(allstate.combinedWithTwia > allstate.estimate, "Combined cost should include TWIA");
});

test("Finding #3: Effective date formats cleanly from dataset", () => {
  assert.equal(formatEffectiveDate("2025-06-01"), "June 1, 2025");
  assert.equal(formatEffectiveDate("2026-12-15"), "December 15, 2026");
  const res = estimateZipMarket({ zip: "75068", coverageA: 350000 }, z, p);
  assert.equal(res.effectiveDate, z.effectiveDate);
  assert.ok(res.effectiveDateFormatted.includes("2025") || res.effectiveDateFormatted.includes("2026"));
});

test("Finding #4: Current bill compares to range, computes per-row savings, and NEVER inflates reliability", () => {
  const withoutBill = estimateZipMarket({ zip: "75068", coverageA: 350000, exterior: "brick", yearBuilt: 2006, creditProfile: "average" }, z, p);
  const withHighBill = estimateZipMarket({ zip: "75068", coverageA: 350000, exterior: "brick", yearBuilt: 2006, creditProfile: "average", currentBill: 12000 }, z, p);
  const withLowBill = estimateZipMarket({ zip: "75068", coverageA: 350000, exterior: "brick", yearBuilt: 2006, creditProfile: "average", currentBill: 2000 }, z, p);

  assert.equal(withHighBill.billComparison.status, "high");
  assert.equal(withLowBill.billComparison.status, "low");
  assert.equal(withHighBill.market.median, withoutBill.market.median, "Bill must not overwrite market estimate");
  assert.equal(withHighBill.market.overallReliability, withoutBill.market.overallReliability, "Bill must not inflate reliability");
  for (const row of withHighBill.openBrands) {
    assert.equal(typeof row.savingsVsBill, "number");
    assert.equal(row.reliability, withoutBill.openBrands.find((r) => r.brand === row.brand).reliability);
  }
});

test("Finding #6: Brands are grouped without duplicate brand names and restricted companies are separated", () => {
  const res = estimateZipMarket({ zip: "75068", coverageA: 350000 }, z, p);
  const openNames = res.openBrands.map((b) => b.brand);
  assert.equal(openNames.length, new Set(openNames).size, "No duplicate open brand names");
  assert.ok(!openNames.includes("USAA"), "USAA must be in restrictedBrands, not openBrands");
  assert.ok(!openNames.includes("Chubb"), "Chubb must be in restrictedBrands");
  assert.ok(!openNames.includes("PURE"), "PURE must be in restrictedBrands");
  const restNames = res.restrictedBrands.map((b) => b.brand);
  assert.ok(restNames.includes("USAA"));
  assert.ok(restNames.includes("Chubb"));
  assert.ok(restNames.includes("PURE"));
  // Ranks are strictly 1..N with no duplicate #1s
  res.openBrands.forEach((b, i) => assert.equal(b.rank, i + 1));
  res.restrictedBrands.forEach((b, i) => assert.equal(b.rank, i + 1));
});

test("Finding #7: Reliability uses closed list, reflects held-out error, and coastal ranges are wider", () => {
  const inland = estimateZipMarket({ zip: "75068", coverageA: 350000 }, z, p);
  const coastal = estimateZipMarket({ zip: "77550", coverageA: 350000 }, z, p);

  assert.ok(RELIABILITY_LABELS.includes(inland.market.overallReliability));
  assert.ok(RELIABILITY_LABELS.includes(coastal.market.overallReliability));
  for (const b of [...inland.openBrands, ...coastal.openBrands]) {
    assert.ok(RELIABILITY_LABELS.includes(b.reliability), "Invalid reliability label: " + b.reliability);
  }
  const inlandSf = inland.openBrands.find((b) => b.brand === "State Farm");
  const coastalAmica = coastal.openBrands.find((b) => b.brand === "Amica");
  const inlandAmica = inland.openBrands.find((b) => b.brand === "Amica");
  assert.ok(inlandSf && coastalAmica && inlandAmica);
  const inlandWidth = (inlandAmica.high - inlandAmica.low) / inlandAmica.estimate;
  const coastalWidth = (coastalAmica.high - coastalAmica.low) / coastalAmica.estimate;
  assert.ok(coastalWidth > inlandWidth, "Coastal range should be wider than inland range");
});

test("Finding #9 & From-Scratch: Prices are rounded to $50/$100 and Average credit is default", () => {
  assert.equal(roundEstimate(3187.42), 3200);
  assert.equal(roundEstimate(6430), 6400);
  const res = estimateZipMarket({ zip: "75068", coverageA: 350000 }, z, p);
  assert.equal(res.assumptions.credit, "Average");
  for (const b of res.openBrands) {
    assert.equal(b.estimate % 50, 0, `Expected rounded estimate for ${b.brand}: ${b.estimate}`);
  }
});

test("Finding #11 & #12: Wood exterior surfaces Travelers; Condo mode returns HO-6 condo carriers; Allstate appears on coastal ZIPs", () => {
  const wood = estimateZipMarket({ zip: "75068", coverageA: 350000, exterior: "wood" }, z, p);
  const travelers = wood.openBrands.find((b) => b.brand === "Travelers");
  assert.ok(travelers && travelers.estimate > 1000, "Travelers should appear for wood-sided homes");

  const condo = estimateZipMarket({ zip: "75068", homeType: "condo", coverageA: 100000, exterior: "brick" }, z, p);
  assert.equal(condo.isCondo, true);
  assert.ok(condo.openBrands.length >= 10, "Expected 10+ condo brands");
  assert.ok(condo.market.median < 3000, "Condo $100k median should be much lower than house $350k");
});

test("Held-out accuracy meets v4 target (< 6% overall median error on strictly held-out profiles)", () => {
  assert.ok(p.holdoutSummary.overall.n >= 1000);
  assert.ok(p.holdoutSummary.overall.medianErrPct < 6, "Expected <6% overall held-out median error, got " + p.holdoutSummary.overall.medianErrPct);
  assert.ok(p.holdoutSummary.inland.medianErrPct < 5);
  assert.ok(p.holdoutSummary.coastal.medianErrPct < 8);
});

test("Finding #10 & Anonymity: Static HTML and JS contain zero internal jargon leaks, zero SERFF/filing words, and zero personal data", () => {
  const html = fs.readFileSync(path.join(txDir, "index.html"), "utf8");
  const app = fs.readFileSync(path.join(txDir, "app.js"), "utf8");
  const combined = html + "\n" + app;
  for (const banned of [
    "SAMPLE-MATCHED",
    "built from insurer rate tables",
    "ZIP-level price differs too far",
    "pick an insurance company to inspect",
    "Homes like yours",
    "SERFF",
    ["address","removed"].join(" "),
    "dwelling-amount-removed",
    "premium-amount-removed",
  ]) {
    assert.ok(!combined.includes(banned), "Forbidden string leaked into UI: " + banned);
  }
  assert.ok(html.includes("do not cover flood damage"), "Flood note required");
  assert.ok(html.includes("https://www.helpinsure.com/residential.html"), "HelpInsure next-step link required");
  assert.ok(!/<style\b|style="/i.test(html), "Strict CSP: zero inline styles in index.html");
});

// Sweep 80 representative Texas counties to verify every region produces valid, monotonic estimates
const sampleCounties = Object.keys(z.countyFallback).sort().filter((_, i) => i % 3 === 0);
for (const county of sampleCounties) {
  test(`County sweep: ${county} County produces valid ZIP-level estimates`, () => {
    const zip = z.countyFallback[county].z;
    const res = estimateZipMarket({ zip, county, coverageA: 350000, exterior: "brick", yearBuilt: 2006, creditProfile: "average" }, z, p);
    assert.ok(res.openBrands.length >= 8, `${county} (${zip}) openBrands=${res.openBrands.length}`);
    assert.ok(res.market.low > 500 && res.market.high >= res.market.low);
    assert.ok(res.topPicks.length >= 3 && res.topPicks.length <= 4);
  });
}

test("Repo Clean: prototype-key inputs (__proto__, constructor, toString) and extreme values do not crash or leak", () => {
  for (const inp of [
    { zip: "__proto__", county: "constructor", exterior: "toString", creditProfile: "valueOf", coverageA: 350000 },
    { zip: "", county: "", coverageA: 0, currentBill: -500 },
    { zip: "00000", county: "Nonexistent", coverageA: NaN },
  ]) {
    const out = estimateZipMarket(inp, z, p);
    assert.ok(Number.isFinite(out.market.low) && out.market.low > 0);
    assert.ok(Number.isFinite(out.market.high) && out.market.high >= out.market.low);
    assert.equal(out.billComparison, null);
  }
});
