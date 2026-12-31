import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { estimateZipMarket, resolveRateTrendFactor } from "../engine/zipEstimator.js";
import { RATE_TRENDS } from "../engine/rateTrends.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

const zipData = JSON.parse(fs.readFileSync(path.join(root, "data/helpinsure-zips.json"), "utf8"));
const profiles = JSON.parse(fs.readFileSync(path.join(root, "data/helpinsure-profiles.json"), "utf8"));
const trendsJson = JSON.parse(fs.readFileSync(path.join(root, "data/rate-trends.json"), "utf8"));

test("rate-trends.json and engine/rateTrends.js are in sync and cover all estimator insurers", () => {
  assert.deepEqual(RATE_TRENDS, trendsJson);
  assert.match(trendsJson.asOfDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(trendsJson.asOfLabel, /^[A-Z][a-z]+ \d{4}$/);
  assert.ok(Array.isArray(trendsJson.clamp) && trendsJson.clamp.length === 2);
  const [lo, hi] = trendsJson.clamp;
  assert.ok(lo >= 0.5 && hi <= 2.0 && lo < hi);
  assert.ok(Number.isFinite(trendsJson.marketFallbackFactor) && trendsJson.marketFallbackFactor >= lo && trendsJson.marketFallbackFactor <= hi);

  for (const id of Object.keys(zipData.insurers)) {
    const entry = trendsJson.insurers[id];
    assert.ok(entry, `Missing rate-trend entry for insurer ${id}`);
    assert.ok(Number.isFinite(entry.factor) && entry.factor >= lo && entry.factor <= hi, `Invalid factor for ${id}: ${entry.factor}`);
    assert.ok(["county", "statewide", "zero", "market-fallback"].includes(entry.basis), `Unexpected basis for ${id}: ${entry.basis}`);
    if (entry.basis === "county") {
      assert.ok(entry.counties && Object.keys(entry.counties).length > 50, `Expected county map for ${id}`);
      for (const [c, cf] of Object.entries(entry.counties)) {
        assert.ok(Number.isFinite(cf) && cf >= lo && cf <= hi, `Invalid county factor ${id}/${c}=${cf}`);
      }
    }
  }
});

test("resolveRateTrendFactor uses county exhibit when available, falls back to statewide, and handles edge cases", () => {
  const usaaDenton = resolveRateTrendFactor("56", "Denton", RATE_TRENDS);
  const usaaHarris = resolveRateTrendFactor("56", "Harris", RATE_TRENDS);
  assert.equal(usaaDenton.basis, "county");
  assert.equal(usaaHarris.basis, "county");
  assert.ok(usaaDenton.factor > 1.20, `Expected Denton > 1.20, got ${usaaDenton.factor}`);
  assert.ok(usaaHarris.factor < 0.95, `Expected Harris < 0.95, got ${usaaHarris.factor}`);

  const usaaFallback = resolveRateTrendFactor("56", "NonexistentCounty", RATE_TRENDS);
  assert.equal(usaaFallback.basis, "county");
  assert.equal(usaaFallback.factor, RATE_TRENDS.insurers["56"].factor);

  const twia = resolveRateTrendFactor("101", "Galveston", RATE_TRENDS);
  assert.equal(twia.factor, 1.0);
  assert.equal(twia.basis, "zero");

  const unknown = resolveRateTrendFactor("99999", "Denton", RATE_TRENDS);
  assert.equal(unknown.basis, "market-fallback");
  assert.equal(unknown.factor, RATE_TRENDS.marketFallbackFactor);

  // Disabled & prototype safety & clamping
  assert.equal(resolveRateTrendFactor("56", "Denton", { disabled: true }).factor, 1.0);
  assert.equal(resolveRateTrendFactor("__proto__", "Denton", RATE_TRENDS).factor, RATE_TRENDS.marketFallbackFactor);
  assert.equal(resolveRateTrendFactor("56", "__proto__", RATE_TRENDS).factor, RATE_TRENDS.insurers["56"].factor);
  assert.equal(resolveRateTrendFactor("56", "Denton", { clamp: [0.7, 1.5], insurers: { "56": { factor: 2.5, basis: "statewide" } } }).factor, 1.5);
  assert.equal(resolveRateTrendFactor("56", "Denton", { clamp: [0.7, 1.5], insurers: { "56": { factor: 0.2, basis: "statewide" } } }).factor, 0.7);
});

test("estimateZipMarket exposes rateTrends metadata and applies county-differentiated trends", () => {
  const withTrends = estimateZipMarket({ zip: "75068", coverageA: 350000 }, zipData, profiles);
  const withoutTrends = estimateZipMarket({ zip: "75068", coverageA: 350000 }, zipData, profiles, undefined, { disabled: true });
  assert.equal(withTrends.rateTrends.asOfDate, RATE_TRENDS.asOfDate);
  assert.equal(withTrends.rateTrends.asOfLabel, RATE_TRENDS.asOfLabel);
  assert.equal(withTrends.rateTrends.disabled, false);
  assert.equal(withoutTrends.rateTrends.disabled, true);

  const usaaWith = [...withTrends.openBrands, ...withTrends.restrictedBrands].find((b) => b.brand === "USAA");
  const usaaWithout = [...withoutTrends.openBrands, ...withoutTrends.restrictedBrands].find((b) => b.brand === "USAA");
  assert.ok(usaaWith && usaaWithout);
  assert.ok(usaaWith.estimate > usaaWithout.estimate, "USAA Denton estimate should be higher with 2026 rate trends applied");
});

test("UI price-date badge uses plain rate-change wording with no filings or insurer mentions", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const m = html.match(/id="price-date-badge"[^>]*>([^<]+)</);
  assert.ok(m, "price-date-badge not found in index.html");
  assert.match(m[1], /^Prices updated for rate changes through [A-Z][a-z]+ \d{4}$/);
  assert.doesNotMatch(m[1], /SERFF|filing|USAA|State Farm|Allstate|Hartford|Farmers|Progressive/i);
});
