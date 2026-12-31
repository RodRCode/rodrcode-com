import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { estimateFlood, defaultFloodInput, FLOOD_LIMITS } from "../engine/flood.js";
import { openBrowser, skipBrowser } from "./browser-helper.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const floodData = JSON.parse(fs.readFileSync(path.join(ROOT, "data/flood-nfip-tx.json"), "utf8"));

test("Flood dataset integrity: OpenFEMA v3 TX primary-residence policies & holdout metrics", () => {
  assert.equal(floodData.version, 1);
  assert.ok(floodData.policyCount > 350000, "Expected >350k TX SFR NFIP policies");
  assert.ok(floodData.zipCount > 1400, "Expected >1,400 TX ZIPs");
  assert.ok(floodData.countyCount > 200, "Expected >200 TX counties");
  assert.match(floodData.asOfDate, /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/);
  assert.ok(floodData.holdout.holdoutPolicies > 50000);
  assert.ok(floodData.holdout.medianAbsPctError > 5 && floodData.holdout.medianAbsPctError < 30);
  assert.ok(floodData.holdout.inTypicalRangePct >= 40 && floodData.holdout.inTypicalRangePct <= 60);
});

test("Flood engine: 4 target ZIPs (75068, 77002, 77550, 78414) produce sensible ordered estimates", () => {
  const est75068 = estimateFlood(floodData, defaultFloodInput({ zip: "75068", county: "Denton", coverageA: 350000 }));
  const est77002 = estimateFlood(floodData, defaultFloodInput({ zip: "77002", county: "Harris", coverageA: 350000 }));
  const est77550 = estimateFlood(floodData, defaultFloodInput({ zip: "77550", county: "Galveston", coverageA: 350000 }));
  const est78414 = estimateFlood(floodData, defaultFloodInput({ zip: "78414", county: "Nueces", coverageA: 350000 }));

  for (const e of [est75068, est77002, est77550, est78414]) {
    assert.ok(e.low > 200 && e.low <= e.mid && e.mid <= e.high, "Valid range for " + e.zip);
    assert.equal(e.buildingCoverage, 250000);
    assert.equal(e.buildingCapped, true);
  }
  assert.equal(est75068.source, "zip");
  assert.equal(est75068.reliability, "Moderate");
  assert.equal(est77002.source, "zip_blended");
  assert.equal(est77002.reliability, "Rough");
  assert.equal(est77550.source, "zip");
  assert.equal(est78414.source, "zip");
  assert.ok(est77550.mid > est75068.mid * 2, "Galveston 77550 should be substantially higher than inland 75068");
  assert.ok(est77550.mid > est78414.mid, "Galveston 77550 should be higher than Corpus Christi 78414");
});

test("Flood engine: flood zone ordering (Zone V > Zone A > Zone X)", () => {
  const base = defaultFloodInput({ zip: "77550", county: "Galveston", coverageA: 350000 });
  const x = estimateFlood(floodData, { ...base, floodZone: "X" });
  const a = estimateFlood(floodData, { ...base, floodZone: "A" });
  const v = estimateFlood(floodData, { ...base, floodZone: "V" });
  assert.ok(x.mid < a.mid && a.mid < v.mid, `Expected X (${x.mid}) < A (${a.mid}) < V (${v.mid})`);
});

test("Flood engine: deductible monotonicity (higher deductible strictly lowers annual cost)", () => {
  const base = defaultFloodInput({ zip: "77550", county: "Galveston", coverageA: 350000 });
  const d1000 = estimateFlood(floodData, { ...base, deductible: 1000 }).mid;
  const d1250 = estimateFlood(floodData, { ...base, deductible: 1250 }).mid;
  const d2000 = estimateFlood(floodData, { ...base, deductible: 2000 }).mid;
  const d5000 = estimateFlood(floodData, { ...base, deductible: 5000 }).mid;
  const d10000 = estimateFlood(floodData, { ...base, deductible: 10000 }).mid;
  assert.ok(d1000 > d1250 && d1250 > d2000 && d2000 > d5000 && d5000 > d10000);
});

test("Flood engine: coverage, foundation, elevation, and condo adjustments", () => {
  const base = defaultFloodInput({ zip: "75068", county: "Denton", coverageA: 350000 });
  const std = estimateFlood(floodData, base);
  const lowCov = estimateFlood(floodData, { ...base, buildingCoverage: 100000, contentsCoverage: 0 });
  const basement = estimateFlood(floodData, { ...base, foundation: "basement" });
  const elevOpen = estimateFlood(floodData, { ...base, foundation: "elevated_open" });
  const elev4 = estimateFlood(floodData, { ...base, elevation: "elevated_4_plus" });
  const condo = estimateFlood(floodData, { ...base, homeType: "condo" });

  assert.ok(lowCov.mid < std.mid, "Lower coverage should reduce premium");
  assert.ok(basement.mid > std.mid, "Basement should increase premium");
  assert.ok(elevOpen.mid < std.mid, "Elevated open posts/piers should lower premium");
  assert.ok(elev4.mid < std.mid, "Raised first floor 4+ ft should lower premium");
  assert.ok(condo.mid < std.mid, "Condo unit should cost less than single-family house");
});

test("Flood engine: graceful fallbacks and invalid/negative input safety", () => {
  const countyFb = estimateFlood(floodData, { zip: "79999", county: "Denton", coverageA: 200000 });
  assert.equal(countyFb.source, "county");
  assert.equal(countyFb.reliability, "Rough");
  assert.equal(countyFb.buildingCapped, false);

  const stateFb = estimateFlood(floodData, { zip: "00000", county: "NoSuchCounty", buildingCoverage: -500, contentsCoverage: NaN });
  assert.equal(stateFb.source, "state");
  assert.equal(stateFb.reliability, "Rough");
  assert.ok(Number.isFinite(stateFb.low) && Number.isFinite(stateFb.mid) && Number.isFinite(stateFb.high));
  assert.ok(stateFb.low >= 100 && stateFb.low <= stateFb.mid && stateFb.mid <= stateFb.high);
});

test("Flood UI browser test: separate section, lazy load, options, separation from homeowners, no CSP errors", { skip: skipBrowser }, async () => {
  const b = await openBrowser({ width: 1280, height: 900 });
  try {
    await b.send("Page.navigate", { url: b.url });
    // Wait for homeowners + flood data to load
    for (let i = 0; i < 150; i++) {
      const ok = await b.ev("Boolean(document.querySelector('#flood-range-heading')?.textContent?.includes('$'))");
      if (ok) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    const initial = await b.ev(`({
      hoRange: document.getElementById("answer-heading")?.textContent?.trim(),
      floodRange: document.getElementById("flood-range-heading")?.textContent?.trim(),
      combinedEl: document.getElementById("flood-combined-box"),
      capHidden: document.getElementById("flood-cap-note")?.hidden,
      dateBadge: document.getElementById("flood-date-badge")?.textContent?.trim(),
      relBadge: document.getElementById("flood-reliability-badge")?.textContent?.trim(),
      csp: window.__csp,
    })`);

    assert.match(initial.floodRange, /\$[0-9,]+.*\$[0-9,]+/);
    assert.equal(initial.combinedEl, null, "Combined homeowners+flood box removed");
    assert.equal(initial.capHidden, false, "Cap note should show when rebuild cost is $350,000");
    assert.match(initial.dateBadge, /FEMA data as of/);
    assert.match(initial.relBadge, /Moderate|Rough/);
    assert.deepEqual(initial.csp, []);

    // Open More flood options and change zone to V + deductible to $10,000; homeowners answer MUST NOT change!
    await b.ev("document.getElementById('btn-flood-more').click()");
    assert.equal(await b.ev("document.getElementById('flood-more-panel').hidden"), false);
    await b.set("flood-zone", "V", "change");
    const afterZone = await b.ev(`({
      hoRange: document.getElementById("answer-heading")?.textContent?.trim(),
      floodRange: document.getElementById("flood-range-heading")?.textContent?.trim(),
      resetHidden: document.getElementById("btn-flood-reset")?.hidden,
    })`);
    assert.equal(afterZone.hoRange, initial.hoRange, "Changing flood options must NOT alter homeowners estimate");
    assert.notEqual(afterZone.floodRange, initial.floodRange, "Changing flood zone should update flood estimate");
    assert.equal(afterZone.resetHidden, false);

    // Reset flood options restores initial flood range
    await b.ev("document.getElementById('btn-flood-reset').click()");
    const afterReset = await b.ev("document.getElementById('flood-range-heading')?.textContent?.trim()");
    assert.equal(afterReset, initial.floodRange);

    // Switch ZIP to 77550 (Galveston) and verify flood estimate updates higher
    await b.set("input-zip", "77550", "both");
    const galvFlood = await b.ev("document.getElementById('flood-range-heading')?.textContent?.trim()");
    assert.notEqual(galvFlood, initial.floodRange);
    assert.match(galvFlood, /\$1,/);

    // Check ? help button inside flood section opens on click
    await b.ev("document.querySelector('#flood-section .help-btn').click()");
    assert.equal(await b.ev("document.getElementById('help-flood-why').hidden"), false);

    assert.deepEqual(b.errors, []);
  } finally {
    await b.close();
  }
});

test("Flood engine: prototype-key inputs (__proto__, constructor, toString) do not crash or leak", () => {
  for (const key of ["__proto__", "constructor", "toString", "valueOf", "hasOwnProperty"]) {
    const r = estimateFlood(floodData, {
      zip: key, county: key, floodZone: key, foundation: key, elevation: key, deductible: key, floors: key, homeType: key,
    });
    assert.equal(r.source, "state");
    assert.equal(r.reliability, "Rough");
    assert.ok(Number.isFinite(r.low) && Number.isFinite(r.mid) && Number.isFinite(r.high));
    assert.ok(r.low >= 100 && r.low <= r.mid && r.mid <= r.high);
  }
});
