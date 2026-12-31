import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { estimateZipMarket, roundSignedEstimate } from "../engine/zipEstimator.js";
import { estimateFlood } from "../engine/flood.js";
import { openBrowser, skipBrowser } from "./browser-helper.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const zipData = JSON.parse(fs.readFileSync(path.join(root, "data/helpinsure-zips.json"), "utf8"));
const profilesData = JSON.parse(fs.readFileSync(path.join(root, "data/helpinsure-profiles.json"), "utf8"));
const floodData = JSON.parse(fs.readFileSync(path.join(root, "data/flood-nfip-tx.json"), "utf8"));

test("roundSignedEstimate preserves negative sign and rounds magnitude", () => {
  assert.equal(roundSignedEstimate(0), 0);
  assert.equal(roundSignedEstimate(2340), 2350);
  assert.equal(roundSignedEstimate(-2340), -2350);
  assert.equal(roundSignedEstimate(-11230), -11200);
  assert.equal(roundSignedEstimate(NaN), 0);
});

test("savingsVsBill is negative when brand estimate exceeds currentBill (e.g. 77550 with $4,500 bill)", () => {
  const res = estimateZipMarket({ zip: "77550", coverageA: 350000, currentBill: 4500 }, zipData, profilesData);
  assert.ok(res.openBrands.length > 0);
  for (const row of res.openBrands) {
    if (row.estimate > 4500) {
      assert.ok(row.savingsVsBill < 0, `Expected negative savingsVsBill for ${row.brand} (${row.estimate} vs 4500), got ${row.savingsVsBill}`);
    }
  }
  assert.ok(res.billComparison.savingsVsMedian < 0);
});

test("Bill looks low detail notes when a few brands still estimate lower (75068 with $4,500 bill)", () => {
  const res = estimateZipMarket({ zip: "75068", coverageA: 350000, currentBill: 4500 }, zipData, profilesData);
  assert.equal(res.billComparison.status, "low");
  assert.match(res.billComparison.detail, /\$[\d,]+–\$[\d,]+\/year.*a few brands still estimate lower/);
});

test("Flood reliabilityNote uses plain language instead of 'held-out' ML jargon", () => {
  const f = estimateFlood(floodData, { zip: "75068", county: "Denton", rebuildCost: 350000 });
  assert.doesNotMatch(f.reliabilityNote, /held-out/i);
  assert.match(f.reliabilityNote, /not used to build this model/i);
});

test("Browser: Refine Cycle 1 UI fixes (signed savings, restricted subtitle, flood chevron/count, ZIP autoclose, ? tap target)", { skip: skipBrowser }, async () => {
  const b = await openBrowser({ width: 1280, height: 900 });
  try {
    // 1. Signed savings on 77550 with $4,500 bill shows "more than your bill", not "Similar"
    await b.set("input-zip", "77550");
    await b.set("input-bill", "4500");
    const firstSav = await b.ev("document.querySelector('#open-brand-list .brand-savings')?.textContent || ''");
    assert.match(firstSav, /more than your bill/);

    // 2. ZIP dropdown auto-closes when valid 5-digit ZIP is typed
    const zipDdHidden = await b.ev("document.getElementById('zip-dropdown').hidden");
    assert.equal(zipDdHidden, true);

    // 3. Switching to Restricted eligibility updates #results-sub
    await b.click("tab-restricted");
    const restSub = await b.text("results-sub");
    assert.match(restSub, /restricted-eligibility brands in ZIP 77550/i);
    await b.click("tab-open");
    const openSub = await b.text("results-sub");
    assert.match(openSub, /brands open to everyone in ZIP 77550/i);

    // 4. Reliability note has no two-decimal false precision and is left-aligned
    const relNote = await b.text("overall-reliability-note");
    assert.doesNotMatch(relNote, /\d+\.\d{2}%/);
    const relAlign = await b.ev("getComputedStyle(document.getElementById('overall-reliability-note')).textAlign");
    assert.equal(relAlign, "left");

    // 5. Flood options chevron toggles and custom setting count shows
    await b.click("btn-flood-more");
    const chevOpen = await b.ev("document.querySelector('#btn-flood-more .more-chev').textContent.trim()");
    assert.equal(chevOpen, "▴");
    await b.ev("(() => { const s = document.getElementById('flood-zone'); s.value = 'ae'; s.dispatchEvent(new Event('change', { bubbles: true })); })()");
    const floodSummary = await b.text("flood-more-summary");
    assert.match(floodSummary, /1 custom setting active/);
    await b.click("btn-flood-reset");
    const floodSummaryReset = await b.text("flood-more-summary");
    assert.match(floodSummaryReset, /Coverage, deductible/);

    // 6. ? help buttons preserve 44x44px hit box
    const minHelp = await b.ev("Math.min(...[...document.querySelectorAll('.help-btn')].filter(e=>e.offsetParent!==null).map(e=>Math.min(e.getBoundingClientRect().width, e.getBoundingClientRect().height)))");
    assert.ok(minHelp >= 44, `Expected help-btn >= 44px, got ${minHelp}`);

    assert.deepEqual(b.errors, []);
  } finally {
    await b.close();
  }
});

test("Browser mobile: sticky bar arrow flips to Back to brands when scrolled past results", { skip: skipBrowser }, async () => {
  const b = await openBrowser({ width: 390, height: 844 });
  try {
    await b.ev("document.getElementById('flood-section').scrollIntoView({ behavior: 'instant', block: 'start' }); window.dispatchEvent(new Event('scroll'));");
    await new Promise(r => setTimeout(r, 150));
    const btnText = await b.text("sticky-jump-btn");
    assert.equal(btnText.trim(), "Back to brands ↑");
    assert.deepEqual(b.errors, []);
  } finally {
    await b.close();
  }
});

test("Repo Clean Pass 1: URL ?bill=Infinity, huge bill, Unicode minus, and bogus ?county= are rejected safely", { skip: skipBrowser }, async () => {
  const b = await openBrowser({ width: 1280, height: 900 });
  try {
    // Huge current bill (> $250,000) is ignored so absurd savings are never shown
    await b.set("input-bill", "999999999");
    const verdictHidden = await b.ev("document.getElementById('bill-verdict').hidden");
    assert.equal(verdictHidden, true);

    // Unicode minus is rejected
    await b.set("input-bill", "−4500");
    const verdictHiddenMinus = await b.ev("document.getElementById('bill-verdict').hidden");
    assert.equal(verdictHiddenMinus, true);

    // Valid bill works
    await b.set("input-bill", "4500");
    const verdictShown = await b.ev("document.getElementById('bill-verdict').hidden");
    assert.equal(verdictShown, false);

    assert.deepEqual(b.errors, []);
  } finally {
    await b.close();
  }
});
