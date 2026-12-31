import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { estimateZipMarket, resolvePaidScale, resolveInsurerPaidFactor } from "../engine/zipEstimator.js";
import { PAID_SCALES } from "../engine/paidScales.js";
import { estimateFlood } from "../engine/flood.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const zipData = JSON.parse(fs.readFileSync(path.join(root, "data/helpinsure-zips.json"), "utf8"));
const profiles = JSON.parse(fs.readFileSync(path.join(root, "data/helpinsure-profiles.json"), "utf8"));
const scalesJson = JSON.parse(fs.readFileSync(path.join(root, "data/paid-premium-scales.json"), "utf8"));
const floodData = JSON.parse(fs.readFileSync(path.join(root, "data/flood-nfip-tx.json"), "utf8"));

test("paid-premium-scales.json covers all 254 Texas counties with sources, dates, and sane bounds", () => {
  assert.equal(scalesJson.coverage.totalCounties, 254);
  assert.equal(Object.keys(scalesJson.counties).length, 254);
  assert.equal(scalesJson.year, 2025);
  assert.match(scalesJson.retrievedDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(scalesJson.source.includes("Texas Department of Insurance"));
  const [lo, hi] = scalesJson.clamp;
  for (const [county, entry] of Object.entries(scalesJson.counties)) {
    assert.ok(entry.factor >= lo && entry.factor <= hi, `${county} factor ${entry.factor} out of clamp [${lo}, ${hi}]`);
    assert.ok(entry.level === "county" || entry.level === "region", `${county} unexpected level ${entry.level}`);
    assert.ok(scalesJson.regions[entry.region], `${county} missing region ${entry.region}`);
  }
});

test("Fallback order: ZIP -> county -> region -> statewide", () => {
  const mock = {
    year: 2025,
    minPoliciesForZip: 250,
    minPoliciesForCounty: 250,
    clamp: [0.25, 0.90],
    statewide: { factor: 0.58, policies: 5000000, avgPremium: 3500 },
    regions: {
      dfw: { label: "Dallas-Fort Worth", factor: 0.52, policies: 1200000 },
      west: { label: "West Texas", factor: 0.60, policies: 300000 },
    },
    zips: {
      "75068": { factor: 0.48, policies: 8000, region: "dfw", county: "Denton" },
      "75056": { factor: 0.40, policies: 50, region: "dfw", county: "Denton" }, // thin ZIP -> falls back to county
    },
    counties: {
      Denton: { factor: 0.51, level: "county", region: "dfw", policies: 200000 },
      Loving: { factor: 0.60, level: "region", region: "west", policies: 4 }, // thin county -> falls back to region
    },
  };

  // 1. Direct ZIP when present and not thin
  const z = resolvePaidScale("75068", "Denton", mock);
  assert.equal(z.level, "zip");
  assert.equal(z.factor, 0.48);

  // 2. Thin ZIP falls back to county
  const c = resolvePaidScale("75056", "Denton", mock);
  assert.equal(c.level, "county");
  assert.equal(c.factor, 0.51);

  // 3. Thin county falls back to region
  const reg = resolvePaidScale("79754", "Loving", mock);
  assert.equal(reg.level, "region");
  assert.equal(reg.factor, 0.60);

  // 4. Unknown ZIP + unknown county falls back to statewide
  const sw = resolvePaidScale("99999", null, mock);
  assert.equal(sw.level, "statewide");
  assert.equal(sw.factor, 0.58);
});

test("Extreme scale factors are clamped to [0.25, 0.90]", () => {
  const mock = {
    minPoliciesForZip: 100,
    minPoliciesForCounty: 100,
    clamp: [0.25, 0.90],
    statewide: { factor: 1.5 },
    regions: {},
    zips: {
      "75001": { factor: 0.05, policies: 5000 },
      "75002": { factor: 1.80, policies: 5000 },
    },
    counties: {},
  };
  assert.equal(resolvePaidScale("75001", "Dallas", mock).factor, 0.25);
  assert.equal(resolvePaidScale("75002", "Collin", mock).factor, 0.90);
  assert.equal(resolvePaidScale("99999", null, mock).factor, 0.90);
});

test("Real dataset routes major counties to county level and thin counties to region level", () => {
  const denton = estimateZipMarket({ zip: "75068", coverageA: 350000 }, zipData, profiles);
  assert.equal(denton.paidScale.level, "county");
  assert.ok(denton.paidScale.factor > 0.40 && denton.paidScale.factor < 0.65);

  const loving = resolvePaidScale("79754", "Loving", PAID_SCALES);
  assert.equal(loving.level, "region");

  const unknown = estimateZipMarket({ zip: "99999", coverageA: 350000 }, zipData, profiles);
  assert.equal(unknown.paidScale.level, "statewide");
});

test("Unscaled mode (disabled: true) matches sampleEstimate on scaled result", () => {
  const scaled = estimateZipMarket({ zip: "75068", coverageA: 350000 }, zipData, profiles);
  const unscaled = estimateZipMarket({ zip: "75068", coverageA: 350000 }, zipData, profiles, { disabled: true }, { disabled: true });
  assert.equal(unscaled.paidScale.level, "unscaled");
  assert.equal(unscaled.paidScale.factor, 1);
  assert.equal(scaled.sampleMarket.median, unscaled.market.median);
  assert.ok(scaled.market.median < unscaled.market.median, "paid-scaled median should be lower than state sample median");
});

test("Flood estimator stays completely separate and unscaled", () => {
  const f1 = estimateFlood(floodData, { zip: "75068", county: "Denton", rebuildCost: 350000 });
  const f2 = estimateFlood(floodData, { zip: "77550", county: "Galveston", rebuildCost: 350000 });
  assert.ok(f1.mid > 0 && f1.high >= f1.low);
  assert.ok(f2.mid > f1.mid);
});

test("insurerFactors in paid-premium-scales.json are clamped, numeric, and prototype-safe", () => {
  assert.ok(Array.isArray(scalesJson.insurerFactorClamp));
  const [lo, hi] = scalesJson.insurerFactorClamp;
  assert.ok(lo >= 0.7 && hi <= 1.5 && lo < hi);
  assert.ok(scalesJson.insurerFactors && typeof scalesJson.insurerFactors === "object");
  for (const [id, val] of Object.entries(scalesJson.insurerFactors)) {
    assert.match(id, /^\d+$/, `insurerFactors key ${id} should be a numeric carrier ID`);
    assert.ok(Number.isFinite(val) && val >= lo && val <= hi, `insurer factor ${id}=${val} out of bounds`);
    assert.equal(resolveInsurerPaidFactor(id, PAID_SCALES), val);
  }
  assert.equal(resolveInsurerPaidFactor("__proto__", PAID_SCALES), 1.0);
  assert.equal(resolveInsurerPaidFactor("constructor", PAID_SCALES), 1.0);
  assert.equal(resolveInsurerPaidFactor("toString", PAID_SCALES), 1.0);
  assert.equal(resolveInsurerPaidFactor("99999", PAID_SCALES), 1.0);
  assert.equal(resolveInsurerPaidFactor("137", { disabled: true, insurerFactors: { "137": 1.36 } }), 1.0);
  assert.equal(resolveInsurerPaidFactor("137", { insurerFactorClamp: [0.80, 1.40], insurerFactors: { "137": 3.5 } }), 1.40);
  assert.equal(resolveInsurerPaidFactor("137", { insurerFactorClamp: [0.80, 1.40], insurerFactors: { "137": 0.2 } }), 0.80);
  assert.equal(resolveInsurerPaidFactor("137", { insurerFactorClamp: [-1, 2], insurerFactors: { "137": 0.2 } }), 0.80);
});

test("Per-carrier calibration scales paid estimate without altering unscaled sampleEstimate", () => {
  const input = { zip: "75056", coverageA: 450000, yearBuilt: 2010, exterior: "brick", aopDed: "1%", whDed: "2%" };
  const withCal = estimateZipMarket(input, zipData, profiles, PAID_SCALES);
  const noCal = estimateZipMarket(input, zipData, profiles, { ...PAID_SCALES, insurerFactors: {} });
  const targetId = Object.keys(PAID_SCALES.insurerFactors)[0];
  const findById = (res, id) => [...res.openBrands, ...res.restrictedBrands]
    .flatMap((b) => (Array.isArray(b.affiliates) && b.affiliates.length ? b.affiliates : [b]))
    .find((m) => String(m.insurerId) === String(id));
  const rowCal = findById(withCal, targetId);
  const rowNo = findById(noCal, targetId);
  assert.ok(rowCal && rowNo, "calibrated carrier row present");
  assert.equal(rowCal.sampleEstimate, rowNo.sampleEstimate, "sampleEstimate stays unscaled");
  assert.notEqual(rowCal.estimate, rowNo.estimate, "paid estimate reflects carrier calibration");
});
