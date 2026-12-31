import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { estimateZipMarket, resolveRateTrendFactor, resolveInsurerPaidFactor, resolvePaidScale } from "../engine/zipEstimator.js";
import { PAID_SCALES } from "../engine/paidScales.js";
import { RATE_TRENDS } from "../engine/rateTrends.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(root, rel), "utf8"));
const zipData = readJson("data/helpinsure-zips.json");
const profiles = readJson("data/helpinsure-profiles.json");

function moduleJson(rel, name) {
  const src = fs.readFileSync(path.join(root, rel), "utf8");
  const start = src.indexOf("export const " + name + " = ");
  assert.ok(start >= 0, rel + " should export " + name);
  return JSON.parse(src.slice(start + ("export const " + name + " = ").length).trim().replace(/;$/, ""));
}

test("engine copies match their data files for paid scales and rate trends", () => {
  const paid = readJson("data/paid-premium-scales.json");
  const paidJs = moduleJson("engine/paidScales.js", "PAID_SCALES");
  for (const k of Object.keys(paidJs)) assert.deepEqual(paidJs[k], paid[k], "paid scales differ at " + k);
  assert.deepEqual(moduleJson("engine/rateTrends.js", "RATE_TRENDS"), readJson("data/rate-trends.json"));
});

test("rate-trend data covers every insurer, stays within clamps, and uses known county names", () => {
  const t = readJson("data/rate-trends.json");
  const counties = new Set(Object.keys(readJson("data/tx-counties.json").counties));
  const [lo, hi] = t.clamp;
  assert.match(t.asOfDate, /^\d{4}-\d{2}-\d{2}$/);
  for (const id of Object.keys(zipData.insurers)) {
    const e = t.insurers[id];
    assert.ok(e, "missing insurer " + id);
    assert.ok(e.factor >= lo && e.factor <= hi, "factor out of clamp for " + id);
    if (e.effectiveDate != null) assert.match(e.effectiveDate, /^\d{4}-\d{2}-\d{2}$/);
    for (const [c, v] of Object.entries(e.counties || {})) {
      assert.ok(counties.has(c), "unknown county " + c + " for insurer " + id);
      assert.ok(Number.isFinite(v) && v >= lo && v <= hi, "county factor out of clamp " + id + "/" + c);
    }
  }
  const exhibits = readJson("data/rate-trend-county-exhibits.json");
  assert.ok(Object.keys(exhibits).length >= 7);
});

test("paid-scale data covers all 254 counties and keeps calibration factors inside their clamp", () => {
  const p = readJson("data/paid-premium-scales.json");
  const counties = Object.keys(readJson("data/tx-counties.json").counties);
  assert.equal(Object.keys(p.counties).length, 254);
  for (const c of counties) assert.ok(p.counties[c], "missing county " + c);
  const [lo, hi] = p.insurerFactorClamp;
  for (const [id, v] of Object.entries(p.insurerFactors)) {
    assert.ok(zipData.insurers[id], "unknown insurer " + id);
    assert.ok(v >= lo && v <= hi);
    assert.equal(resolveInsurerPaidFactor(id, PAID_SCALES), v);
  }
  for (const c of counties) {
    const f = resolvePaidScale(null, c, PAID_SCALES).factor;
    assert.ok(f >= p.clamp[0] && f <= p.clamp[1], "paid scale out of clamp for " + c);
  }
});

test("rate-trend fallback chain: county value, then insurer statewide, then market-wide, and clamps hold", () => {
  const data = {
    clamp: [0.7, 1.5],
    marketFallbackFactor: 1.05,
    insurers: {
      "56": { factor: 1.1, basis: "county", counties: { Denton: 1.23 } },
      "49": { factor: 1.04, basis: "statewide" },
      "11": { factor: 9, basis: "statewide" },
    },
  };
  assert.deepEqual(resolveRateTrendFactor("56", "Denton", data), { factor: 1.23, basis: "county" });
  assert.deepEqual(resolveRateTrendFactor("56", "Loving", data), { factor: 1.1, basis: "county" });
  assert.deepEqual(resolveRateTrendFactor("56", null, data), { factor: 1.1, basis: "county" });
  assert.deepEqual(resolveRateTrendFactor("49", "Denton", data), { factor: 1.04, basis: "statewide" });
  assert.deepEqual(resolveRateTrendFactor("209", "Denton", data), { factor: 1.05, basis: "market-fallback" });
  assert.equal(resolveRateTrendFactor("11", "Denton", data).factor, 1.5);
  assert.equal(resolveRateTrendFactor("56", "constructor", data).factor, 1.1);
  assert.equal(resolveRateTrendFactor("56", "Denton", null).factor, 1);
});

test("rate trends scale each insurer row and the market range together", () => {
  const input = { zip: "75068", coverageA: 350000, yearBuilt: 2006, exterior: "brick", aopDed: "1%", whDed: "2%" };
  const on = estimateZipMarket(input, zipData, profiles);
  const off = estimateZipMarket(input, zipData, profiles, undefined, { disabled: true });
  const rows = (r) => [...r.openBrands, ...r.restrictedBrands].flatMap((b) => b.affiliates || [b]);
  const offById = new Map(rows(off).map((r) => [String(r.insurerId), r]));
  let checked = 0;
  for (const r of rows(on)) {
    const o = offById.get(String(r.insurerId));
    if (!o || !(o.estimate > 0)) continue;
    const f = resolveRateTrendFactor(r.insurerId, on.county, RATE_TRENDS).factor;
    const ratio = r.estimate / o.estimate;
    assert.ok(Math.abs(ratio - f) < 0.06, "insurer " + r.insurerId + " ratio " + ratio.toFixed(3) + " vs trend " + f);
    checked++;
  }
  assert.ok(checked > 15);
});

function runScript(script, args) {
  return spawnSync(process.execPath, [path.join(root, "scripts", script), ...args], { encoding: "utf8" });
}

function snapshot(files) {
  return files.map((f) => fs.readFileSync(path.join(root, f), "utf8"));
}

test("rate-trend refresh refuses bad dates, bad sources, and missing county tables without changing data", () => {
  const files = ["data/rate-trends.json", "engine/rateTrends.js"];
  const before = snapshot(files);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rt-"));
  const obj = path.join(tmp, "obj.json");
  fs.writeFileSync(obj, "{}");
  const cols = path.join(tmp, "cols.json");
  fs.writeFileSync(cols, '[{"a":1}]');
  const cases = [
    ["--as-of", "banana"],
    ["--as-of", "2026-02-30"],
    ["--county-exhibits", path.join(tmp, "missing.json")],
    ["--local-tdi", obj],
    ["--local-tdi", cols],
    ["--local-tdi"],
  ];
  for (const args of cases) {
    const res = runScript("refresh-rate-trends.mjs", args);
    assert.notEqual(res.status, 0, "expected failure for " + args.join(" "));
    assert.deepEqual(snapshot(files), before, "data changed after " + args.join(" "));
  }
  const leftovers = fs.readdirSync(path.join(root, "data")).filter((f) => f.includes(".tmp-"));
  assert.deepEqual(leftovers, []);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("paid-scale refresh refuses a short or malformed local file without changing data", () => {
  const files = ["data/paid-premium-scales.json", "engine/paidScales.js"];
  const before = snapshot(files);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ps-"));
  const short = path.join(tmp, "short.json");
  fs.writeFileSync(short, JSON.stringify({ nope: true }));
  const res = runScript("refresh-paid-scales.mjs", ["--local", short]);
  assert.notEqual(res.status, 0);
  assert.deepEqual(snapshot(files), before);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("page wording avoids 'held-out' jargon and never mentions filings", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
  assert.doesNotMatch(html, /held-out/i);
  assert.doesNotMatch(app, /held-out/i);
  assert.doesNotMatch(html, /SERFF|rate filing/i);
});

test("tests do not carry the owner's ZIP and dwelling combination", () => {
  const dir = path.join(root, "tests");
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith(".mjs") || f === "repo-clean-4.test.mjs") continue;
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    if (f === "v4-zip-estimator.test.mjs") continue; // holds the banned-string list itself
    assert.ok(!src.includes("[owner-zip-removed]"), f + " uses the owner's ZIP");
    assert.ok(!new RegExp("coverageA: (?:owner dwelling removed)").test(src), f + " uses the owner's dwelling amount");
  }
});

test("shipped data and refresh scripts do not say the numbers came from filings", () => {
  const files = [
    "data/rate-trends.json",
    "engine/rateTrends.js",
    "data/rate-trend-county-exhibits.json",
    "data/paid-premium-scales.json",
    "engine/paidScales.js",
    "scripts/refresh-rate-trends.mjs",
    "README.md",
    "index.html",
    "app.js",
  ];
  for (const f of files) {
    const src = fs.readFileSync(path.join(root, f), "utf8");
    assert.doesNotMatch(src, /filing/i, f + " mentions filings");
  }
  const keys = Object.keys(readJson("data/rate-trend-county-exhibits.json"));
  assert.ok(keys.length >= 7);
  for (const k of keys) assert.match(k, /^county-table-\d+$/, "county table key should be neutral: " + k);
});

test("privacy guard list does not store the street address as one literal", () => {
  const src = fs.readFileSync(path.join(root, "tests/v4-zip-estimator.test.mjs"), "utf8");
  assert.ok(!src.includes(["address","removed"].join(" ")), "street address stored as a literal");
  assert.ok(src.includes('["address","removed"].join(" ")'), "guard still checks the street address");
});

test("paired refresh writes keep a backup and restore it if a later swap fails", () => {
  for (const f of ["scripts/refresh-rate-trends.mjs", "scripts/refresh-paid-scales.mjs", "scripts/refresh-helpinsure.mjs"]) {
    const src = fs.readFileSync(path.join(root, f), "utf8");
    assert.match(src, /copyFileSync\(target, bak\)/, f + " should back up existing outputs");
    assert.match(src, /copyFileSync\(bak, target\)/, f + " should restore a backup if a swap fails");
  }
});
