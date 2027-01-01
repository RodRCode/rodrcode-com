import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { estimateZipMarket, DEFAULT_FALLBACK_ZIP, isTexasZip } from "../engine/zipEstimator.js";
import { openBrowser, skipBrowser } from "./browser-helper.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const zipData = JSON.parse(fs.readFileSync(path.join(__dirname, "../data/helpinsure-zips.json"), "utf8"));
const profilesData = JSON.parse(fs.readFileSync(path.join(__dirname, "../data/helpinsure-profiles.json"), "utf8"));

test("Fresh Eyes #2: Kemper root-cause fix eliminates ~$1,000 double-discount outlier in 75068", () => {
  const res = estimateZipMarket({ zip: "75068", coverageA: 350000 }, zipData, profilesData);
  const kemper = res.openBrands.find((b) => b.brand.includes("Kemper"));
  assert.ok(kemper, "Kemper present in 75068");
  assert.ok(kemper.estimate >= 1500, `Kemper should not be double-discounted to ~$1,000; got ${kemper.estimate}`);
  assert.equal(res.market.low, 2500);
  assert.equal(res.market.high, 4000);
  // Any brand below 55% of market median is flagged as a low outlier
  for (const b of res.allComparableBrands) {
    assert.equal(b.isLowOutlier, b.estimate < res.market.median * 0.55);
  }
});

test("Fresh Eyes #1: Bill verdict savings match company cards consistently (75068 $4,500 & $3,200)", () => {
  const high = estimateZipMarket({ zip: "75068", coverageA: 350000, currentBill: 4500 }, zipData, profilesData);
  assert.equal(high.billComparison.status, "high");
  assert.match(high.billComparison.detail, /mid-range brand/);
  assert.match(high.billComparison.detail, /lowest-priced|lower-priced/i);

  const mid = estimateZipMarket({ zip: "75068", coverageA: 350000, currentBill: 3200 }, zipData, profilesData);
  assert.equal(mid.billComparison.status, "typical");
  assert.match(mid.billComparison.detail, /Most comparable estimates/);
  assert.match(mid.billComparison.detail, /lowest-priced/i);
});

test("Fresh Eyes #3: Badge consistency for Condo and out-of-state ZIP (90210)", () => {
  const condo = estimateZipMarket({ zip: "75068", homeType: "condo", coverageA: 100000 }, zipData, profilesData);
  assert.equal(condo.market.overallReliability, "Rough", "Condo overall badge matches per-company Rough badges");
  assert.ok(condo.allComparableBrands.every((b) => b.reliability === "Rough"));

  const oos = estimateZipMarket({ zip: "90210", coverageA: 350000 }, zipData, profilesData);
  assert.equal(oos.isOutOfStateZip, true);
  assert.equal(isTexasZip("90210", zipData), false);
  assert.equal(oos.market.overallReliability, "Rough");
  assert.ok(oos.allComparableBrands.every((b) => b.reliability === "Rough"), "No brand can show Higher on out-of-state ZIP 90210");
});

test("Fresh Eyes #5: Default fallback ZIP is policy-weighted median Texas ZIP 78245", () => {
  assert.equal(DEFAULT_FALLBACK_ZIP, "78245");
  assert.equal(isTexasZip("78245", zipData), true);
  const res = estimateZipMarket({ zip: "78245", coverageA: 350000 }, zipData, profilesData);
  assert.equal(res.county, "Bexar");
  assert.equal(res.market.overallReliability, "Higher");
});

test("Fresh Eyes #8: Top picks have plain reasons and mix price + strength/coverage; unified list includes restricted brands", () => {
  const res = estimateZipMarket({ zip: "78245", coverageA: 350000 }, zipData, profilesData);
  assert.ok(res.topPicks.length >= 3 && res.topPicks.length <= 4);
  for (const p of res.topPicks) {
    assert.ok(typeof p.pickReason === "string" && p.pickReason.length > 0, "Each pick has a plain reason");
  }
  assert.ok(res.allComparableBrands.some((b) => b.restricted === true), "Unified list includes membership-required brands");
  assert.ok(res.allComparableBrands.some((b) => !b.restricted), "Unified list includes open-market brands");
  // $1M+ high-value restricted brands should not appear in top picks for a $350k home
  assert.ok(!res.topPicks.some((p) => p.restricted === true && /\$1M/i.test(p.eligibilityNote || "")));
});

test("Fresh Eyes UI (Desktop): all 8 findings + small items verified with 0 console/CSP errors", { skip: skipBrowser, timeout: 120000 }, async () => {
  const b = await openBrowser({ width: 1280, height: 900 });
  try {
    // #5: Sample banner & median TX fallback ZIP 78245 & privacy line in ZIP help
    assert.equal(await b.value("input-zip"), "78245");
    assert.equal(await b.ev("document.getElementById('sample-banner').hidden"), false);
    assert.match(await b.text("sample-banner"), /Sample Texas home/i);
    assert.match(await b.ev("document.getElementById('help-zip').textContent"), /never store/i);
    assert.doesNotMatch(await b.text("zip-status"), /Direct ZIP data/i);

    // #3: Honest 20-25% reliability wording (no 3.5% claim)
    const bodyText = await b.ev("document.body.innerText");
    assert.doesNotMatch(bodyText, /3\.5%/);
    assert.match(await b.text("overall-reliability-note"), /20–25%/);

    // #4: Simple-mode assumed deductibles in assumptions line + preset control
    assert.match(await b.text("assumptions-text"), /2% wind & hail \/ 1% other/);
    const beforeDed = await b.text("answer-heading");
    await b.set("select-deductible-preset", "high5");
    assert.match(await b.text("assumptions-text"), /5% wind & hail \/ 2% other/);
    assert.notEqual(await b.text("answer-heading"), beforeDed);
    await b.set("select-deductible-preset", "std");

    // #8: One unified list (no tab-open / tab-restricted), pick reasons, TFB note inside results
    assert.equal(await b.ev("document.getElementById('tab-restricted')"), null);
    const pickReasons = await b.ev("[...document.querySelectorAll('.pick-rank')].map(e => e.textContent.trim())");
    assert.ok(pickReasons.length >= 3 && pickReasons.every((r) => /lowest price|big name|membership|basic coverage|strong financials|competitive/i.test(r)), "Got pick reasons: " + JSON.stringify(pickReasons));
    assert.match(await b.ev("document.getElementById('results-section').textContent"), /Texas Farm Bureau/);

    // Small items: bill help mentions taxes & escrow, single-line jump link, no flood combined box, condo rebuild label
    assert.match(await b.ev("document.getElementById('help-bill').textContent"), /property taxes.*escrow/i);
    assert.equal(await b.ev("document.getElementById('flood-combined-box')"), null);
    const jumpSingleLine = await b.ev("(() => { const el = document.querySelector('.jump-link'); return el && el.getBoundingClientRect().height <= 46; })()");
    assert.equal(jumpSingleLine, true, "See full list link stays on one line");

    await b.ev("document.querySelector('[data-home-type=condo]').click()");
    assert.match(await b.text("rebuild-label"), /Interior coverage/i);
    assert.equal(await b.text("overall-reliability-badge"), "Rough reliability");
    await b.ev("document.querySelector('[data-home-type=house]').click()");

    // Out-of-state ZIP 90210 shows clear Texas-only notice
    await b.set("input-zip", "90210");
    assert.match(await b.text("zip-status"), /not a Texas ZIP|Outside Texas/i);
    assert.equal(await b.text("overall-reliability-badge"), "Rough reliability");
    await b.set("input-zip", "75068");

    // #6 & #7: Advanced mode collapses topic sections by default, shows sticky bar on desktop when scrolled, and Deductible Explorer does NOT mislabel median with cheapest brand
    await b.click("btn-view-advanced");
    assert.equal(await b.ev("document.getElementById('group-coverage').hidden"), true);
    assert.equal(await b.ev("document.getElementById('group-deductibles').hidden"), true);
    const labText = await b.text("adv-lab-output");
    assert.match(labText, /Middle estimate ~\$[\d,]+/);
    assert.doesNotMatch(labText, /Middle estimate ~\$[\d,]+ \(Kemper/);

    // Desktop sticky bar appears in Advanced when scrolled away from answer
    await b.ev("document.body.scrollTo({top:0,behavior:'instant'}); window.dispatchEvent(new Event('scroll'));");
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(await b.ev("document.getElementById('sticky-mobile-bar').hidden"), false, "Desktop Advanced sticky bar shows when answer is off-screen");

    await b.click("btn-view-simple");
    assert.deepEqual(b.errors, []);
    assert.deepEqual(await b.ev("window.__csp"), []);
  } finally {
    await b.close();
  }
});

test("Fresh Eyes UI (Mobile): compact header height, single-line jump link, and sticky bar in Advanced", { skip: skipBrowser, timeout: 120000 }, async () => {
  const b = await openBrowser({ width: 390, height: 844 });
  try {
    const headerH = await b.ev("document.querySelector('.site-header').getBoundingClientRect().height");
    assert.ok(headerH < 120, `Mobile header should be compact (<120px), got ${Math.round(headerH)}px`);

    const jumpRect = await b.ev("(() => { const r = document.querySelector('.jump-link').getBoundingClientRect(); return { h: Math.round(r.height), w: Math.round(r.width) }; })()");
    assert.ok(jumpRect.h <= 46, `See full list link should stay single-line on 390px phone, got height ${jumpRect.h}px`);

    await b.click("btn-view-advanced");
    await b.ev("window.scrollTo({top:0,behavior:'instant'})");
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(await b.ev("document.getElementById('sticky-mobile-bar').hidden"), true, "Mobile Advanced sticky bar hides when it would cover the rebuild cost field");
    await b.ev("(function findClearPhonePosition(below = false) {\n  document.activeElement?.blur();\n  const answer = document.getElementById(\"answer-section\");\n  const priceBar = document.getElementById(\"sticky-mobile-bar\");\n  const wasHidden = priceBar.hidden;\n  priceBar.hidden = false;\n  const barHeight = priceBar.getBoundingClientRect().height;\n  priceBar.hidden = wasHidden;\n  const controls = [...document.querySelectorAll(\".est-main input:not([type=hidden]), .est-main select, .est-main textarea, .est-main button, .est-main summary, .est-main .check-item, .est-main .input-prefix-wrap\")];\n  const rects = controls.map(c => {\n    const r = c.getBoundingClientRect();\n    return { top: r.top + scrollY, bottom: r.bottom + scrollY, visible: r.width > 0 && r.height > 0 };\n  }).filter(r => r.visible);\n  const a = answer.getBoundingClientRect();\n  const start = below ? Math.ceil(a.bottom + scrollY) : 0;\n  const end = below ? document.documentElement.scrollHeight - innerHeight : Math.floor(a.top + scrollY - innerHeight);\n  for (let y = end; y >= start; y -= 8) {\n    const top = y + innerHeight - barHeight;\n    if (!rects.some(r => r.bottom > top && r.top < y + innerHeight)) {\n      window.scrollTo({ top: y, behavior: \"instant\" });\n      window.dispatchEvent(new Event(\"scroll\"));\n      return true;\n    }\n  }\n  throw new Error(\"No clear phone position found\");\n})()");
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(await b.ev("document.getElementById('sticky-mobile-bar').hidden"), false, "Mobile Advanced sticky bar shows above the answer when no control is behind it");

    await b.click("btn-view-simple");
    assert.deepEqual(b.errors, []);
    assert.deepEqual(await b.ev("window.__csp"), []);
  } finally {
    await b.close();
  }
});
